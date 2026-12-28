import { useCallback, useEffect, useRef, useState } from 'react';
import { getDisplayUrl, getFileUrl, getUpscaledUrl, type SlideBox } from '../utils';
import type { UpscaleJob, UpscaleMessage } from '../workers/upscaleWorker';

/** This slide and the next two, so a copy is there before the slide is. */
const LOOK_AHEAD = 2;
/** The GPU can be taken away (a sleep, a driver reset); after this many times in a row it is not coming back. */
const MAX_FAILURES = 3;
/** While its process starts, Chromium can say there is no GPU, and find one when asked again. */
const RETRY_MS = 2000;

const NONE: ReadonlyMap<string, string> = new Map();

const startWorker = () => new Worker(new URL('../workers/upscaleWorker.ts', import.meta.url), { type: 'module' });

/**
 * Enlarged copies of the small photos around the current slide. `urlFor` is
 * null until a photo's copy is made and on disk. With `enabled` off nothing is
 * loaded, and the GPU is let go when it goes off.
 *
 * Only the slides around this one are remembered, and each is asked about
 * again when the show comes back to it: the copies live in a cache that
 * evicts, and a frame runs for weeks.
 */
export function useUpscaled(files: MediaFile[], currentIndex: number, enabled: boolean, box: SlideBox, onUnavailable: () => void) {
    const [urls, setUrls] = useState(NONE);
    const [isAvailable, setIsAvailable] = useState(true);
    /** Goes up to start a new worker. */
    const [life, setLife] = useState(0);
    const isOn = enabled && isAvailable;

    const workerRef = useRef<Worker | null>(null);
    /**
     * What main has been asked about, at this size and by this worker, as it
     * was then (an edited photo is another question), and what is left to make.
     */
    const askedRef = useRef(new Map<string, string>());
    const toMakeRef = useRef(new Map<string, UpscaleJob>());
    /** The slides around the current one, nearest first. */
    const nearRef = useRef<string[]>([]);

    const onUnavailableRef = useRef(onUnavailable);
    useEffect(() => { onUnavailableRef.current = onUnavailable; }, [onUnavailable]);

    const ready = useCallback((path: string, dim: number) => {
        const url = getUpscaledUrl(path, dim);
        setUrls(prev => (prev.get(path) === url ? prev : new Map(prev).set(path, url)));
    }, []);

    const failuresRef = useRef(0);
    useEffect(() => {
        if (enabled) return;
        failuresRef.current = 0;
        setIsAvailable(true);
    }, [enabled]);
    useEffect(() => { if (!isOn) setUrls(NONE); }, [isOn]);

    useEffect(() => {
        if (!isOn) return;
        const asked = askedRef.current;
        const toMake = toMakeRef.current;
        const unavailable = () => {
            setIsAvailable(false);
            onUnavailableRef.current();
        };
        let retry: ReturnType<typeof setTimeout> | undefined;
        const worker = startWorker();
        workerRef.current = worker;
        worker.onmessage = async (e: MessageEvent<UpscaleMessage>) => {
            const message = e.data;
            if (message.type === 'no-gpu' || message.type === 'lost') {
                worker.terminate();
                if (++failuresRef.current >= MAX_FAILURES) unavailable();
                else retry = setTimeout(() => setLife(n => n + 1), RETRY_MS);
                return;
            }
            const { job, jpeg } = message;
            if (job.photo !== getFileUrl(job.path)) return; // edited since
            if (toMake.get(job.path)?.dim === job.dim) toMake.delete(job.path);
            if (!jpeg) return;
            failuresRef.current = 0;
            const saved = await window.api.saveUpscaled(job.path, job.key, job.dim, new Uint8Array(jpeg)).catch(() => false);
            // Kept only if it is still one of the slides around: `asked` says so.
            if (saved && workerRef.current === worker && asked.get(job.path) === job.photo) ready(job.path, job.dim);
        };
        worker.onerror = e => {
            console.error('The upscaler could not start:', e.message);
            unavailable();
        };
        return () => {
            clearTimeout(retry);
            worker.terminate();
            workerRef.current = null;
            asked.clear();
            toMake.clear();
        };
    }, [isOn, life, ready]);

    // Another size of window is another question; a copy already made is still
    // better than none until its answer.
    const boxRef = useRef(box);
    useEffect(() => {
        boxRef.current = box;
        askedRef.current.clear();
        toMakeRef.current.clear();
    }, [box]);

    useEffect(() => {
        const worker = workerRef.current;
        if (!isOn || !worker || files.length === 0) return;
        const at = (i: number) => files[(currentIndex + i + files.length) % files.length];
        const near: string[] = [];
        for (let i = 0; i <= LOOK_AHEAD; i++) {
            if (at(i).type === 'image' && !near.includes(at(i).path)) near.push(at(i).path);
        }

        nearRef.current = near;

        // The slide just left is kept, so that going back finds it as it was.
        const keep = new Set([at(-1).path, ...near]);
        for (const [path, photo] of askedRef.current) {
            if (!keep.has(path) || photo !== getFileUrl(path)) {
                askedRef.current.delete(path);
                toMakeRef.current.delete(path);
            }
        }
        const isWanted = (path: string, url: string) => keep.has(path) && url.startsWith(`${getDisplayUrl(path)}&`);
        for (const path of toMakeRef.current.keys()) if (!keep.has(path)) toMakeRef.current.delete(path);
        setUrls(prev => ([...prev].every(([p, url]) => isWanted(p, url)) ? prev : new Map([...prev].filter(([p, url]) => isWanted(p, url)))));

        const unasked = near.filter(p => !askedRef.current.has(p));
        for (const path of unasked) askedRef.current.set(path, getFileUrl(path));
        void Promise.all(unasked.map(async path => {
            const photo = getFileUrl(path);
            const plan = await window.api.planUpscale(path, box).catch(() => null);
            if (workerRef.current !== worker || boxRef.current !== box || askedRef.current.get(path) !== photo) return;
            if (!plan) askedRef.current.delete(path); // its drive may be away; ask next time
            else if (plan.state === 'ready') ready(path, plan.dim);
            else if (plan.state === 'make') toMakeRef.current.set(path, { path, photo, key: plan.key, dim: plan.dim });
        })).then(() => {
            // The show may have moved on since: what is wanted is around where it is now.
            if (workerRef.current !== worker) return;
            worker.postMessage(nearRef.current.map(p => toMakeRef.current.get(p)).filter(j => j !== undefined) satisfies UpscaleJob[]);
        });
    }, [files, currentIndex, isOn, life, box, ready]);

    const urlFor = useCallback((path: string) => urls.get(path) ?? null, [urls]);
    return { urlFor, isOn };
}
