import fs from 'node:fs/promises';
import ExifReader from 'exifreader';
import { isSpot, type Spot } from '../src/places';
import { DATED_IMAGE, EXIF_DATE_WINDOWS, parseExifDate, readHead } from './dateTaken';
import { INVALID_HEADER, parseBoxHeader, SHORT_HEADER } from './isoBmff';
import { fileStamp, type StampedCache } from './stampedCache';

/**
 * Where a photo or a video was taken, as the camera wrote it in the file: for
 * searching by place. It stays in the app's own folder on this computer.
 */

const NOWHERE: Spot = [];
/** Ten metres is finer than anything asks for. */
const spotAt = (lat: unknown, lon: unknown): Spot => {
    const spot = [Number(lat), Number(lon)].map(v => Math.round(v * 10_000) / 10_000);
    // Off the coast of Africa, where nobody was: a camera that had no fix yet.
    return isSpot(spot) && (spot[0] !== 0 || spot[1] !== 0) ? spot : NOWHERE;
};

interface InPhoto { taken: number | null; spot: Spot }

/** As far into the file as it takes, and no further than a date is looked for. */
async function readPhoto(filePath: string): Promise<InPhoto> {
    let found: InPhoto = { taken: null, spot: NOWHERE };
    for (const window of EXIF_DATE_WINDOWS) {
        const head = await readHead(filePath, window);
        try {
            const { exif, gps, xmp } = ExifReader.load(head, { expanded: true });
            const taken = parseExifDate(exif?.DateTimeOriginal?.description || xmp?.CreateDate?.description);
            const spot = spotAt(gps?.Latitude ?? NaN, gps?.Longitude ?? NaN);
            found = { taken: taken ?? found.taken, spot: spot.length ? spot : found.spot };
            // It says that it knows, and the place itself is further on.
            const isCutOff = spot.length === 0 && exif?.['GPS Info IFD Pointer'] !== undefined && gps?.Latitude === undefined;
            if (found.taken !== null && !isCutOff) break;
        } catch {
            // none, or cut off: the wider window, then none
        }
        if (head.length < window) break;
    }
    return found;
}

const MOST_BOXES = 256;
/** What is read of a box that may hold it. An iPhone's is about 1KB. */
const MOST_BYTES = 256 * 1024;
/** `+43.6426-079.3871+076.123/`, the way both Apple and Android write it (ISO 6709). */
const WRITTEN = /([+-]\d{1,2}(?:\.\d+)?)([+-]\d{1,3}(?:\.\d+)?)(?:[+-]\d+(?:\.\d+)?)?(?:CRS[\w-]*)?\//;

/**
 * The same in numbers (3GPP's `loci`), which is what ffmpeg, and so a
 * converter using it, makes of it in an .mp4: a language, a name, what it is,
 * and then the longitude first.
 */
function readLoci(inside: Buffer): Spot {
    const at = inside.indexOf('loci', 0, 'latin1');
    if (at < 0) return NOWHERE;
    const named = inside.indexOf(0, at + 10);
    if (named < 0 || named + 10 > inside.length) return NOWHERE;
    return spotAt(inside.readInt32BE(named + 6) / 65536, inside.readInt32BE(named + 2) / 65536);
}

/** The boxes between two places in the file, without what is in them. */
async function* boxesIn(file: fs.FileHandle, from: number, end: number) {
    const header = Buffer.alloc(16);
    for (let at = from, n = 0; at + 8 <= end && n < MOST_BOXES; n++) {
        const { bytesRead } = await file.read(header, 0, 16, at);
        const box = parseBoxHeader(header.subarray(0, bytesRead), 0);
        if (box === SHORT_HEADER || box === INVALID_HEADER) return;
        const to = box.declaredSize === null ? end : Math.min(end, at + box.declaredSize);
        yield { type: box.type, from: at + box.headerSize, to };
        at = to;
    }
}

/** In `moov`, under `meta` in a file from an iPhone and `udta` in others. The index can be behind gigabytes of video, so it is found by its header. */
async function readVideo(filePath: string, size: number): Promise<Spot> {
    const file = await fs.open(filePath, 'r');
    try {
        for await (const box of boxesIn(file, 0, size)) {
            if (box.type !== 'moov') continue;
            for await (const { type, from, to } of boxesIn(file, box.from, box.to)) {
                if (type !== 'meta' && type !== 'udta') continue;
                const room = Buffer.alloc(Math.min(to - from, MOST_BYTES));
                const inside = room.subarray(0, (await file.read(room, 0, room.length, from)).bytesRead);
                const written = WRITTEN.exec(inside.toString('latin1'));
                const spot = written ? spotAt(written[1], written[2]) : readLoci(inside);
                if (spot.length) return spot;
            }
        }
        return NOWHERE;
    } finally {
        await file.close();
    }
}

/** Null when the file could not be read, which is not the same as not saying. */
export async function readPlace(filePath: string, dates?: StampedCache<number>): Promise<Spot | null> {
    try {
        const { size, mtimeMs } = await fs.stat(filePath);
        if (!DATED_IMAGE.test(filePath)) return /\.(mp4|m4v|mov)$/i.test(filePath) ? await readVideo(filePath, size) : NOWHERE;
        const { taken, spot } = await readPhoto(filePath);
        const stamp = fileStamp(size, mtimeMs);
        if (dates && dates.get(filePath, stamp) === undefined) dates.set(filePath, stamp, taken ?? mtimeMs);
        return spot;
    } catch {
        return null;
    }
}
