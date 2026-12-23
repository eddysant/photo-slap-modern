import { describe, expect, it } from 'vitest';
import { fromPlanes, isSeeThrough, MODEL_SCALE, planTiles, toPlanes, type Tile } from '../src/upscale';

/** A photo in which every pixel is different from its neighbours. */
function photo(width: number, height: number) {
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) rgba.set([(i * 7) % 256, (i * 13) % 256, i % 256, 255], i * 4);
    return rgba;
}
function crop(rgba: Uint8ClampedArray, width: number, { x, y, w, h }: Tile['seen']) {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row++) out.set(rgba.subarray(((y + row) * width + x) * 4, ((y + row) * width + x + w) * 4), row * w * 4);
    return out;
}
/** Stands in for the model: every pixel becomes a 4x4 block of itself. */
function enlarge(planes: Float32Array, w: number, h: number) {
    const W = w * MODEL_SCALE;
    const out = new Float32Array(3 * W * h * MODEL_SCALE);
    for (let c = 0; c < 3; c++) for (let y = 0; y < h * MODEL_SCALE; y++) for (let x = 0; x < W; x++) {
        out[c * W * h * MODEL_SCALE + y * W + x] = planes[c * w * h + (y >> 2) * w + (x >> 2)];
    }
    return out;
}

describe('cutting a photo into tiles', () => {
    it.each([[1, 1], [128, 128], [129, 40], [640, 480], [853, 1280]])('%ix%i: every pixel is answered for once', (w, h) => {
        const seen = new Uint8Array(w * h);
        for (const t of planTiles(w, h)) {
            for (let y = t.y; y < t.y + t.h; y++) for (let x = t.x; x < t.x + t.w; x++) seen[y * w + x]++;
            expect(t.seen.x).toBeGreaterThanOrEqual(0);
            expect(t.seen.x + t.seen.w).toBeLessThanOrEqual(w);
            expect(t.seen.y + t.seen.h).toBeLessThanOrEqual(h);
        }
        expect(seen.every(n => n === 1)).toBe(true);
    });

    /** Without it the model has nothing past the edge to go on, and the tiles show. */
    it('shows the model what is around a tile, except past the edge of the photo', () => {
        const [first, second] = planTiles(300, 100);
        expect(first.seen).toEqual({ x: 0, y: 0, w: 144, h: 100 });
        expect(second.seen).toEqual({ x: 112, y: 0, w: 160, h: 100 });
    });

    it.each([2, 4] as const)('puts the answers back where they came from, at %ix', keep => {
        const w = 300, h = 140, rgba = photo(w, h);
        const out = new Uint8ClampedArray(w * h * keep * keep * 4);
        for (const tile of planTiles(w, h)) {
            const pixels = fromPlanes(enlarge(toPlanes(crop(rgba, w, tile.seen)), tile.seen.w, tile.seen.h), tile, keep);
            for (let y = 0; y < tile.h * keep; y++) {
                out.set(pixels.subarray(y * tile.w * keep * 4, (y + 1) * tile.w * keep * 4), ((tile.y * keep + y) * w * keep + tile.x * keep) * 4);
            }
        }
        const wrong = Array.from({ length: w * keep * h * keep }, (_, i) => i).filter(i => {
            const x = Math.floor((i % (w * keep)) / keep), y = Math.floor(Math.floor(i / (w * keep)) / keep);
            return [0, 1, 2, 3].some(c => out[i * 4 + c] !== rgba[(y * w + x) * 4 + c]);
        });
        expect(wrong).toEqual([]);
    });

    it('averages what it does not keep', () => {
        const tile: Tile = { x: 0, y: 0, w: 1, h: 1, seen: { x: 0, y: 0, w: 1, h: 1 } };
        const planes = new Float32Array(48);
        planes[0] = 1; // one of the four pixels behind the top left one
        expect(fromPlanes(planes, tile, 2)[0]).toBe(64);
        expect(fromPlanes(planes, tile, 4)[0]).toBe(255);
    });
});

it('leaves a picture with see-through parts alone', () => {
    const rgba = photo(4, 4);
    expect(isSeeThrough(rgba)).toBe(false);
    rgba[7] = 0;
    expect(isSeeThrough(rgba)).toBe(true);
});
