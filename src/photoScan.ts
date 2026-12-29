/**
 * Looking at every photo once and remembering what was seen, for the search by
 * what is in a photo and the page of bad shots.
 * Main keeps the answers against each file's size and date (`electron/photoNotes.ts`), so a photo is
 * looked at again only when it has been edited.
 */

export type NoteKind = 'things' | 'quality' | 'kept';

export interface ScanOptions<T> {
    kind: NoteKind;
    /** Null when the photo could not be read. */
    look: (path: string) => Promise<T | null>;
    /** What is known so far that had not been passed on: first all that was remembered, then a batch now and then. */
    onFound: (found: Map<string, T>) => void;
    onProgress?: (done: number, total: number) => void;
    /** Asked before each photo. */
    isWanted?: (path: string) => boolean;
    isStopped: () => boolean;
    /** Photos looked at at once. */
    lanes?: number;
}

const ASK_AT_ONCE = 500;
const STORE_AT_ONCE = 25;
const PASS_ON_MS = 3000;
export const DRIVE_RETRY_MS = 10_000;

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export async function scanPhotos<T>(paths: readonly string[], options: ScanOptions<T>): Promise<void> {
    const { kind, look, onFound, onProgress, isWanted = () => true, isStopped, lanes = 1 } = options;
    let found = new Map<string, T>();
    let passedOnAt = Date.now();
    const passOn = () => {
        passedOnAt = Date.now();
        if (found.size === 0) return;
        onFound(found);
        found = new Map();
    };

    const stamps = new Map<string, string>();
    const todo: string[] = [];
    for (let i = 0; i < paths.length && !isStopped(); i += ASK_AT_ONCE) {
        const chunk = paths.slice(i, i + ASK_AT_ONCE);
        const known = await window.api.getPhotoNotes(kind, chunk);
        for (const path of chunk) {
            if (path in known.stamps) stamps.set(path, known.stamps[path]);
            if (path in known.known) found.set(path, known.known[path] as T);
            else todo.push(path);
        }
    }
    passOn();

    let store: { path: string; stamp: string; value: T }[] = [];
    const save = () => {
        if (store.length === 0) return;
        void window.api.putPhotoNotes(kind, store);
        store = [];
    };

    let done = paths.length - todo.length;
    onProgress?.(done, paths.length);
    let next = 0;

    /** A drive that has gone away is waited for: its photos are not unreadable, and must not all be passed over. */
    const lookOnce = async (path: string): Promise<void> => {
        while (!isStopped() && isWanted(path)) {
            const stamp = stamps.get(path);
            const seen = stamp === undefined ? null : await look(path);
            if (seen !== null && stamp !== undefined) {
                found.set(path, seen);
                store.push({ path, stamp, value: seen });
                return;
            }
            if (isStopped() || await window.api.fileAvailability(path) !== 'unavailable') return;
            await wait(DRIVE_RETRY_MS);
            Object.entries((await window.api.getPhotoNotes(kind, [path])).stamps).forEach(([p, s]) => stamps.set(p, s));
        }
    };
    await Promise.all(Array.from({ length: lanes }, async () => {
        while (next < todo.length && !isStopped()) {
            await lookOnce(todo[next++]);
            done++;
            if (!isStopped()) onProgress?.(done, paths.length);
            if (store.length >= STORE_AT_ONCE) save();
            if (Date.now() - passedOnAt >= PASS_ON_MS) passOn();
        }
    }));
    save(); // stopped or not: what has been looked at need not be again
    passOn();
}
