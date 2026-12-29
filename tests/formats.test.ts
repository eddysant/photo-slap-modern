import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { SUPPORTED_EXTENSIONS, VIDEO_EXTENSIONS } from '../electron/fileScanner';
import { scanLibraryHealth, UNSUPPORTED_MEDIA_EXTENSIONS } from '../electron/libraryHealth';
import { readBmpHeader } from '../electron/bmpStructure';
import { createImageDeriver } from '../electron/imageDeriver';
import { findExactDuplicates, scanFiles } from '../electron/dedupe';
import { isHeic, isScalableImage, isVideo, needsTranscode } from '../src/formats';
import { getDisplayUrl } from '../src/utils';

const PHOTOS = [...SUPPORTED_EXTENSIONS].filter(ext => !VIDEO_EXTENSIONS.has(ext));

/** Uncompressed, 24 bits a pixel. */
function bmp(width: number, height: number): Buffer {
    const row = Math.ceil((width * 24) / 32) * 4;
    const file = Buffer.alloc(54 + row * height, 0x80);
    file.fill(0, 0, 54);
    file.write('BM');
    file.writeUInt32LE(file.length, 2);
    file.writeUInt32LE(54, 10);
    file.writeUInt32LE(40, 14);
    file.writeInt32LE(width, 18);
    file.writeInt32LE(height, 22);
    file.writeUInt16LE(1, 26);
    file.writeUInt16LE(24, 28);
    return file;
}

/** One grey page after another, each its own size, as a scanner writes them. */
function pagedTiff(pages: { w: number; h: number }[]): Buffer {
    const parts: Buffer[] = [Buffer.from([0x49, 0x49, 42, 0, 0, 0, 0, 0])];
    let at = 8;
    let linkAt = 4;
    const links: [number, number][] = [];
    for (const { w, h } of pages) {
        const pixels = Buffer.alloc(w * h + ((w * h) % 2), 0x90);
        parts.push(pixels);
        const pixelsAt = at;
        at += pixels.length;
        const tags = [[256, w], [257, h], [258, 8], [259, 1], [262, 1], [273, pixelsAt], [277, 1], [278, h], [279, w * h]];
        const ifd = Buffer.alloc(2 + tags.length * 12 + 4);
        ifd.writeUInt16LE(tags.length, 0);
        tags.forEach(([tag, value], i) => {
            ifd.writeUInt16LE(tag, 2 + i * 12);
            ifd.writeUInt16LE(4, 4 + i * 12);
            ifd.writeUInt32LE(1, 6 + i * 12);
            ifd.writeUInt32LE(value, 10 + i * 12);
        });
        links.push([linkAt, at]);
        linkAt = at + ifd.length - 4;
        parts.push(ifd);
        at += ifd.length;
    }
    const file = Buffer.concat(parts);
    for (const [where, to] of links) file.writeUInt32LE(to, where);
    return file;
}

describe('the format lists', () => {
    it('never play a format and call it unsupported', () => {
        expect([...SUPPORTED_EXTENSIONS].filter(ext => UNSUPPORTED_MEDIA_EXTENSIONS.has(ext))).toEqual([]);
    });

    it('agree on what a video is', () => {
        for (const ext of SUPPORTED_EXTENSIONS) expect([ext, isVideo(`a${ext}`)]).toEqual([ext, VIDEO_EXTENSIONS.has(ext)]);
    });

    it('have a way to show every photo format', () => {
        // Main makes a copy of it, or Chromium shows the file itself.
        expect(PHOTOS.filter(ext => !isScalableImage(`a${ext}`)).sort()).toEqual(['.bmp', '.gif']);
        for (const ext of PHOTOS) if (needsTranscode(`a${ext}`)) expect(isScalableImage(`a${ext}`)).toBe(true);
    });

    it('ask for a smaller copy only of what one can be made of', () => {
        expect(getDisplayUrl('/a/b.bmp', 256)).toBe('media://local/a/b.bmp');
        expect(getDisplayUrl('/a/b.TIF', 256)).toBe('media://local/a/b.TIF?w=256');
        expect(getDisplayUrl('/a/b.avif', 256)).toBe('media://local/a/b.avif?w=256');
    });
});

