import { useEffect, useMemo, useRef, useState } from 'react';
import { isHeic } from '../formats';
import { scanPhotos } from '../photoScan';
import { DETECT_SIZE } from '../subject';
import type { FoundThings } from '../things';
import { getFileUrl, getPassingUrl } from '../utils';
import type { Seen, ThingsMessage, ThingsRequest } from '../workers/thingsWorker';

/** Out of the way of the folder opening and its first slides. */
export const START_AFTER_MS = 3000;

const NOTHING: FoundThings = new Map();
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const startWorker = () => new Worker(new URL('../workers/thingsWorker.ts', import.meta.url), { type: 'module' });

interface Report {
    onFound: (found: Map<string, number[]>) => void;
    /** Null when there is nothing left to look at. */
    onProgress: (share: number | null) => void;
}

/**
 * Looks at what it is given, one photo after another, for as long as there is
 * something left. The worker and its model are there only while there is.
 */
function createLooker({ onFound, onProgress }: Report) {
    /** What has been asked about, as it was then: an edited photo is asked about again. */
    const asked = new Map<string, string>();
    let wanted = new Set<string>();
    let waiting: string[] = [];
    let isRunning = false;
    let isStopped = false;
    let worker: Worker | null = null;
    let answer: ((seen: Seen | null) => void) | null = null;

    const ask = (path: string, kinds: ThingsRequest['kinds']) => new Promise<Seen | null>(resolve => {
        if (!worker) {
            worker = startWorker();
            worker.onmessage = (e: MessageEvent<ThingsMessage>) => answer?.(e.data.seen);
            worker.onerror = e => {
                console.error('Photos cannot be searched by what is in them:', e.message);
                stop();
            };
        }
        answer = resolve;
        worker.postMessage({ url: getPassingUrl(path, DETECT_SIZE), kinds } satisfies ThingsRequest);
    });

    const look = async (path: string, missing: ThingsRequest['kinds']) => {
        const started = Date.now();
        const seen = await ask(path, missing);
        // Main decodes a HEIC on the thread everything else it does is on, so
        // it is left alone for longer than it was kept busy.
        if (isHeic(path)) await wait(2 * (Date.now() - started));
        return seen;
    };

    async function run() {
        if (isRunning) return;
        isRunning = true;
        await wait(START_AFTER_MS);
        while (waiting.length > 0 && !isStopped) {
            const paths = waiting;
            waiting = [];
            await scanPhotos<Required<Seen>>(paths, {
                kinds: ['things', 'look'],
                look,
                onFound: found => {
                    if (isStopped) return;
                    // The looks stay in main's file until the grid is searched by one (`useDescribed.ts`).
                    onFound(new Map([...found].flatMap(([path, { things }]) => (things ? [[path, things] as const] : []))));
                },
                onProgress: (done, total) => onProgress(done / total),
                isWanted: path => {
                    if (!wanted.has(path)) asked.delete(path); // another folder has been opened since
                    return wanted.has(path);
                },
                isStopped: () => isStopped,
            }).catch(e => console.error('Looking at the photos stopped:', e));
        }
        isRunning = false;
        worker?.terminate();
        worker = null;
        if (!isStopped) onProgress(null);
    }

    function stop() {
        isStopped = true;
        worker?.terminate();
        worker = null;
        answer?.(null);
        onProgress(null);
    }

    return {
        want(files: readonly MediaFile[]) {
            const photos = files.filter(f => f.type === 'image');
            wanted = new Set(photos.map(f => f.path));
            for (const { path } of photos) {
                const photo = getFileUrl(path);
                if (asked.get(path) === photo) continue;
                asked.set(path, photo);
                waiting.push(path);
            }
            if (waiting.length > 0) void run();
        },
        stop,
    };
}

/**
 * What is in each photo of the open library (`things.ts`), as far as it has
 * been looked at. With it off nothing is loaded and nothing is looked at.
 */
export function useThings(files: MediaFile[], isOn: boolean): { found: FoundThings; progress: number | null } | null {
    const [found, setFound] = useState(NOTHING);
    const [progress, setProgress] = useState<number | null>(null);
    const lookerRef = useRef<ReturnType<typeof createLooker> | null>(null);

    useEffect(() => {
        if (!isOn) return;
        const looker = createLooker({
            onFound: more => setFound(prev => new Map([...prev, ...more])),
            // Whole percents: more would render the app for every photo.
            onProgress: share => setProgress(share === null ? null : Math.floor(share * 100) / 100),
        });
        lookerRef.current = looker;
        return () => {
            looker.stop();
            lookerRef.current = null;
            setFound(NOTHING);
        };
    }, [isOn]);

    useEffect(() => { lookerRef.current?.want(files); }, [files, isOn]);

    return useMemo(() => (isOn ? { found, progress } : null), [isOn, found, progress]);
}
