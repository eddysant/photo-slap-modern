import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { lookupDates } from '../electron/dateTaken';
import { lookupNotes, storeNotes } from '../electron/photoNotes';
import { createStampedCache, loadStamped, serializeStamped, type StampedCache } from '../electron/stampedCache';

const isString = (v: unknown): v is string => typeof v === 'string';
let dir: string;
let cache: StampedCache<string>;
beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-renamed-'));
    cache = createStampedCache<string>();
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const at = (name: string) => path.join(dir, name);
let day = 0;
/** A photo of its own size and date. */
const photo = async (name: string, body = name.padEnd(20 + ++day), date = new Date(Date.UTC(2020, 0, ++day))) => {
    await fs.mkdir(path.dirname(at(name)), { recursive: true });
    await fs.writeFile(at(name), body);
    await fs.utimes(at(name), date, date);
};
const look = async (...names: string[]) => {
    const { stamps } = await lookupNotes(names.map(at), cache);
    storeNotes(names.map(n => ({ path: at(n), stamp: stamps[at(n)], value: `seen ${n}` })), cache, isString, () => true);
};
const known = async (...names: string[]) => {
    const found = (await lookupNotes(names.map(at), cache)).known;
    return names.map(n => found[at(n)]);
};
const rename = (from: string, to: string) => fs.rename(at(from), at(to));

describe('what is known about a file that has been renamed', () => {
    it('is still known, and only once', async () => {
        await photo('a.jpg');
        await look('a.jpg');
        await rename('a.jpg', 'b.jpg');
        expect(await known('b.jpg')).toEqual(['seen a.jpg']);
        expect(cache.followed).toBe(1);
        expect(cache.dirty).toBe(true);
        expect(await known('b.jpg')).toEqual(['seen a.jpg']);
        expect(cache.followed).toBe(1); // it is filed there now
    });

    it('goes with a folder that was renamed', async () => {
        await photo('trip/a.jpg');
        await look('trip/a.jpg');
        await rename('trip', 'Trip 2020');
        expect(await known('Trip 2020/a.jpg')).toEqual(['seen trip/a.jpg']);
    });

    // Asked one at a time and lowest first: each takes the name of one that has not been asked about yet.
    it('goes to the right photo when a series closes a gap', async () => {
        for (const n of [2, 3, 4]) await photo(`[${n}].jpg`);
        await look('[2].jpg', '[3].jpg', '[4].jpg');
        for (const n of [2, 3, 4]) await rename(`[${n}].jpg`, `[${n - 1}].jpg`);
        for (const n of [3, 2, 1]) expect(await known(`[${n}].jpg`)).toEqual([`seen [${n + 1}].jpg`]);
    });

    it('and still does after a restart in the middle of that', async () => {
        for (const n of [2, 3]) await photo(`[${n}].jpg`);
        await look('[2].jpg', '[3].jpg');
        for (const n of [2, 3]) await rename(`[${n}].jpg`, `[${n - 1}].jpg`);
        expect(await known('[2].jpg')).toEqual(['seen [3].jpg']);
        cache = createStampedCache(loadStamped(JSON.parse(serializeStamped(cache.snapshot(), 1)), 1, isString));
        expect(await known('[1].jpg')).toEqual(['seen [2].jpg']);
    });

    it('is not known of a file that was edited as well', async () => {
        await photo('a.jpg');
        await look('a.jpg');
        await rename('a.jpg', 'b.jpg');
        await fs.appendFile(at('b.jpg'), 'more');
        expect(await known('b.jpg')).toEqual([undefined]);
    });

    it('works for the dates of a date sort', async () => {
        const dates = createStampedCache<number>();
        let reads = 0;
        const readTaken = async () => { reads++; return 42; };
        await photo('a.jpg');
        await lookupDates([at('a.jpg')], { cache: dates, readTaken });
        await rename('a.jpg', 'b.jpg');
        expect(await lookupDates([at('b.jpg')], { cache: dates, readTaken })).toEqual({ [at('b.jpg')]: 42 });
        expect(reads).toBe(1);
    });
});

describe('two files with one size and one date', () => {
    const date = new Date(Date.UTC(2021, 5, 1));

    it('are told apart while the first is still there', async () => {
        await photo('a.bmp', 'AAAA', date);
        await look('a.bmp');
        await photo('b.bmp', 'BBBB', date);
        expect(await known('b.bmp', 'a.bmp')).toEqual([undefined, 'seen a.bmp']);
    });

    it('are both looked at again when it cannot be told which is which', async () => {
        await photo('a.bmp', 'AAAA', date);
        await photo('b.bmp', 'BBBB', date);
        await look('a.bmp', 'b.bmp');
        await rename('a.bmp', 'c.bmp');
        await rename('b.bmp', 'd.bmp');
        expect(await known('c.bmp', 'd.bmp')).toEqual([undefined, undefined]);
    });

    it('do not both get what was known about one', async () => {
        await photo('a.bmp', 'AAAA', date);
        await look('a.bmp');
        await rename('a.bmp', 'c.bmp');
        await photo('d.bmp', 'DDDD', date);
        expect((await known('c.bmp', 'd.bmp')).filter(Boolean)).toHaveLength(1);
    });
});

describe('a name that still finds the file', () => {
    it('is a rename when only its case changed, and a hard link keeps both', async () => {
        await photo('a.JPG');
        await look('a.JPG');
        await fs.link(at('a.JPG'), at('b.jpg')); // what stat says of a.JPG and a.jpg on a Mac's disk
        expect(await known('b.jpg', 'a.JPG')).toEqual(['seen a.JPG', 'seen a.JPG']);
    });
});

describe('a file whose drive is not plugged in', () => {
    it('is not gone, so a copy of it is looked at and it stays known', async () => {
        const mount = process.platform === 'darwin' ? '/Volumes' : '/media';
        const away = path.join(mount, 'photo-slap-no-such-drive', 'a.jpg');
        await photo('copy.jpg');
        const { stamps } = await lookupNotes([at('copy.jpg')], cache);
        cache.set(away, stamps[at('copy.jpg')], 'seen on the drive');
        expect(await known('copy.jpg')).toEqual([undefined]);
        expect(cache.get(away, stamps[at('copy.jpg')])).toBe('seen on the drive');
    });
});