describe('each photo format, for real', () => {
    let root: string;
    const at = (name: string) => path.join(root, name);

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-formats-'));
        const noise = Buffer.from(Array.from({ length: 400 * 360 * 3 }, (_, i) => (i * 7919) % 251));
        const photo = () => sharp(noise, { raw: { width: 400, height: 360, channels: 3 } });
        await photo().jpeg().toFile(at('a.jpg'));
        await fs.copyFile(at('a.jpg'), at('a.jpeg'));
        await fs.copyFile(at('a.jpg'), at('a.jfif'));
        await photo().png().toFile(at('a.png'));
        await photo().webp().toFile(at('a.webp'));
        await photo().avif().toFile(at('a.avif'));
        await photo().tiff().toFile(at('a.tif'));
        await fs.writeFile(at('a.tiff'), pagedTiff([{ w: 400, h: 360 }, { w: 380, h: 500 }]));
        await fs.writeFile(at('a.bmp'), bmp(400, 360));
    });
    afterEach(() => fs.rm(root, { recursive: true, force: true }));

    it('makes a smaller copy of every one it says it can', async () => {
        const deriver = createImageDeriver({ decodeHeic: async () => { throw new Error('not here'); }, concurrency: 2, maxBytes: 1e9, sweepIntervalBytes: 1e9 });
        for (const ext of PHOTOS.filter(e => isScalableImage(`a${e}`) && !isHeic(`a${e}`))) {
            const { buffer } = await deriver.derive(at(`a${ext}`), 128);
            expect([ext, (await sharp(buffer).metadata()).width]).toEqual([ext, 128]);
        }
        // What Chromium cannot show is made into a JPEG at full size too.
        const { buffer, type } = await deriver.derive(at('a.tiff'), null);
        expect([type, (await sharp(buffer).metadata()).width]).toEqual(['image/jpeg', 400]);
    });

    it('finds nothing wrong with a healthy one, pages of different sizes included', async () => {
        for (const deep of [false, true]) {
            const report = await scanLibraryHealth([root], { deep });
            expect(report.scannedFiles).toBe(9);
            expect(report.issues.filter(i => i.category === 'corrupt' || i.category === 'unsupported')).toEqual([]);
        }
    });

    it('still finds a BMP and a TIFF that were cut short', async () => {
        for (const name of ['a.bmp', 'a.tif']) await fs.truncate(at(name), Math.floor((await fs.stat(at(name))).size / 2));
        const report = await scanLibraryHealth([root], { deep: true });
        expect(report.issues.filter(i => i.category === 'corrupt').map(i => path.basename(i.path)).sort()).toEqual(['a.bmp', 'a.tif']);
    });

    it('looks for duplicates among all of them', async () => {
        expect((await scanFiles(root)).map(p => path.extname(p)).sort()).toEqual(['.avif', '.bmp', '.jfif', '.jpeg', '.jpg', '.png', '.tif', '.tiff', '.webp']);
        await fs.copyFile(at('a.bmp'), at('b.BMP'));
        const groups = await findExactDuplicates(root);
        expect(groups.map(g => g.files.map(f => path.basename(f)).sort())).toContainEqual(['a.bmp', 'b.BMP']);
    });
});

describe('a BMP header', () => {
    it('gives the size, whichever way up the rows are', () => {
        const file = bmp(33, 20);
        expect(readBmpHeader(file, file.length)).toEqual({ kind: 'intact', width: 33, height: 20 });
        file.writeInt32LE(-20, 22);
        expect(readBmpHeader(file, file.length)).toEqual({ kind: 'intact', width: 33, height: 20 });
    });

    it('says when a byte of the pixels is missing', () => {
        const file = bmp(33, 20);
        expect(readBmpHeader(file, file.length - 1).kind).toBe('damaged');
    });

    it('reads the old kind, and does not guess at a compressed one', () => {
        const old = Buffer.alloc(26);
        old.write('BM');
        old.writeUInt32LE(26, 10);
        old.writeUInt32LE(12, 14);
        old.writeUInt16LE(8, 18);
        old.writeUInt16LE(4, 20);
        old.writeUInt16LE(1, 22);
        old.writeUInt16LE(24, 24);
        expect(readBmpHeader(old, 26 + 24 * 4)).toEqual({ kind: 'intact', width: 8, height: 4 });
        const packed = bmp(300, 200);
        packed.writeUInt16LE(8, 28);
        packed.writeUInt32LE(1, 30);
        expect(readBmpHeader(packed, 900)).toEqual({ kind: 'intact', width: 300, height: 200 });
    });

    it('is not taken from something else', () => {
        expect(readBmpHeader(Buffer.from('not an image'), 12).kind).toBe('damaged');
        expect(readBmpHeader(Buffer.alloc(64), 64).kind).toBe('damaged');
    });
});
