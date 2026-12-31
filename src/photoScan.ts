/**
 * Looking at every photo once and remembering what was seen, for the search by
 * what is in a photo and the page of bad shots.
 * Main keeps the answers against each file's size and date (`electron/photoNotes.ts`), so a photo is
 * looked at again only when it has been edited.
 */

export type NoteKind = 'things' | 'look' | 'quality' | 'kept' | 'faces' | 'where';

/** `T` is what is asked about each photo: a kind of note, and what an answer to it is. */
export interface ScanOptions<T extends Partial<Record<NoteKind, unknown>>> {
    kinds: readonly (keyof T & NoteKind)[];
    /** Asked for the kinds not known yet, so that a photo is read once for all of them. Null when it could not be read. */
    look: (path: string, missing: readonly (keyof T & NoteKind)[]) => Promise<Partial<T> | null>;
    /** What is known so far that had not been passed on: first all that was remembered, then a batch now and then. */
    onFound: (found: Map<string, Partial<T>>) => void;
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

export async function scanPhotos<T extends Partial<Record<NoteKind, unknown>>>(paths: readonly string[], options: ScanOptions<T>): Promise<void> {
    const { kinds, look, onFound, onProgress, isWanted = () => true, isStopped, lanes = 1 } = options;
    let found = new Map<string, Partial<T>>();
    let passedOnAt = Date.now();
    const passOn = () => {
        passedOnAt = Date.now();
        if (found.size === 0) return;
        onFound(found);
        found = new Map();
    };

    const stamps = new Map<string, string>();
    const learn = (path: string, more: Partial<T>) => found.set(path, { ...found.get(path), ...more });
    const todo: { path: string; missing: (keyof T & NoteKind)[] }[] = [];
    for (let i = 0; i < paths.length && !isStopped(); i += ASK_AT_ONCE) {
        const chunk = paths.slice(i, i + ASK_AT_ONCE);
        const known = await Promise.all(kinds.map(kind => window.api.getPhotoNotes(kind, chunk)));
        for (const path of chunk) {
            const missing: (keyof T & NoteKind)[] = [];
            kinds.forEach((kind, k) => {
                if (path in known[k].stamps) stamps.set(path, known[k].stamps[path]);
                if (path in known[k].known) learn(path, { [kind]: known[k].known[path] } as Partial<T>);
                else missing.push(kind);
            });
            if (missing.length > 0) todo.push({ path, missing });
        }
    }
    passOn();

    let store: { path: string; stamp: string; seen: Partial<T> }[] = [];
    const save = () => {
        for (const kind of kinds) {
            const entries = store.filter(e => kind in e.seen).map(({ path, stamp, seen }) => ({ path, stamp, value: seen[kind] }));
            if (entries.length > 0) void window.api.putPhotoNotes(kind, entries);
        }
        store = [];
    };

    let done = paths.length - todo.length;
    onProgress?.(done, paths.length);
    let next = 0;

    /** A drive that has gone away is waited for: its photos are not unreadable, and must not all be passed over. */
    const lookOnce = async ({ path, missing }: (typeof todo)[number]): Promise<void> => {
        while (!isStopped() && isWanted(path)) {
            const stamp = stamps.get(path);
            const seen = stamp === undefined ? null : await look(path, missing);
            if (seen !== null && stamp !== undefined) {
                learn(path, seen);
                store.push({ path, stamp, seen });
                return;
            }
            if (isStopped() || await window.api.fileAvailability(path) !== 'unavailable') return;
            await wait(DRIVE_RETRY_MS);
            Object.entries((await window.api.getPhotoNotes(kinds[0], [path])).stamps).forEach(([p, s]) => stamps.set(p, s));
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
