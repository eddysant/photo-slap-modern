import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { fileStamp, createStampedCache } from '../electron/stampedCache';
import { readPlace } from '../electron/placeTaken';

let dir: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-places-')); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

const put = async (name: string, body: Buffer) => {
    const p = path.join(dir, name);
    await fs.writeFile(p, body);
    return p;
};

const dms = (v: number) => {
    const a = Math.abs(v);
    const m = (a % 1) * 60;
    return `${Math.floor(a)}/1 ${Math.floor(m)}/1 ${Math.round((m % 1) * 6000)}/100`;
};
const photo = (spot: [number, number] | null, taken?: string) => {
    const exif: Record<string, Record<string, string>> = { IFD0: { Make: 'Test' } };
    if (taken) exif.IFD2 = { DateTimeOriginal: taken };
    if (spot) {
        exif.IFD3 = {
            GPSLatitudeRef: spot[0] < 0 ? 'S' : 'N', GPSLatitude: dms(spot[0]),
            GPSLongitudeRef: spot[1] < 0 ? 'W' : 'E', GPSLongitude: dms(spot[1]),
        };
    }
    return sharp({ create: { width: 32, height: 32, channels: 3, background: '#864' } }).jpeg().withExif(exif).toBuffer();
};

describe('a photo', () => {
    it.each([[43.6426, -79.3871], [-33.8568, 151.2153], [-22.9519, -43.2105], [51.4779, 0.0015]] as [number, number][])('says where it was taken: %f, %f', async (lat, lon) => {
        const spot = await readPlace(await put('a.jpg', await photo([lat, lon])));
        expect(spot).toHaveLength(2);
        expect(spot![0]).toBeCloseTo(lat, 3);
        expect(spot![1]).toBeCloseTo(lon, 3);
    });

    it('has none when it does not say, or says 0, 0', async () => {
        expect(await readPlace(await put('a.jpg', await photo(null)))).toEqual([]);
        expect(await readPlace(await put('b.jpg', await photo([0, 0])))).toEqual([]);
        expect(await readPlace(await put('c.jpg', Buffer.from('not a photo')))).toEqual([]);
    });

    it('is not said to have none when it could not be read', async () => {
        expect(await readPlace(path.join(dir, 'gone.jpg'))).toBeNull();
        expect(await readPlace(path.join(dir, 'gone.mov'))).toBeNull();
    });

    it('has its date remembered from the same reading', async () => {
        const dates = createStampedCache<number>();
        const dated = await put('a.jpg', await photo([43.6, -79.4], '2019:07:04 12:00:00'));
        const undated = await put('b.jpg', await photo([43.6, -79.4]));
        for (const p of [dated, undated]) await readPlace(p, dates);
        const { size, mtimeMs } = await fs.stat(dated);
        expect(dates.get(dated, fileStamp(size, mtimeMs))).toBe(new Date(2019, 6, 4, 12).getTime());
        const other = await fs.stat(undated);
        expect(dates.get(undated, fileStamp(other.size, other.mtimeMs))).toBe(other.mtimeMs);
    });
});

const box = (type: string, ...inside: Buffer[]) => {
    const body = Buffer.concat(inside);
    const header = Buffer.alloc(8);
    header.writeUInt32BE(body.length + 8);
    header.write(type, 4, 'latin1');
    return Buffer.concat([header, body]);
};
const text = (s: string) => Buffer.from(s, 'latin1');
const ftyp = box('ftyp', text('qt  \0\0\0\0qt  '));

describe('a video', () => {
    it('says it at the end of an iPhone’s, in meta', async () => {
        const p = await put('a.mov', Buffer.concat([ftyp, box('mdat', Buffer.alloc(500_000, 7)),
            box('moov', box('mvhd', Buffer.alloc(100)), box('trak', Buffer.alloc(3000)),
                box('meta', box('keys', text('com.apple.quicktime.location.ISO6709')), box('ilst', text('data+43.6426-079.3871+076.123/')))),
        ]));
        expect(await readPlace(p)).toEqual([43.6426, -79.3871]);
    });

    it('says it in udta of an Android’s, with no height', async () => {
        const p = await put('a.mp4', Buffer.concat([ftyp, box('moov', box('udta', box('\xa9xyz', text('\0\x12\x15\xc7-33.8568+151.2153/')))), box('mdat', Buffer.alloc(100))]));
        expect(await readPlace(p)).toEqual([-33.8568, 151.2153]);
    });

    it('has none in the picture itself, however much that looks like one', async () => {
        const p = await put('a.mp4', Buffer.concat([ftyp, box('mdat', text('+43.6426-079.3871/')), box('moov', box('trak', text('+43.6426-079.3871/')), box('udta', text('Lavf60')))]));
        expect(await readPlace(p)).toEqual([]);
    });

    it('has none when it is cut short, empty, or of a kind that never says', async () => {
        expect(await readPlace(await put('a.mp4', ftyp))).toEqual([]);
        expect(await readPlace(await put('b.mp4', Buffer.alloc(0)))).toEqual([]);
        expect(await readPlace(await put('c.mp4', Buffer.alloc(64)))).toEqual([]);
        expect(await readPlace(await put('d.webm', text('+43.6426-079.3871/')))).toEqual([]);
    });

    it.skipIf(spawnSync('ffmpeg', ['-version']).status !== 0).each(['mov', 'mp4'])('says it in a real .%s', async kind => {
        const p = path.join(dir, `real.${kind}`);
        execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=d=1:s=64x64', '-metadata', 'location=+43.6426-079.3871/', '-metadata', 'location-eng=+43.6426-079.3871/', '-pix_fmt', 'yuv420p', p]);
        const [lat, lon] = (await readPlace(p))!;
        expect(lat).toBeCloseTo(43.6426, 3);
        expect(lon).toBeCloseTo(-79.3871, 3);
    });
});
