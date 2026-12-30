import fs from 'node:fs/promises';
import path from 'node:path';
import { folderState } from './libraryAvailability';
import { fileStamp, hasLeft, type StampedCache } from './stampedCache';

/** More files than this with one size and one date were made by something, and say nothing about each other. */
const MOST_ALIKE = 20;

interface Stats { size: number; mtimeMs: number; ino: number; dev: number }

/**
 * What is known about a file, also when it had another name before.
 *
 * Everything the app works out about a photo is kept under its path, so
 * renaming a library, in Finder or with mediate, meant looking at all of it
 * again: hours, for a large one. A rename changes neither a file's size nor
 * its date, and to the millisecond those are nearly always one file's alone.
 * Nearly, so it takes more than that:
 *
 * - The file they were noted for is gone from where it was. While it is there,
 *   this one is a copy, or just happens to be alike, and is looked at.
 * - Everything known about files with that size and date says the same. Two
 *   photos that differ were two photos, and which this one is cannot be told.
 * - An answer goes to one file and leaves its old place, so it cannot go to
 *   another as well.
 */
export async function recall<T>(cache: StampedCache<T>, filePath: string, stat: Stats): Promise<T | undefined> {
    const stamp = fileStamp(stat.size, stat.mtimeMs);
    const known = cache.get(filePath, stamp);
    if (known !== undefined) return known;
    const others = cache.withStamp(stamp);
    if (others.length === 0 || others.length > MOST_ALIKE) return undefined;
    if (new Set(others.map(o => JSON.stringify(o.value))).size > 1) return undefined;
    for (const { key } of others) {
        const now = await whatBecameOf(key, stamp, stat);
        if (now !== 'there' && cache.follow(key, filePath, stamp, now === 'the same')) return cache.get(filePath, stamp);
    }
    return undefined;
}

/** `the same`: its old name still finds it, as `a.JPG` does `a.jpg` on a Mac, or a hard link. */
async function whatBecameOf(key: string, stamp: string, stat: Stats): Promise<'gone' | 'the same' | 'there'> {
    if (hasLeft(key)) return 'gone';
    try {
        const then = await fs.stat(key);
        if (fileStamp(then.size, then.mtimeMs) !== stamp) return 'gone'; // another file has its name now
        return then.ino === stat.ino && then.dev === stat.dev ? 'the same' : 'there';
    } catch (error) {
        if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return 'there';
        // On a drive that is not plugged in, it will be back.
        return await folderState(path.dirname(key)) === 'unavailable' ? 'there' : 'gone';
    }
}
