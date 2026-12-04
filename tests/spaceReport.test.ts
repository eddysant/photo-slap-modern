import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { kindOf, summarizeSpace, scanSpace, LARGEST_LIMIT, measureTrash, trashFolderFor } from '../electron/spaceReport';
import { SUPPORTED_EXTENSIONS } from '../electron/fileScanner';
import { UNSUPPORTED_MEDIA_EXTENSIONS } from '../electron/libraryHealth';

describe('kindOf', () => {
    it('sorts by extension, case-insensitively', () => {
        expect(kindOf('/l/IMG_1.JPG')).toBe('photo');
        expect(kindOf('/l/clip.MOV')).toBe('video');
        expect(kindOf('/l/notes.txt')).toBe('other');
        expect(kindOf('/l/README')).toBe('other');
    });

    it('counts media the slideshow will not play as media all the same', () => {
        expect(kindOf('/l/a.CR2')).toBe('photo');
        expect(kindOf('/l/a.avi')).toBe('video');
    });

    it('knows every format the app plays or names as unsupported', () => {
        for (const ext of [...SUPPORTED_EXTENSIONS, ...UNSUPPORTED_MEDIA_EXTENSIONS]) {
            expect(kindOf(`/l/x${ext}`), ext).not.toBe('other');
        }
    });
});

describe('summarizeSpace', () => {
    const root = '/lib';
    const entries = [
        { path: '/lib/Trips/a.jpg', size: 100 },
        { path: '/lib/Trips/b.mov', size: 5000 },
        { path: '/lib/Trips/deep/c.mp4', size: 3000 },
        { path: '/lib/Backup/a.jpg', size: 100 },
        { path: '/lib/Backup/archive.zip', size: 800 },
        { path: '/lib/loose.png', size: 50 },
        { path: '/lib/.photo-slap-quarantine/x.jpg', size: 400 },
        { path: '/lib/Trips/.DS_Store', size: 6 },
        { path: '/elsewhere/z.jpg', size: 99999 },
    ];
    const r = summarizeSpace(entries, [root]);

    it('adds everything under the roots and nothing outside them', () => {
        expect(r.total).toEqual({ files: 8, bytes: 9456 });
    });

    it('splits by kind, and keeps hidden files apart', () => {
        expect(r.kinds.photo).toEqual({ files: 3, bytes: 250 });
        expect(r.kinds.video).toEqual({ files: 2, bytes: 8000 });
        expect(r.kinds.other).toEqual({ files: 1, bytes: 800 });
        expect(r.hidden).toEqual({ files: 2, bytes: 406 });
    });

    it('rolls nested folders up to the first level, largest first', () => {
        expect(r.folders.map(f => [f.folder, f.bytes, f.videoBytes])).toEqual([
            ['/lib/Trips', 8100, 8000],
            ['/lib/Backup', 900, 0],
            ['/lib', 50, 0],
        ]);
    });

    it('groups by extension, ignoring case', () => {
        const s = summarizeSpace([{ path: '/lib/a.JPG', size: 1 }, { path: '/lib/b.jpg', size: 2 }], [root]);
        expect(s.extensions).toEqual([{ ext: '.jpg', kind: 'photo', files: 2, bytes: 3 }]);
    });

    it('lists the largest visible files, largest first', () => {
        expect(r.largest.map(l => l.path)).toEqual([
            '/lib/Trips/b.mov', '/lib/Trips/deep/c.mp4', '/lib/Backup/archive.zip',
            // a tie goes by path, so the order is the same on every scan
            '/lib/Backup/a.jpg', '/lib/Trips/a.jpg', '/lib/loose.png',
        ]);
    });

    it('caps the largest list', () => {
        const many = Array.from({ length: LARGEST_LIMIT + 20 }, (_, i) => ({ path: `/lib/f${i}.jpg`, size: i }));
        const s = summarizeSpace(many, [root]);
        expect(s.largest).toHaveLength(LARGEST_LIMIT);
        expect(s.largest[0].size).toBe(LARGEST_LIMIT + 19);
    });

    it('does not take a sibling sharing the root\'s name as part of it', () => {
        expect(summarizeSpace([{ path: '/lib2/a.jpg', size: 5 }], [root]).total.files).toBe(0);
    });
});

