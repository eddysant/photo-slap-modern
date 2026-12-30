import { recall } from './renamedFiles'
import { fileStamp, type StampedCache } from './stampedCache'
import fs from 'node:fs/promises'

/**
 * What the app has worked out about each photo by looking at it, kept against
 * the file's `size:mtime`: the duplicate finder's fingerprints
 * (perceptualHashCache.ts),
 * the things in it (src/things.ts).
 *
 * The stamp is read before the photo is looked at and comes back with the
 * answer. Read when the answer is stored, it would vouch for a photo edited in
 * between.
 */
export interface KnownNotes<T> {
    /** Answers still good for the file as it is now. */
    known: Record<string, T>;
    /** The stamp of every file that could be stat'd. */
    stamps: Record<string, string>;
}

export async function lookupNotes<T>(paths: string[], cache: StampedCache<T>): Promise<KnownNotes<T>> {
    const known: Record<string, T> = {};
    const stamps: Record<string, string> = {};
    let next = 0;
    const worker = async () => {
        while (next < paths.length) {
            const p = paths[next++];
            try {
                const stat = await fs.stat(p);
                const stamp = fileStamp(stat.size, stat.mtimeMs);
                stamps[p] = stamp;
                const value = await recall(cache, p, stat);
                if (value !== undefined) known[p] = value;
            } catch {
                // gone since it was listed — nothing to say about it
            }
        }
    };
    await Promise.all(Array.from({ length: 16 }, worker));
    return { known, stamps };
}

/** Returns how many were kept; anything malformed, or outside the opened folders, is dropped. */
export function storeNotes<T>(
    entries: unknown, cache: StampedCache<T>, isValue: (value: unknown) => value is T, isAllowed: (p: string) => boolean,
): number {
    if (!Array.isArray(entries)) return 0;
    let stored = 0;
    for (const entry of entries as { path?: unknown; stamp?: unknown; value?: unknown }[]) {
        if (!entry || typeof entry.path !== 'string' || typeof entry.stamp !== 'string') continue;
        if (!isValue(entry.value) || !isAllowed(entry.path)) continue;
        cache.set(entry.path, entry.stamp, entry.value);
        stored++;
    }
    return stored;
}
