import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { availabilityOf } from '../electron/libraryAvailability';
import { __resetAllowedRoots, allowRoot, ownerRootOf } from '../electron/pathAccess';

const err = (code: string) => Object.assign(new Error(code), { code });
/** A stat that answers from a table: a directory, a file, or an error code. */
const fakeStat = (table: Record<string, 'dir' | 'file' | string>) => async (p: string) => {
    const entry = table[p] ?? 'ENOENT';
    if (entry === 'dir' || entry === 'file') return { isDirectory: () => entry === 'dir' };
    throw err(entry);
};

describe('availabilityOf', () => {
    it('a file that is there failed for its contents: present', async () => {
        expect(await availabilityOf('/lib/a.jpg', '/lib', fakeStat({ '/lib/a.jpg': 'file', '/lib': 'dir' }))).toBe('present');
    });

    it('a file gone from a library that is still there is missing', async () => {
        expect(await availabilityOf('/lib/a.jpg', '/lib', fakeStat({ '/lib': 'dir' }))).toBe('missing');
    });

    it('a file whose library folder is gone is unavailable, not missing', async () => {
        expect(await availabilityOf('/Volumes/Drive/lib/a.jpg', '/Volumes/Drive/lib', fakeStat({}))).toBe('unavailable');
    });

    it('a volume answering with an I/O error is unavailable even if its root still stats', async () => {
        for (const code of ['EIO', 'ENXIO', 'ETIMEDOUT', 'ESTALE', 'ENOTCONN']) {
            expect(await availabilityOf('/lib/a.jpg', '/lib', fakeStat({ '/lib/a.jpg': code, '/lib': 'dir' })), code).toBe('unavailable');
        }
    });

    it('permission denied on one file is about that file: it is skipped, never waited for', async () => {
        expect(await availabilityOf('/lib/a.jpg', '/lib', fakeStat({ '/lib/a.jpg': 'EACCES', '/lib': 'dir' }))).toBe('missing');
    });

    it('a root that is now a file is not the library', async () => {
        expect(await availabilityOf('/lib/a.jpg', '/lib', fakeStat({ '/lib': 'file' }))).toBe('unavailable');
    });

    it('with no opened folder to consult there is nothing to wait for', async () => {
        expect(await availabilityOf('/elsewhere/a.jpg', null, fakeStat({}))).toBe('missing');
    });
});

describe('against a real folder that goes away', () => {
    let base: string;
    afterEach(() => {
        __resetAllowedRoots();
        fs.rmSync(base, { recursive: true, force: true });
    });

    it('finds the owning library even once it has gone, and calls the file unavailable', async () => {
        base = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-slap-avail-'));
        const lib = path.join(base, 'Drive', 'Photos');
        fs.mkdirSync(path.join(lib, 'Keep'), { recursive: true });
        const photo = path.join(lib, '2024', 'a.jpg');
        fs.mkdirSync(path.dirname(photo));
        fs.writeFileSync(photo, 'x');
        allowRoot(lib);
        allowRoot(path.join(lib, 'Keep')); // a quick-move target inside the library

        const owner = ownerRootOf(photo);
        expect(owner).not.toBeNull();
        expect(ownerRootOf(path.join(lib, 'Keep', 'b.jpg'))).toBe(owner); // the shallowest, the library itself
        expect(ownerRootOf(path.join(base, 'elsewhere.jpg'))).toBeNull();
        expect(await availabilityOf(photo, owner)).toBe('present');

        fs.rmSync(photo);
        expect(await availabilityOf(photo, ownerRootOf(photo))).toBe('missing');

        // The drive goes: the whole tree, root included.
        fs.rmSync(path.join(base, 'Drive'), { recursive: true });
        expect(ownerRootOf(photo)).toBe(owner);
        expect(await availabilityOf(photo, ownerRootOf(photo))).toBe('unavailable');
    });
});
