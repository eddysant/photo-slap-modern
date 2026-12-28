import fsp from 'node:fs/promises';
import { fileStamp } from './stampedCache';

/** A file on show that is no longer the one the window was given. */
export interface EditedFile {
    path: string;
    /** `size:mtime` as it is now. */
    stamp: string;
}

/**
 * Enough for every file of a very large library. Each is a path and a short
 * string, and only files that were really shown are in it.
 */
const MAX_SERVED = 100_000;
/**
 * How many of the last files served are checked whether or not an event named
 * them. Names can be missing from an event, or spelled another way than the
 * file's own (accents, on macOS), and these are the ones likely to be on
 * screen.
 */
const ALWAYS_CHECKED = 200;

const stampOf = (p: string) => fsp.stat(p).then(s => fileStamp(s.size, s.mtimeMs));

/**
 * Which version of each file the window was last given.
 *
 * Chromium keeps a picture in memory for as long as it likes and paints it
 * again without asking, whatever `Cache-Control` says: `no-cache` and an ETag
 * make no difference on a custom scheme. So nothing would ever tell the window
 * that a photo it has shown was edited since, and it went on showing the old
 * one. This is what the folder watcher compares the disk with.
 */
export class ServedMedia {
    private stamps = new Map<string, string>();
    /** Given to the window in two versions; it may still be painting the first. */
    private mixed = new Set<string>();

    constructor(private readonly limit = MAX_SERVED, private readonly alwaysChecked = ALWAYS_CHECKED) {}

    has(filePath: string): boolean {
        return this.stamps.has(filePath);
    }

    /** Every file the window was given, oldest first. */
    paths(): string[] {
        return [...this.stamps.keys()];
    }

    /** `filePath` was handed over as it was at `stamp`. Take the stamp before reading the file. */
    note(filePath: string, stamp: string): void {
        const before = this.stamps.get(filePath);
        if (before !== undefined && before !== stamp) this.mixed.add(filePath);
        this.stamps.delete(filePath); // re-insert, so it counts as newest again
        this.stamps.set(filePath, stamp);
        if (this.stamps.size > this.limit) {
            const oldest = this.stamps.keys().next().value!;
            this.stamps.delete(oldest);
            this.mixed.delete(oldest);
        }
    }

    /**
     * Which of the `named` files, and of the last ones served, are not what
     * the window was given? One that cannot be read is not in the answer: gone
     * is the scan's business, and its drive may be back in a moment. Nor is an
     * empty one: there is nothing to show, and filling it is another event.
     */
    async findEdited(
        named: Iterable<string>, isOurs: (filePath: string) => boolean, stat: (p: string) => Promise<string> = stampOf,
    ): Promise<string[]> {
        const recent = this.paths().slice(-this.alwaysChecked);
        const paths = [...new Set([...named, ...recent, ...this.mixed])].filter(p => this.stamps.has(p) && isOurs(p));
        const edited = await Promise.all(paths.map(async p => {
            try {
                const now = await stat(p);
                return !now.startsWith('0:') && (now !== this.stamps.get(p) || this.mixed.has(p));
            } catch {
                return false;
            }
        }));
        return paths.filter((_, i) => edited[i]);
    }

    /** The window is being told about these; each is from now on what it is on disk. */
    async announce(paths: string[], stat: (p: string) => Promise<string> = stampOf): Promise<EditedFile[]> {
        const files = await Promise.all(paths.map(async path => {
            try {
                return { path, stamp: await stat(path) };
            } catch {
                return null;
            }
        }));
        const announced = files.filter(f => f !== null);
        for (const { path, stamp } of announced) {
            this.mixed.delete(path);
            if (this.stamps.has(path)) this.stamps.set(path, stamp);
        }
        return announced;
    }
}
