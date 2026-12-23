/**
 * Cutting a photo into tiles for the upscaler (`workers/upscaleWorker.ts`)
 * and putting the answers back together. No canvas and no model in here.
 */

/** What the model enlarges by. */
export const MODEL_SCALE = 4;
/**
 * Pixels of photo a tile answers for. Small, so that no one piece of GPU work
 * is long enough to hold up a transition's frames.
 */
const TILE = 128;
/**
 * And what it sees around them. The model's answer near an edge depends on
 * what is past it: with none, the tiles show. Measured at the seam against
 * the whole photo in one piece, 16 is a mean of 0.3 levels in 255; 8 is 0.9.
 */
const MARGIN = 16;
/**
 * How much of the result is the model's; the rest is the photo, smoothly
 * enlarged, which softens what it draws too hard. It draws lines that are not
 * there around a face of some fifty pixels, and more than this shows them.
 */
export const MODEL_SHARE = 0.6;

export interface Tile {
    /** The part of the photo this answers for. */
    x: number; y: number; w: number; h: number;
    /** That, and what is around it. */
    seen: { x: number; y: number; w: number; h: number };
}

export function planTiles(width: number, height: number): Tile[] {
    const tiles: Tile[] = [];
    for (let y = 0; y < height; y += TILE) {
        for (let x = 0; x < width; x += TILE) {
            const w = Math.min(TILE, width - x);
            const h = Math.min(TILE, height - y);
            const left = Math.max(0, x - MARGIN);
            const top = Math.max(0, y - MARGIN);
            tiles.push({
                x, y, w, h,
                seen: { x: left, y: top, w: Math.min(width, x + w + MARGIN) - left, h: Math.min(height, y + h + MARGIN) - top },
            });
        }
    }
    return tiles;
}

/** RGBA bytes to the planes of 0..1 the model reads. */
export function toPlanes(rgba: Uint8ClampedArray): Float32Array {
    const n = rgba.length / 4;
    const planes = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) {
        planes[i] = rgba[i * 4] / 255;
        planes[n + i] = rgba[i * 4 + 1] / 255;
        planes[2 * n + i] = rgba[i * 4 + 2] / 255;
    }
    return planes;
}

/**
 * The model's planes for `tile.seen`, back to RGBA for the tile alone, at
 * `keep` times the photo: 4 is every pixel, 2 the average of each four, which
 * is a quarter of the memory for a photo that needs no more.
 */
export function fromPlanes(planes: Float32Array, tile: Tile, keep: 2 | 4): Uint8ClampedArray<ArrayBuffer> {
    const step = MODEL_SCALE / keep;
    const stride = tile.seen.w * MODEL_SCALE;
    const n = stride * tile.seen.h * MODEL_SCALE;
    const left = (tile.x - tile.seen.x) * MODEL_SCALE;
    const top = (tile.y - tile.seen.y) * MODEL_SCALE;
    const w = tile.w * keep;
    const h = tile.h * keep;
    const out = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const to = (y * w + x) * 4;
            for (let c = 0; c < 3; c++) {
                let sum = 0;
                for (let dy = 0; dy < step; dy++) {
                    for (let dx = 0; dx < step; dx++) {
                        sum += planes[c * n + (top + y * step + dy) * stride + left + x * step + dx];
                    }
                }
                out[to + c] = (sum / (step * step)) * 255;
            }
            out[to + 3] = 255;
        }
    }
    return out;
}

/** A cut-out or a logo: its edges would be drawn against black. */
export function isSeeThrough(rgba: Uint8ClampedArray): boolean {
    for (let i = 3; i < rgba.length; i += 4) if (rgba[i] < 250) return true;
    return false;
}
