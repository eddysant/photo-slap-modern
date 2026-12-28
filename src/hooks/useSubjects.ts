import { useEffect, useRef, useState } from 'react';
import { getFileUrl } from '../utils';
import type { Subject } from '../subject';
import type { SubjectMessage, SubjectRequest } from '../workers/subjectWorker';

/** This slide and the next two, so the answer is there before the photo is. */
const LOOK_AHEAD = 2;
/** Answers kept, oldest dropped first. */
const REMEMBER = 2000;

const NONE: ReadonlyMap<string, Subject> = new Map();

const startWorker = () => new Worker(new URL('../workers/subjectWorker.ts', import.meta.url), { type: 'module' });

/**
 * What the current photo is of (`subject.ts`), or undefined while that is not
 * known. The model is loaded when `enabled` first goes on and let go when it
 * goes off; with it off nothing is loaded at all.
 */
export function useSubjects(files: MediaFile[], currentIndex: number, enabled: boolean, shown: ReadonlySet<string>): Subject | undefined {
    const [subjects, setSubjects] = useState(NONE);
    const workerRef = useRef<Worker | null>(null);
    /** What has been asked about, by path, and as it was then: an edited photo is asked about again. */
    const askedRef = useRef(new Map<string, string>());

    const shownRef = useRef(shown);
    useEffect(() => { shownRef.current = shown; }, [shown]);

    useEffect(() => {
        if (!enabled) return;
        const worker = startWorker();
        workerRef.current = worker;
        const asked = askedRef.current;
        const answer = (path: string, subject: Subject) => setSubjects(prev => {
            const next = new Map(prev).set(path, subject);
            for (const old of next.keys()) {
                if (next.size <= REMEMBER) break;
                next.delete(old);
                asked.delete(old);
            }
            return next;
        });
        worker.onmessage = (e: MessageEvent<SubjectMessage>) => {
            const { path, box } = e.data;
            answer(path, box ?? (shownRef.current.has(path) ? 'late' : 'none'));
        };
        // It could not be loaded, or its model could not. It may never answer,
        // so nothing may go on waiting for it.
        worker.onerror = e => {
            console.error('The subject finder could not start:', e.message);
            for (const path of asked.keys()) answer(path, 'none');
        };
        return () => {
            worker.terminate();
            workerRef.current = null;
            asked.clear();
            setSubjects(NONE);
        };
    }, [enabled]);

    useEffect(() => {
        if (!enabled) return;
        for (let i = 0; i <= LOOK_AHEAD && i < files.length; i++) {
            const file = files[(currentIndex + i) % files.length];
            const photo = getFileUrl(file.path);
            if (file.type !== 'image' || askedRef.current.get(file.path) === photo) continue;
            askedRef.current.set(file.path, photo);
            workerRef.current?.postMessage({ path: file.path } satisfies SubjectRequest);
        }
    }, [files, currentIndex, enabled]);

    return subjects.get(files[currentIndex]?.path);
}
