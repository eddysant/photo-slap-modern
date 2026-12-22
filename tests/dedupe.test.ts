import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findExactDuplicates, scanFiles } from '../electron/dedupe';

let dir: string;

beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-dedupe-'));
    await fs.writeFile(path.join(dir, 'one.jpg'), 'identical-bytes');
    await fs.writeFile(path.join(dir, 'two.jpg'), 'identical-bytes');
    await fs.writeFile(path.join(dir, 'other.jpg'), 'different-bytes!'); // same size, different content
    await fs.writeFile(path.join(dir, 'small.png'), 'tiny');
});

afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
});

describe('findExactDuplicates', () => {
    it('groups files with identical content only', async () => {
        const groups = await findExactDuplicates(dir);
        expect(groups).toHaveLength(1);
        expect(groups[0].files.map(f => path.basename(f)).sort()).toEqual(['one.jpg', 'two.jpg']);
    });
});

describe('scanFiles', () => {
    it('lists image files for perceptual hashing', async () => {
        const files = await scanFiles(dir);
        const names = files.map(f => path.basename(f)).sort();
        expect(names).toEqual(['one.jpg', 'other.jpg', 'small.png', 'two.jpg']);
    });
});

describe('uppercase extensions', () => {
    let upperDir: string;

    beforeAll(async () => {
        upperDir = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-upper-'));
        // Cameras and phones routinely write uppercase extensions (IMG_0001.JPG).
        // The slideshow scanner lowercases before matching, so these files show
        // up in the show — the duplicate finder must not silently ignore them.
        await fs.writeFile(path.join(upperDir, 'IMG_0001.JPG'), 'same-bytes-here');
        await fs.writeFile(path.join(upperDir, 'IMG_0002.JPG'), 'same-bytes-here');
        await fs.writeFile(path.join(upperDir, 'CLIP.MOV'), 'video-bytes-aaaa');
        await fs.writeFile(path.join(upperDir, 'copy.MOV'), 'video-bytes-aaaa');
    });

    afterAll(async () => {
        await fs.rm(upperDir, { recursive: true, force: true });
    });

    it('scanFiles finds uppercase image extensions', async () => {
        const names = (await scanFiles(upperDir)).map(f => path.basename(f)).sort();
        expect(names).toEqual(['IMG_0001.JPG', 'IMG_0002.JPG']);
    });

    it('scanFiles finds uppercase video extensions', async () => {
        const names = (await scanFiles(upperDir, 'videos')).map(f => path.basename(f)).sort();
        expect(names).toEqual(['CLIP.MOV', 'copy.MOV']);
    });

    it('findExactDuplicates groups uppercase-extension duplicates', async () => {
        const groups = await findExactDuplicates(upperDir);
        const grouped = groups.map(g => g.files.map(f => path.basename(f)).sort()).sort();
        expect(grouped).toEqual([['CLIP.MOV', 'copy.MOV'], ['IMG_0001.JPG', 'IMG_0002.JPG']]);
    });
});

/**
 * A duplicate is a second copy of the bytes, and trashing it must leave the
 * first one standing. One file reached by two paths is not that: through a
 * symlinked folder, trashing "the copy" trashes the file itself, and the
 * keeper vanishes with it. A hard link is the same file twice over, so
 * trashing one name frees nothing. Neither may be offered as a duplicate.
 */
describe('one file under two names is not a duplicate', () => {
    let linkDir: string;

    beforeAll(async () => {
        linkDir = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-dedupe-links-'));
        await fs.mkdir(path.join(linkDir, 'A'));
        await fs.writeFile(path.join(linkDir, 'A', 'x.jpg'), 'only-one-copy-of-these-bytes');
        await fs.symlink('A', path.join(linkDir, 'linkA'));
        await fs.link(path.join(linkDir, 'A', 'x.jpg'), path.join(linkDir, 'A', 'hard.jpg'));
    });

    afterAll(async () => {
        await fs.rm(linkDir, { recursive: true, force: true });
    });

    it('finds no duplicates in a folder holding a single file', async () => {
        expect(await findExactDuplicates(linkDir)).toEqual([]);
    });

    it('still finds a real copy sitting beside the links', async () => {
        await fs.writeFile(path.join(linkDir, 'real-copy.jpg'), 'only-one-copy-of-these-bytes');
        try {
            const groups = await findExactDuplicates(linkDir);
            expect(groups).toHaveLength(1);
            expect(groups[0].files).toHaveLength(2);
            expect(groups[0].files.some(f => f.includes(`${path.sep}linkA${path.sep}`))).toBe(false);
        } finally {
            await fs.rm(path.join(linkDir, 'real-copy.jpg'));
        }
    });
});

/**
 * One folder nobody may list — most external drives have one at their root —
 * used to fail the whole scan. (Root can list anything, and passes either way.)
 */
describe('a folder that cannot be listed', () => {
    it('is passed over, and the rest is compared', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-dedupe-locked-'));
        const locked = path.join(root, 'Private');
        await fs.mkdir(locked);
        for (const name of ['a.jpg', 'b.jpg']) await fs.writeFile(path.join(root, name), 'identical-bytes');
        await fs.chmod(locked, 0);
        try {
            expect(await findExactDuplicates(root)).toHaveLength(1);
            expect(await scanFiles(root)).toHaveLength(2);
        } finally {
            await fs.chmod(locked, 0o755);
            await fs.rm(root, { recursive: true, force: true });
        }
    });
});
