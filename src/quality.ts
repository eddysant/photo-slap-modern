/**
 * How sharp and how bright a photo is, from its grey pixels, for finding the
 * shots that went wrong. Numbers only: what counts as bad is decided on the
 * page (`badShots.ts`), so changing that does not mean looking again.
 */

/** The size a photo is looked at. Smaller hides a small shake, larger mistakes grain for detail. */
export const QUALITY_SIZE = 1024;
const TILE = 64;
/** A tile whose neighbouring pixels differ less than this on average has nothing in it to be sharp or not. */
const PLAIN = 1.5;
/** The sharpness of a photo is that of its sharpest parts: one face in focus is a good photo. */
const SHARPEST_SHARE = 0.1;
const REACH = 4;

/** `[blur, brightest, spread]`: 0 to 100 (null with nothing to tell by), and 0 to 255 for the other two. */
export type Quality = [blur: number | null, brightest: number, spread: number];

export const isQuality = (value: unknown): value is Quality =>
    Array.isArray(value) && value.length === 3 && (value[0] === null || Number.isFinite(value[0]))
    && Number.isFinite(value[1]) && Number.isFinite(value[2]);

export const toGrey = (rgba: ArrayLike<number>): Float32Array => {
    const out = new Float32Array(rgba.length / 4);
    for (let i = 0; i < out.length; i++) out[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
    return out;
};

/**
 * How blurred a photo is along one direction, 0 to 1, going by its sharpest
 * tiles; null when none has anything in it.
 *
 * What is left of the difference between neighbours after averaging `REACH`
 * either way (Crete et al., "The blur effect", 2007): blurring what is sharp
 * changes it a great deal, blurring what is blurred already hardly at all. The
 * averages overlap, so the difference between two of them is that of the two
 * pixels at their far ends.
 */
function blurAlong(grey: Float32Array, w: number, h: number, dx: number, dy: number): number | null {
    const tilesX = Math.ceil(w / TILE);
    const tiles = tilesX * Math.ceil(h / TILE);
    const before = new Float64Array(tiles);
    const lost = new Float64Array(tiles);
    const seen = new Uint32Array(tiles);
    const step = dy * w + dx;
    const ahead = REACH * step;
    const behind = (REACH + 1) * step;
    const margin = REACH + 1;
    for (let y = margin; y < h - margin; y += 2) { // every other row says the same in half the time
        for (let x = margin; x < w - margin; x++) {
            const at = y * w + x;
            const sharp = Math.abs(grey[at] - grey[at - step]);
            const soft = Math.abs(grey[at + ahead] - grey[at - behind]) / (2 * REACH + 1);
            const tile = Math.floor(y / TILE) * tilesX + Math.floor(x / TILE);
            before[tile] += sharp;
            seen[tile]++;
            if (sharp > soft) lost[tile] += sharp - soft;
        }
    }
    const blurs: number[] = [];
    for (let t = 0; t < tiles; t++) if (before[t] > PLAIN * seen[t]) blurs.push(1 - lost[t] / before[t]);
    blurs.sort((a, b) => a - b);
    return blurs.length > 0 ? blurs[Math.floor((blurs.length - 1) * SHARPEST_SHARE)] : null;
}

/** Across, down and both diagonals: a shake blurs along its own way only, so a photo is as sharp as its worst one. */
const WAYS = [[1, 0], [0, 1], [1, 1], [-1, 1]];

export function measureQuality(grey: Float32Array, w: number, h: number): Quality {
    const counts = new Uint32Array(256);
    let total = 0;
    let squares = 0;
    for (const v of grey) {
        counts[Math.min(255, Math.round(v))]++;
        total += v;
        squares += v * v;
    }
    const n = grey.length;
    let above = 0;
    let brightest = 255;
    while (brightest > 0 && (above += counts[brightest]) < n * 0.02) brightest--;
    const spread = Math.sqrt(Math.max(0, squares / n - (total / n) ** 2));

    const blurs = WAYS.map(([dx, dy]) => blurAlong(grey, w, h, dx, dy)).filter(b => b !== null);
    const blur = blurs.length > 0 ? Math.round(100 * Math.max(...blurs)) : null;
    return [blur, brightest, Math.round(spread)];
}
