import fs from 'node:fs/promises'
import sharp from 'sharp'
import type { DisplayBox } from './displayFit'
import { fileKeyFor } from './imageDeriver'

/**
 * Enlarged copies of small photos: which photos want one, and where it is
 * kept. The enlarging is the renderer's (`src/workers/upscaleWorker.ts`),
 * because that is where the GPU can be reached; the files themselves are
 * never touched.
 *
 * A copy is kept in the derived-image cache, beside the downscales, under the
 * same key: path, mtime and size, so an edited photo is a new one.
 */

/** Less than this and the photo's own pixels very nearly do. */
const MIN_SCALE = 1.5;
/** What the model does in one go. */
const MAX_SCALE = 4;
/** Work grows with the pixels: this is about four times a 640x480 photo's. */
const MAX_SOURCE_PIXELS = 1_320_000;
const MAX_DIM = 4096;

export type UpscalePlan =
    /** Large enough already, or nothing that can be enlarged. */
    | { state: 'no' }
    /** `dim` is the enlarged copy's longest side. */
    | { state: 'ready' | 'make'; key: string; dim: number };

/** The longest side `photo` should be enlarged to, to fill `box`; null when it should be left alone. */
export function upscaledDim(photo: { w: number; h: number }, box: DisplayBox): number | null {
    if (photo.w < 1 || photo.h < 1 || photo.w * photo.h > MAX_SOURCE_PIXELS) return null;
    const longest = Math.max(photo.w, photo.h);
    const scale = Math.min(box.w / photo.w, box.h / photo.h, MAX_SCALE, MAX_DIM / longest);
    return scale < MIN_SCALE ? null : Math.round(longest * scale);
}

const entryName = (key: string, dim: number) => `${key}-up${dim}.jpg`;

async function keyOf(filePath: string): Promise<string | null> {
    try {
        const { mtimeMs, size } = await fs.stat(filePath);
        return fileKeyFor(filePath, mtimeMs, size);
    } catch {
        return null;
    }
}

export interface UpscaleStoreOptions {
    /** The photo's size as displayed, or null when it cannot be read or is no kind to enlarge. */
    shapeOf: (filePath: string) => Promise<{ w: number; h: number } | null>;
    readEntry: (name: string) => Promise<Buffer | null>;
    writeEntry: (name: string, buffer: Buffer) => Promise<boolean>;
}

export function createUpscaleStore({ shapeOf, readEntry, writeEntry }: UpscaleStoreOptions) {
    return {
        /** Null when the file could not be read, which is worth asking about again. */
        async plan(filePath: string, box: DisplayBox): Promise<UpscalePlan | null> {
            const key = await keyOf(filePath);
            if (!key) return null;
            const shape = await shapeOf(filePath);
            const dim = shape && upscaledDim(shape, box);
            if (!dim) return { state: 'no' };
            return { state: await readEntry(entryName(key, dim)) ? 'ready' : 'make', key, dim };
        },

        /** Null when there is none for the file as it is now: the photo itself is served instead. */
        async read(filePath: string, dim: number): Promise<Buffer | null> {
            const key = await keyOf(filePath);
            return key ? readEntry(entryName(key, dim)) : null;
        },

        /**
         * Keep an enlarged copy. `key` is the one the plan gave, so a photo
         * edited while it was being enlarged is not given the old one's pixels.
         */
        async save(filePath: string, key: string, dim: number, jpeg: Uint8Array): Promise<boolean> {
            if (!Number.isInteger(dim) || dim < 1 || dim > MAX_DIM || key !== await keyOf(filePath)) return false;
            const buffer = Buffer.from(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
            const { format, width = 0, height = 0 } = await sharp(buffer).metadata().catch(() => ({ format: null }) as { format: null; width?: number; height?: number });
            if (format !== 'jpeg' || Math.max(width, height) !== dim) return false;
            return writeEntry(entryName(key, dim), buffer);
        },
    };
}
