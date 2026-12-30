import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FACE_PHOTO_SIZE } from '../faces';
import { NOBODY, type Face, type FaceIn, type FoundPeople, type NamedPhotos, type Person } from '../people';
import { createLooker } from '../photoLooker';
import { useModels, type ModelState } from './useModels';
import type { PeopleMessage, PeopleRequest } from '../workers/peopleWorker';

/** Between something changing and working out who is who again. */
export const REGROUP_AFTER_MS = 500;
/** While photos are still being looked at, that many times as long as it took the last time. */
const REST = 8;

const MODELS = ['faces'];

export interface PeopleSearch {
    model: ModelState;
    /** How far looking at the photos has got; null when there is nothing left to look at. */
    progress: number | null;
    found: FoundPeople;
    people: Person[];
    /** What the grid's search goes by. */
    named: NamedPhotos[];
    change: (next: (people: Person[]) => Person[]) => void;
    tryAgain: () => void;
}

/** Those of one photo stand together in the list. */
function packed(faces: readonly FaceIn[]) {
    let photo = 0;
    return {
        looks: faces.map(f => f.look).join(''),
        photos: Int32Array.from(faces, (f, i) => (i > 0 && f.path !== faces[i - 1].path ? ++photo : photo)),
    };
}

/**
 * Who is in the photos of the open library (`people.ts`). With it off nothing
 * is fetched, loaded or looked at.
 */
export function usePeople(files: MediaFile[], isOn: boolean): PeopleSearch | null {
    const { state: model, tryAgain } = useModels(MODELS, isOn);
    const [progress, setProgress] = useState<number | null>(null);
    const [seen, setSeen] = useState<ReadonlyMap<string, Face[]>>(new Map());
    const [people, setPeople] = useState<Person[] | null>(null);
    const [found, setFound] = useState<FoundPeople>(NOBODY);
    const lookerRef = useRef<ReturnType<typeof createLooker<{ faces: Face[] }>> | null>(null);
    const isReady = isOn && model.is === 'ready';

    useEffect(() => {
        if (!isOn) return;
        let isGone = false;
        void window.api.getPeople().then(known => { if (!isGone) setPeople(known); });
        return () => {
            isGone = true;
            setPeople(null);
        };
    }, [isOn]);

    useEffect(() => {
        if (!isReady) return;
        const looker = createLooker<{ faces: Face[] }>({
            kinds: ['faces'],
            size: FACE_PHOTO_SIZE,
            startWorker: () => new Worker(new URL('../workers/facesWorker.ts', import.meta.url), { type: 'module' }),
            failed: 'Photos cannot be searched by who is in them:',
            onFound: more => setSeen(prev => new Map([...prev, ...[...more].flatMap(([path, { faces }]) => (faces ? [[path, faces] as const] : []))])),
            onProgress: share => setProgress(share === null ? null : Math.floor(share * 100) / 100),
        });
        lookerRef.current = looker;
        return () => {
            looker.stop();
            lookerRef.current = null;
            setSeen(new Map());
            setFound(NOBODY);
        };
    }, [isReady]);

    useEffect(() => { lookerRef.current?.want(files); }, [files, isReady]);

    const faces = useMemo(() => files.flatMap((f): FaceIn[] => seen.get(f.path)?.map(face => ({ ...face, path: f.path })) ?? []), [files, seen]);

    /** One worker, one question at a time, and what has changed since goes with the next. */
    const sorterRef = useRef<{ worker: Worker; isBusy: boolean; startedAt: number; took: number; sent: FaceIn[] | null } | null>(null);
    const [answered, setAnswered] = useState(0);
    useEffect(() => {
        if (!isReady) return;
        const worker = new Worker(new URL('../workers/peopleWorker.ts', import.meta.url), { type: 'module' });
        const sorter = { worker, isBusy: false, startedAt: 0, took: 0, sent: null as FaceIn[] | null };
        sorterRef.current = sorter;
        worker.onmessage = (e: MessageEvent<PeopleMessage>) => {
            sorter.isBusy = false;
            sorter.took = Date.now() - sorter.startedAt;
            const them = (which: number[]) => which.map(i => sorter.sent![i]);
            setFound({
                known: e.data.known.map(k => ({ id: k.id, faces: them(k.faces) })),
                groups: e.data.groups.map(them),
            });
            setAnswered(n => n + 1);
        };
        worker.onerror = e => console.error('Who is who could not be worked out:', e.message);
        return () => {
            worker.terminate();
            sorterRef.current = null;
        };
    }, [isReady]);

    const isLooking = progress !== null;
    const askedForRef = useRef<Person[] | null>(null);
    useEffect(() => {
        const sorter = sorterRef.current;
        if (!isReady || !people || !sorter || sorter.isBusy) return;
        const areSame = sorter.sent === faces;
        if (areSame && askedForRef.current === people) return;
        const isNaming = askedForRef.current !== people;
        const timer = setTimeout(() => {
            sorter.isBusy = true;
            sorter.startedAt = Date.now();
            sorter.sent = faces;
            askedForRef.current = people;
            sorter.worker.postMessage({ faces: areSame ? undefined : packed(faces), people } satisfies PeopleRequest);
        }, isNaming && areSame ? 0 : Math.max(REGROUP_AFTER_MS, isLooking ? REST * sorter.took : 0));
        return () => clearTimeout(timer);
    }, [isReady, faces, people, answered, isLooking]);

    const peopleRef = useRef<Person[]>([]);
    useEffect(() => { peopleRef.current = people ?? []; }, [people]);
    const change = useCallback((next: (people: Person[]) => Person[]) => {
        const now = next(peopleRef.current);
        peopleRef.current = now;
        setPeople(now);
        void window.api.putPeople(now);
    }, []);

    const named = useMemo(() => {
        const facesOf = new Map(found.known.map(k => [k.id, k.faces]));
        return (people ?? []).filter(p => p.name).map(p => ({ name: p.name, paths: new Set(facesOf.get(p.id)?.map(f => f.path)) }));
    }, [people, found]);

    return useMemo(
        () => (isOn ? { model, progress, found, people: people ?? [], named, change, tryAgain } : null),
        [isOn, model, progress, found, people, named, change, tryAgain],
    );
}
