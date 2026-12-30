import { isHeic } from './formats';
import { scanPhotos, type NoteKind } from './photoScan';
import { getFileUrl, getPassingUrl } from './utils';

/** Out of the way of the folder opening and its first slides. */
export const START_AFTER_MS = 3000;

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

interface LookerOptions<T extends Partial<Record<NoteKind, unknown>>> {
    /** What is asked about each photo, and kept in main. */
    kinds: readonly (keyof T & NoteKind)[];
    /** What a photo is fetched at. */
    size: number;
    /** Takes `{ url, kinds }`, and answers `{ seen }`: null when the photo could not be read. */
    startWorker: () => Worker;
    onFound: (found: Map<string, Partial<T>>) => void;
    /** Null when there is nothing left to look at. */
    onProgress: (share: number | null) => void;
    /** What to say in the console when the worker cannot be used. */
    failed: string;
}

/**
 * Looks at what it is given, one photo after another, for as long as there is
 * something left. The worker and its model are there only while there is.
 */
export function createLooker<T extends Partial<Record<NoteKind, unknown>>>({ kinds: allKinds, size, startWorker, onFound, onProgress, failed }: LookerOptions<T>) {
    type Seen = Partial<T>;
    type Kinds = readonly (keyof T & NoteKind)[];
    /** What has been asked about, as it was then: an edited photo is asked about again. */
    const asked = new Map<string, string>();
    let wanted = new Set<string>();
    let waiting: string[] = [];
    let isRunning = false;
    let isStopped = false;
    let worker: Worker | null = null;
    let answer: ((seen: Seen | null) => void) | null = null;

    const ask = (path: string, kinds: Kinds) => new Promise<Seen | null>(resolve => {
        if (!worker) {
            worker = startWorker();
            worker.onmessage = (e: MessageEvent<{ seen: Seen | null }>) => answer?.(e.data.seen);
            worker.onerror = e => {
                console.error(failed, e.message);
                stop();
            };
        }
        answer = resolve;
        worker.postMessage({ url: getPassingUrl(path, size), kinds });
    });

    const look = async (path: string, missing: Kinds) => {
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
            await scanPhotos<T>(paths, {
                kinds: allKinds,
                look,
                onFound: found => {
                    if (!isStopped) onFound(found);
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