describe('scanSpace', () => {
    let dir: string;

    beforeAll(async () => {
        dir = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-space-'));
        await fs.mkdir(path.join(dir, 'A'));
        await fs.writeFile(path.join(dir, 'A', 'x.jpg'), Buffer.alloc(1000));
        await fs.writeFile(path.join(dir, 'clip.mp4'), Buffer.alloc(3000));
        await fs.mkdir(path.join(dir, '.hidden'));
        await fs.writeFile(path.join(dir, '.hidden', 'blob.bin'), Buffer.alloc(200));
        // One file under three names: none of them is more space.
        await fs.symlink('A', path.join(dir, 'linkA'));
        await fs.link(path.join(dir, 'A', 'x.jpg'), path.join(dir, 'A', 'hard.jpg'));
    });

    afterAll(async () => {
        await fs.rm(dir, { recursive: true, force: true });
    });

    it('counts one physical file once, however many names it has', async () => {
        const r = await scanSpace([dir]);
        expect(r.total).toEqual({ files: 3, bytes: 4200 });
        expect(r.kinds.photo).toEqual({ files: 1, bytes: 1000 });
        expect(r.kinds.video).toEqual({ files: 1, bytes: 3000 });
        expect(r.hidden).toEqual({ files: 1, bytes: 200 });
        expect(r.largest.some(l => l.path.includes(`${path.sep}linkA${path.sep}`))).toBe(false);
    });

    it('reports the volume the library lives on', async () => {
        const r = await scanSpace([dir]);
        expect(r.volumes).toHaveLength(1);
        expect(r.volumes[0].total).toBeGreaterThan(r.volumes[0].free);
    });

    it('counts the same volume once when two roots share it', async () => {
        const r = await scanSpace([path.join(dir, 'A'), dir]);
        expect(r.volumes).toHaveLength(1);
        expect(r.total.files).toBe(3);
    });

    it('admits a folder it could not read rather than reporting short totals as whole', async () => {
        const locked = path.join(dir, 'locked');
        await fs.mkdir(locked);
        await fs.writeFile(path.join(locked, 'secret.jpg'), Buffer.alloc(10));
        await fs.chmod(locked, 0o000);
        try {
            const r = await scanSpace([dir]);
            expect(r.unreadable).toBe(1);
        } finally {
            await fs.chmod(locked, 0o700);
            await fs.rm(locked, { recursive: true });
        }
    });
});

/**
 * Reads the source. App's keydown handler is on the window, where Backspace
 * trashes the slide on screen — behind this window, while the user is reading
 * about what fills their drive.
 */
describe('the space report owns the keyboard while it is open', () => {
    it('listens in the capture phase and stops every key before acting on any', async () => {
        const source = await fs.readFile(path.join(import.meta.dirname, '../src/components/SpaceReportModal.tsx'), 'utf8');
        expect(source).toMatch(/addEventListener\('keydown', onKey, true\)/);
        expect(source).toMatch(/removeEventListener\('keydown', onKey, true\)/);
        const handler = source.slice(source.indexOf('const onKey'), source.indexOf("addEventListener('keydown', onKey"));
        const stop = handler.indexOf('e.stopPropagation()');
        expect(stop).toBeGreaterThan(-1);
        expect(stop).toBeLessThan(handler.indexOf("if (e.key === 'Escape')"));
    });
});

describe("the drive's Trash", () => {
    it('counts every file once, nested folders included, links not followed', async () => {
        const t = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-trash-'));
        try {
            await fs.writeFile(path.join(t, 'a.jpg'), Buffer.alloc(1000));
            await fs.mkdir(path.join(t, 'Folder 1'));
            await fs.writeFile(path.join(t, 'Folder 1', 'b.mov'), Buffer.alloc(5000));
            await fs.link(path.join(t, 'a.jpg'), path.join(t, 'a copy.jpg'));
            await fs.symlink('/etc/hosts', path.join(t, 'link'));
            expect(await measureTrash(t)).toEqual({ files: 2, bytes: 6000 });
        } finally {
            await fs.rm(t, { recursive: true, force: true });
        }
    });

    it('is empty when it has never been made, and unknown when it cannot be read', async () => {
        expect(await measureTrash(path.join(os.tmpdir(), 'photo-slap-no-such-trash'))).toEqual({ files: 0, bytes: 0 });
        const t = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-trash-'));
        await fs.chmod(t, 0o000);
        try {
            expect(await measureTrash(t)).toBeNull();
        } finally {
            await fs.chmod(t, 0o700);
            await fs.rm(t, { recursive: true, force: true });
        }
    });

    it("is the home Trash on the home folder's drive", async () => {
        const home = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-home-'));
        try {
            expect(await trashFolderFor(home, home)).toBe(path.join(home, '.Trash'));
        } finally {
            await fs.rm(home, { recursive: true, force: true });
        }
    });
});

describe("the drive's Trash, as macOS leaves it", () => {
    it('does not count the .DS_Store macOS writes to remember where files came from', async () => {
        const t = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-trash-'));
        try {
            await fs.writeFile(path.join(t, 'a.jpg'), Buffer.alloc(100));
            await fs.writeFile(path.join(t, '.DS_Store'), Buffer.alloc(6148));
            expect(await measureTrash(t)).toEqual({ files: 1, bytes: 100 });
        } finally {
            await fs.rm(t, { recursive: true, force: true });
        }
    });
});
