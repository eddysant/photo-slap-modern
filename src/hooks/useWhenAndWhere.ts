import { useEffect, useMemo, useRef, useState } from 'react';
import { createQueue } from '../photoLooker';
import { addPlaces, NOWHERE, type FoundPlaces, type Place, type Spot } from '../places';
import type { WhenAndWhere } from '../readSearch';
import type { PlacesMessage, PlacesRequest } from '../workers/placesWorker';

/** Files read at once. Each is the first 64KB of one, so this is about the drive. */
const LANES = 8;
/** Dates asked for at once: main checks every path of a question before it does anything else, 20ms for these. */
const DATES_AT_ONCE = 1000;

async function getDates(paths: string[]): Promise<Map<string, number>> {
    const dates = new Map<string, number>();
    for (let i = 0; i < paths.length; i += DATES_AT_ONCE) {
        for (const [path, ms] of Object.entries(await window.api.getDates(paths.slice(i, i + DATES_AT_ONCE)))) dates.set(path, ms);
    }
    return dates;
}

/** A worker that names places, started for the first and stopped when there are no more for now. */
function createNamer() {
    let worker: Worker | null = null;
    let places = new Map<number, Place>();
    let last: Promise<unknown> = Promise.resolve();
    const ask = (spots: PlacesRequest) => new Promise<PlacesMessage>((resolve, reject) => {
        worker ??= new Worker(new URL('../workers/placesWorker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = (e: MessageEvent<PlacesMessage>) => resolve(e.data);
        worker.onerror = e => {
            stop();
            reject(new Error(e.message));
        };
        worker.postMessage(spots);
    });
    const stop = () => {
        worker?.terminate();
        worker = null;
        places = new Map();
    };
    return {
        /** One question at a time, in the order they were asked. */
        name(found: readonly (readonly [string, Spot])[]): Promise<[string, Place[]][]> {
            const answer = last.then(async () => {
                const located = found.filter(([, spot]) => spot.length === 2);
                const nowhere = found.filter(([, spot]) => spot.length === 0).map(([path]): [string, Place[]] => [path, []]);
                if (located.length === 0) return nowhere;
                const { of, places: more } = await ask(Float64Array.from(located.flatMap(([, spot]) => [...spot])));
                for (const place of more) places.set(place.id, place);
                return [...nowhere, ...located.map(([path], i): [string, Place[]] => [path, of[i].map(id => places.get(id)!)])];
            });
            last = answer.catch(() => {});
            return answer;
        },
        /** Once what has been asked is answered. */
        rest: () => { last = last.then(stop); },
    };
}

export type WhenAndWhereSearch = WhenAndWhere & {
    /** How far reading the photos has got; null when there is nothing left to read. */
    progress: number | null;
    /** How many of the open files say where they were taken; null while some are still to be read. */
    located: number | null;
};

/**
 * When and where the photos and videos of the open library were taken, for the
 * grid's search (`readSearch.ts`). Each file is read once; with this off, none is.
 */
export function useWhenAndWhere(files: MediaFile[], isOn: boolean): WhenAndWhereSearch | null {
    const [dates, setDates] = useState<ReadonlyMap<string, number>>(new Map());
    const [places, setPlaces] = useState<FoundPlaces>(NOWHERE);
    const [progress, setProgress] = useState<number | null>(null);
    const queueRef = useRef<ReturnType<typeof createQueue> | null>(null);

    useEffect(() => {
        if (!isOn) return;
        let isGone = false;
        const namer = createNamer();
        const pass = async (found: Map<string, { where?: Spot }>) => {
            const spots = [...found].flatMap(([path, { where }]) => (where ? [[path, where] as const] : []));
            // Main read the date with the place, so it is not read for again.
            const [when, where] = await Promise.all([getDates(spots.map(([path]) => path)), namer.name(spots)]);
            if (isGone) return;
            setDates(prev => new Map([...prev, ...when]));
            setPlaces(prev => addPlaces(prev, where));
        };
        const queue = createQueue<{ where: Spot }>({
            kinds: ['where'],
            lanes: LANES,
            look: async path => {
                const where = await window.api.readPlace(path);
                return where && { where };
            },
            onFound: found => { pass(found).catch(e => console.error('Photos cannot be searched by when and where they were taken:', e)); },
            onProgress: share => setProgress(share === null ? null : Math.floor(share * 100) / 100),
            onIdle: () => namer.rest(),
        });
        queueRef.current = queue;
        return () => {
            isGone = true;
            queue.stop();
            queueRef.current = null;
            setDates(new Map());
            setPlaces(NOWHERE);
        };
    }, [isOn]);

    useEffect(() => { queueRef.current?.want(files); }, [files, isOn]);

    return useMemo(() => {
        if (!isOn) return null;
        const isDone = files.every(f => places.of.has(f.path));
        return { dates, places, progress, located: isDone ? files.filter(f => places.of.get(f.path)!.length > 0).length : null };
    }, [isOn, files, dates, places, progress]);
}
