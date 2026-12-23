import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { availabilityOf, folderState } from '../electron/libraryAvailability';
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

describe('a drive folder that exists before the drive is mounted on it', () => {
    // Device 1 is the startup disk, 2 the drive; the listing is what is in the folder.
    const disk = (devs: Record<string, number>) => async (p: string) => {
        if (devs[p] === undefined) throw err('ENOENT');
        return { isDirectory: () => true, dev: devs[p] };
    };
    const none = async () => [];
    const bare = disk({ '/': 1, '/Volumes': 1, '/Volumes/Drive': 1 });
    const mounted = disk({ '/': 1, '/Volumes': 1, '/Volumes/Drive': 2 });

    it('is still a drive to wait for, whether the library is a folder on it or all of it', async () => {
        expect(await folderState('/Volumes/Drive/Photos', bare, 'darwin', none)).toBe('unavailable');
        expect(await folderState('/Volumes/Drive', bare, 'darwin', none)).toBe('unavailable');
    });

    it('as macOS makes it: closed to listing, with a hidden marker inside', async () => {
        const closed = async () => { throw err('EACCES'); };
        const marked = async () => ['.autodiskmounted'];
        for (const list of [closed, marked]) {
            expect(await folderState('/Volumes/Drive/Photos', bare, 'darwin', list)).toBe('unavailable');
            expect(await folderState('/Volumes/Drive', bare, 'darwin', list)).toBe('unavailable');
        }
        // A drive that is there but will not be listed is not one to wait for.
        expect(await folderState('/Volumes/Drive/Photos', mounted, 'darwin', closed)).toBe('missing');
    });

    it('is told from a mounted drive with nothing on it', async () => {
        expect(await folderState('/Volumes/Drive/Photos', mounted, 'darwin', none)).toBe('missing');
        expect(await folderState('/Volumes/Drive', mounted, 'darwin', none)).toBe('present');
    });

    it('is told from an ordinary folder someone keeps there', async () => {
        expect(await folderState('/Volumes/Drive', bare, 'darwin', async () => ['a.jpg'])).toBe('present');
        expect(await folderState('/Volumes/Drive/Photos', bare, 'darwin', async () => ['a.jpg'])).toBe('missing');
    });

    it('nor does it make a photo on a library that is the whole drive look deleted', async () => {
        expect(await availabilityOf('/Volumes/Drive/a.jpg', '/Volumes/Drive', bare, 'darwin', none)).toBe('unavailable');
        expect(await availabilityOf('/Volumes/Drive', '/Volumes/Drive', bare, 'darwin', none)).toBe('unavailable');
        expect(await availabilityOf('/Volumes/Drive/a.jpg', '/Volumes/Drive', mounted, 'darwin', none)).toBe('missing');
    });
});

describe('folderState', () => {
    const mac = (table: Record<string, string>) => fakeStat({ '/': 'dir', '/Volumes': 'dir', '/Users': 'dir', '/Users/me': 'dir', ...table });

    it('a folder that is there is present', async () => {
        expect(await folderState('/Volumes/Drive/Photos', mac({ '/Volumes/Drive': 'dir', '/Volumes/Drive/Photos': 'dir' }), 'darwin')).toBe('present');
    });

    it('a folder on a drive that has not mounted yet is unavailable — waited for, not given up on', async () => {
        expect(await folderState('/Volumes/Drive/Photos', mac({}), 'darwin')).toBe('unavailable');
        expect(await folderState('/Volumes/Drive', mac({}), 'darwin')).toBe('unavailable');
        expect(await folderState('/Volumes/Drive/a/b/c', mac({}), 'darwin')).toBe('unavailable');
    });

    it('a folder deleted from a drive that is there is missing — waiting would be forever', async () => {
        expect(await folderState('/Volumes/Drive/Photos', mac({ '/Volumes/Drive': 'dir' }), 'darwin')).toBe('missing');
        expect(await folderState('/Users/me/Pictures/gone', mac({}), 'darwin')).toBe('missing');
    });

    it('a file where the folder should be is missing, not present', async () => {
        expect(await folderState('/Users/me/x', mac({ '/Users/me/x': 'file' }), 'darwin')).toBe('missing');
    });

    it('a volume answering with an I/O error is unavailable', async () => {
        expect(await folderState('/Volumes/Share/Photos', mac({ '/Volumes/Share/Photos': 'EIO' }), 'darwin')).toBe('unavailable');
        expect(await folderState('/Volumes/Share/Photos', mac({ '/Volumes/Share': 'ETIMEDOUT' }), 'darwin')).toBe('unavailable');
    });

    it('a permission error on the folder is not a drive outage', async () => {
        expect(await folderState('/Users/me/locked', mac({ '/Users/me/locked': 'EACCES' }), 'darwin')).toBe('missing');
    });

    it('linux mount containers, and a Windows drive letter with no drive', async () => {
        const linux = fakeStat({ '/': 'dir', '/media': 'dir', '/media/me': 'dir', '/run': 'dir', '/run/media': 'dir', '/run/media/me': 'dir', '/mnt': 'dir', '/home': 'dir' });
        expect(await folderState('/media/me/Drive/Photos', linux, 'linux')).toBe('unavailable');
        expect(await folderState('/run/media/me/Drive', linux, 'linux')).toBe('unavailable');
        expect(await folderState('/mnt/drive/Photos', linux, 'linux')).toBe('unavailable');
        expect(await folderState('/home/gone', linux, 'linux')).toBe('missing');
        expect(await folderState('E:\\Photos', fakeStat({}), 'win32')).toBe('unavailable');
        expect(await folderState('C:\\Users\\gone', fakeStat({ 'C:\\': 'dir', 'C:\\Users': 'dir' }), 'win32')).toBe('missing');
    });

    it('against the real disk: a folder here, a deleted one, and an unmounted volume', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-state-'));
        try {
            expect(await folderState(dir)).toBe('present');
            expect(await folderState(path.join(dir, 'gone'))).toBe('missing');
            if (process.platform === 'darwin') {
                expect(await folderState('/Volumes/photo-slap-no-such-drive-' + process.pid + '/Photos')).toBe('unavailable');
            }
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
