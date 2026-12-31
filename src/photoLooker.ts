import { isHeic, isVideo } from './formats';
import { scanPhotos, type NoteKind } from './photoScan';
import { getFileUrl, getPassingUrl } from './utils';
import { eachFrame } from './videoFrames';

/** The files the searches look at. */
export const searchedIn = (files: MediaFile[], withVideos: boolean) => (withVideos ? files : files.filter(f => f.type === 'image'));

/** Out of the way of the folder opening and its first slides. */
export const START_AFTER_MS = 3000;

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** What was seen that many seconds into a video. */
export interface FrameSeen<T> { at: number; seen: Partial<T> }

interface QueueOptions<T extends Partial<Record<NoteKind, unknown>>> {
    /** What is asked about each file, and kept in main. */
    kinds: readonly (keyof T & NoteKind)[];
    look: (path: string, missing: readonly (keyof T & NoteKind)[], isWanted: () => boolean) => Promise<Partial<T> | null>;
    /** Files looked at at once. */
    lanes?: number;
    onFound: (found: Map<string, Partial<T>>) => void;
    /** Null when there is nothing left to look at. */
    onProgress: (share: number | null) => void;
    /** There is nothing left for now, or it has been stopped. */
    onIdle: () => void;
}

/** Has every file it is given looked at once, for as long as there is something left. */
export function createQueue<T extends Partial<Record<NoteKind, unknown>>>({ kinds, look, lanes, onFound, onProgress, onIdle }: QueueOptions<T>) {
    /** What has been asked about, as it was then: an edited photo is asked about again. */
    const asked = new Map<string, string>();
    let wanted = new Set<string>();
    let waiting: string[] = [];
    let isRunning = false;
    let isStopped = false;

    async function run() {
        if (isRunning) return;
        isRunning = true;
        await wait(START_AFTER_MS);
        while (waiting.length > 0 && !isStopped) {
            const paths = waiting;
            waiting = [];
            await scanPhotos<T>(paths, {
                kinds,
                look: (path, missing) => look(path, missing, () => !isStopped && wanted.has(path)),
                lanes,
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
        onIdle();
        if (!isStopped) onProgress(null);
    }

    return {
        want(files: readonly MediaFile[]) {
            wanted = new Set(files.map(f => f.path));
            // The videos last: each takes as long as a dozen photos.
            for (const { path } of [...files.filter(f => f.type === 'image'), ...files.filter(f => f.type === 'video')]) {
                const photo = getFileUrl(path);
                if (asked.get(path) === photo) continue;
                asked.set(path, photo);
                waiting.push(path);
            }
            if (waiting.length > 0) void run();
        },
        stop() {
            isStopped = true;
            onIdle();
            onProgress(null);
        },
    };
}

interface LookerOptions<T extends Partial<Record<NoteKind, unknown>>> {
    /** What is asked about each photo, and kept in main. */
    kinds: readonly (keyof T & NoteKind)[];
    /** What a photo is fetched at. */
    size: number;
    /** What the frames of a video come to. There are none when it has no picture, or nothing in it. */
    ofVideo: (frames: readonly FrameSeen<T>[]) => T;
    /** Takes `{ url, kinds }` or `{ frame, kinds }`, and answers `{ seen }`: null when the photo could not be read. */
    startWorker: () => Worker;
    onFound: (found: Map<string, Partial<T>>) => void;
    /** Null when there is nothing left to look at. */
    onProgress: (share: number | null) => void;
    /** What to say in the console when the worker cannot be used. */
    failed: string;
}

/**
 * Looks at what it is given, one photo or video after another, for as long as there is
 * something left. The worker and its model are there only while there is.
 */
export function createLooker<T extends Partial<Record<NoteKind, unknown>>>({ kinds: allKinds, size, ofVideo, startWorker, onFound, onProgress, failed }: LookerOptions<T>) {
    type Seen = Partial<T>;
    type Kinds = readonly (keyof T & NoteKind)[];
    let worker: Worker | null = null;
    let answer: ((seen: Seen | null) => void) | null = null;

    const ask = (what: { url: string } | { frame: ImageBitmap }, kinds: Kinds) => new Promise<Seen | null>(resolve => {
        if (!worker) {
            worker = startWorker();
            worker.onmessage = (e: MessageEvent<{ seen: Seen | null }>) => answer?.(e.data.seen);
            worker.onerror = e => {
                console.error(failed, e.message);
                queue.stop();
            };
        }
        answer = resolve;
        worker.postMessage({ ...what, kinds }, 'frame' in what ? [what.frame] : []);
    });

    const lookThrough = async (path: string, missing: Kinds, isWanted: () => boolean): Promise<Seen | null> => {
        const frames: FrameSeen<T>[] = [];
        const isRead = await eachFrame(path, size, isWanted, async (frame, at) => {
            const seen = await ask({ frame }, missing);
            if (seen) frames.push({ at, seen });
        });
        if (!isRead) return null;
        const all = ofVideo(frames);
        return Object.fromEntries(missing.map(kind => [kind, all[kind]])) as Seen;
    };

    const look = async (path: string, missing: Kinds, isWanted: () => boolean) => {
        if (isVideo(path)) return lookThrough(path, missing, isWanted);
        const started = Date.now();
        const seen = await ask({ url: getPassingUrl(path, size) }, missing);
        // Main decodes a HEIC on the thread everything else it does is on, so
        // it is left alone for longer than it was kept busy.
        if (isHeic(path)) await wait(2 * (Date.now() - started));
        return seen;
    };

    const queue = createQueue<T>({
        kinds: allKinds,
        look,
        onFound,
        onProgress,
        onIdle: () => {
            worker?.terminate();
            worker = null;
            answer?.(null);
        },
    });
    return queue;
}
