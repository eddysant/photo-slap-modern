/**
 * Whether two pictures are the same picture: saved again, resized, recoloured,
 * cropped, tilted, turned or mirrored.
 *
 * A picture's fingerprint is itself, 32 pixels square and grey. Two are
 * compared by lining one up with the other (moved, scaled, tilted a little)
 * until they agree as well as they can, and asking how well that is. That is
 * far too slow to do for every pair in a library, so a 64-bit code cut from
 * the lowest frequencies picks out the pairs worth it. A crop's code is not
 * close to the whole picture's, so each picture has a code for each of the
 * ways it is likely to have been cropped, too.
 */

/** Pixels along each side of a fingerprint. */
export const SIDE = 32;
export const PIXELS = SIDE * SIDE;

// ---------- the fingerprint ----------

const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const LEVELS = 8;
/** Brightest less darkest, of 255, under which there is no picture to compare. */
const FLAT_RANGE = 12;

/**
 * The picture as text: its shape (width over height, in hundredths), then two
 * pixels to a character, in eight greys from its own darkest to its brightest.
 * Eight are enough, and a library's worth of these is read and written whole.
 */
export function fingerprintOf(rgba: ArrayLike<number>, ratio: number): string {
    const grey = new Float32Array(PIXELS);
    let low = 255, high = 0;
    for (let i = 0; i < PIXELS; i++) {
        const see = rgba[i * 4 + 3] / 255; // anything see-through is over black, as it is on screen
        const g = (rgba[i * 4] * 0.299 + rgba[i * 4 + 1] * 0.587 + rgba[i * 4 + 2] * 0.114) * see;
        grey[i] = g;
        if (g < low) low = g;
        if (g > high) high = g;
    }
    const flat = high - low < FLAT_RANGE;
    let text = `${Math.min(9999, Math.max(1, Math.round(ratio * 100)))}:`;
    for (let i = 0; i < PIXELS; i += 2) {
        const level = (g: number) => (flat ? 0 : Math.round(((g - low) / (high - low)) * (LEVELS - 1)));
        text += DIGITS[level(grey[i]) * LEVELS + level(grey[i + 1])];
    }
    return text;
}

export interface Print { ratio: number; grey: Float32Array }

export const isFingerprint = (text: unknown): text is string =>
    typeof text === 'string' && /^[1-9]\d{0,3}:[\w-]{512}$/.test(text);

/** A picture that is one flat colour, or none: nothing in it to compare. */
export const isBlankPrint = (text: string) => /^\d+:(.)\1*$/.test(text);

const VALUES = new Map([...DIGITS].map((d, i) => [d, i]));

export function readFingerprint(text: string): Print {
    const [shape, pixels] = text.split(':');
    const grey = new Float32Array(PIXELS);
    for (let i = 0; i < pixels.length; i++) {
        const pair = VALUES.get(pixels[i])!;
        grey[2 * i] = ((pair >> 3) * 255) / (LEVELS - 1);
        grey[2 * i + 1] = ((pair & 7) * 255) / (LEVELS - 1);
    }
    return { ratio: Number(shape) / 100, grey };
}

// ---------- the code ----------

/** Codes are cut from a picture this many pixels square. */
const CODE_SIDE = SIDE / 2;
/** Frequencies the code is made of: across plus down, at most this. */
const MAX_FREQUENCY = 10;
const FREQUENCIES: [number, number][] = [];
for (let sum = 1; sum <= MAX_FREQUENCY; sum++) {
    for (let u = 0; u <= sum; u++) if (FREQUENCIES.length < 64) FREQUENCIES.push([u, sum - u]);
}
/** Each frequency's wave across half a side; the other half mirrors it, negated for an odd one. */
const HALF = CODE_SIDE / 2;
const WAVES = Float64Array.from({ length: (MAX_FREQUENCY + 1) * HALF }, (_, i) =>
    Math.cos((Math.PI * (2 * (i % HALF) + 1) * Math.floor(i / HALF)) / (2 * CODE_SIDE)));

/** The eight ways up a picture can be: `& 4` swaps across and down, then `& 1` and `& 2` flip each. */
export const ORIENTATIONS = [0, 1, 2, 3, 4, 5, 6, 7];
export const isTurned = (o: number) => (o & 4) !== 0;

/** Turned and flipped as `o` says. */
export function orient(print: Print, o: number): Print {
    if (o === 0) return print;
    const grey = new Float32Array(PIXELS);
    for (let y = 0; y < SIDE; y++) {
        for (let x = 0; x < SIDE; x++) {
            const fx = o & 1 ? SIDE - 1 - x : x;
            const fy = o & 2 ? SIDE - 1 - y : y;
            grey[y * SIDE + x] = isTurned(o) ? print.grey[fx * SIDE + fy] : print.grey[fy * SIDE + fx];
        }
    }
    return { ratio: isTurned(o) ? 1 / print.ratio : print.ratio, grey };
}

const rows = new Float64Array((MAX_FREQUENCY + 1) * CODE_SIDE);
/** How strong each of `FREQUENCIES` is. */
const strengths = new Float64Array(64);
const ACROSS = Int32Array.from(FREQUENCIES, ([u]) => u);
const DOWN = Int32Array.from(FREQUENCIES, ([, v]) => v);
/** Where each frequency is with across and down swapped. */
const SWAPPED = Int32Array.from(FREQUENCIES, ([u, v]) => FREQUENCIES.findIndex(([a, b]) => a === v && b === u));

function transform(grey: Float32Array) {
    for (let y = 0; y < CODE_SIDE; y++) {
        const row = y * CODE_SIDE;
        for (let u = 0; u <= MAX_FREQUENCY; u++) {
            const mirrored = u & 1 ? -1 : 1;
            let sum = 0;
            for (let x = 0; x < HALF; x++) sum += (grey[row + x] + mirrored * grey[row + CODE_SIDE - 1 - x]) * WAVES[u * HALF + x];
            rows[u * CODE_SIDE + y] = sum;
        }
    }
    for (let bit = 0; bit < 64; bit++) {
        const column = ACROSS[bit] * CODE_SIDE, wave = DOWN[bit] * HALF;
        const mirrored = DOWN[bit] & 1 ? -1 : 1;
        let sum = 0;
        for (let y = 0; y < HALF; y++) sum += (rows[column + y] + mirrored * rows[column + CODE_SIDE - 1 - y]) * WAVES[wave + y];
        strengths[bit] = sum;
    }
}

/**
 * Which frequencies are positive, as two 32-bit words. Turning a picture
 * swaps its frequencies and flipping one changes the sign of the odd ones,
 * so one transform gives the code for all eight ways up.
 */
function writeCode(o: number, out: Int32Array, at: number) {
    let low = 0, high = 0;
    for (let bit = 0; bit < 64; bit++) {
        const value = strengths[isTurned(o) ? SWAPPED[bit] : bit];
        const flips = (o & 1 ? ACROSS[bit] : 0) + (o & 2 ? DOWN[bit] : 0);
        if (flips & 1 ? value < 0 : value > 0) {
            if (bit < 32) low |= 1 << bit; else high |= 1 << (bit - 32);
        }
    }
    out[at] = low;
    out[at + 1] = high;
}

export function bitsSet(x: number): number {
    x -= (x >>> 1) & 0x55555555;
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

// ---------- lining up ----------

/** A picture and its slopes, at one size. */
export interface Layer { side: number; value: Float32Array; dx: Float32Array; dy: Float32Array }
function blur(src: ArrayLike<number>, side: number): Float32Array {
    const mid = new Float32Array(side * side);
    const out = new Float32Array(side * side);
    const clamp = (i: number) => (i < 0 ? 0 : i >= side ? side - 1 : i);
    for (let y = 0; y < side; y++) {
        for (let x = 0; x < side; x++) {
            mid[y * side + x] = (src[y * side + clamp(x - 1)] + 2 * src[y * side + x] + src[y * side + clamp(x + 1)]) / 4;
        }
    }
    for (let y = 0; y < side; y++) {
        for (let x = 0; x < side; x++) {
            out[y * side + x] = (mid[clamp(y - 1) * side + x] + 2 * mid[y * side + x] + mid[clamp(y + 1) * side + x]) / 4;
        }
    }
    return out;
}

function layer(value: Float32Array, side: number): Layer {
    const dx = new Float32Array(side * side);
    const dy = new Float32Array(side * side);
    for (let y = 0; y < side; y++) {
        for (let x = 0; x < side; x++) {
            const l = Math.max(0, x - 1), r = Math.min(side - 1, x + 1);
            const u = Math.max(0, y - 1), d = Math.min(side - 1, y + 1);
            dx[y * side + x] = (value[y * side + r] - value[y * side + l]) / (r - l);
            dy[y * side + x] = (value[d * side + x] - value[u * side + x]) / (d - u);
        }
    }
    return { side, value, dx, dy };
}

/** Small first: a crop is several pixels off at full size, and one or two at half. */
export function layersOf(grey: ArrayLike<number>): Layer[] {
    const fine = blur(grey, SIDE);
    const half = SIDE / 2;
    const wide = blur(fine, SIDE);
    const coarse = new Float32Array(half * half);
    for (let y = 0; y < half; y++) {
        for (let x = 0; x < half; x++) {
            const i = 2 * y * SIDE + 2 * x;
            coarse[y * half + x] = (wide[i] + wide[i + 1] + wide[i + SIDE] + wide[i + SIDE + 1]) / 4;
        }
    }
    return [layer(blur(coarse, half), half), layer(fine, SIDE)];
}

/**
 * Where a point of A is in B: scaled and tilted by `p` and `q`, then moved.
 * Measured from the middle, with half a picture's height as 1, so a circle
 * stays a circle: a photo is cropped or tilted, not stretched, and allowing
 * a stretch lets quite different ones be made to agree.
 *
 * `x' = p x - q y + tx`, `y' = q x + p y + ty`
 */
export type Placement = [p: number, q: number, tx: number, ty: number];

/** A picture ready to be lined up with others. `ratio` is width over height. */
export interface Picture { ratio: number; layers: Layer[] }

export const pictureOf = (print: Print): Picture => ({ ratio: print.ratio, layers: layersOf(print.grey) });

export interface Fit {
    /** How alike they are where they overlap: 1 is the same but for brightness and contrast. */
    likeness: number;
    /** How much of the larger one that is. */
    overlap: number;
    placement: Placement;
}

/** Solves the 4x4 normal equations in place; false when they say nothing. */
function solve(m: Float64Array, v: Float64Array): boolean {
    for (let i = 0; i < 4; i++) {
        if (Math.abs(m[i * 4 + i]) < 1e-9) return false;
        for (let r = 0; r < 4; r++) {
            if (r === i) continue;
            const f = m[r * 4 + i] / m[i * 4 + i];
            if (f === 0) continue;
            for (let c = i; c < 4; c++) m[r * 4 + c] -= f * m[i * 4 + c];
            v[r] -= f * v[i];
        }
    }
    for (let i = 0; i < 4; i++) v[i] /= m[i * 4 + i];
    return true;
}

const sampled = new Float32Array(PIXELS), slopeX = new Float32Array(PIXELS), slopeY = new Float32Array(PIXELS);
const inside = new Uint8Array(PIXELS);
const normal = new Float64Array(16), right = new Float64Array(4), row = new Float64Array(4);

/** Reads B where `at` puts A's pixels, and compares: the likeness, and the numbers a step needs. */
function compare(a: Layer, ra: number, b: Layer, rb: number, at: Placement, withSlopes: boolean) {
    const { side } = a;
    const [p, q, tx, ty] = at;
    const half = side / 2;
    const last = side - 1.001;
    let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
    for (let y = 0, i = 0; y < side; y++) {
        const py = (y + 0.5) / half - 1;
        for (let x = 0; x < side; x++, i++) {
            const px = ((x + 0.5) / half - 1) * ra;
            const bx = ((p * px - q * py + tx) / rb + 1) * half - 0.5;
            const by = (q * px + p * py + ty + 1) * half - 0.5;
            if (!(bx > -0.5 && by > -0.5 && bx < side - 0.5 && by < side - 0.5)) { inside[i] = 0; continue; }
            inside[i] = 1;
            const cx = bx < 0 ? 0 : bx > last ? last : bx;
            const cy = by < 0 ? 0 : by > last ? last : by;
            const ix = cx | 0, iy = cy | 0, fx = cx - ix, fy = cy - iy, j = iy * side + ix;
            const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
            const v = b.value[j] * w00 + b.value[j + 1] * w10 + b.value[j + side] * w01 + b.value[j + side + 1] * w11;
            if (withSlopes) {
                sampled[i] = v;
                slopeX[i] = b.dx[j] * w00 + b.dx[j + 1] * w10 + b.dx[j + side] * w01 + b.dx[j + side + 1] * w11;
                slopeY[i] = b.dy[j] * w00 + b.dy[j + 1] * w10 + b.dy[j + side] * w01 + b.dy[j + side + 1] * w11;
            }
            const u = a.value[i];
            n++; sa += u; sb += v; saa += u * u; sbb += v * v; sab += u * v;
        }
    }
    const va = saa - (sa * sa) / n, vb = sbb - (sb * sb) / n, cov = sab - (sa * sb) / n;
    return { n, ma: sa / n, mb: sb / n, va, vb, likeness: va > 1 && vb > 1 ? cov / Math.sqrt(va * vb) : 0 };
}

/** Steps `at` towards the best fit at one size, keeping the best seen. */
function settle(a: Layer, ra: number, b: Layer, rb: number, from: Placement, steps: number) {
    const { side } = a;
    const half = side / 2;
    let at = from;
    let best = { at, likeness: -1, n: 0 };
    for (let step = 0; ; step++) {
        const c = compare(a, ra, b, rb, at, step < steps);
        if (c.n < side * side * MIN_OVERLAP) break;
        const gained = c.likeness - best.likeness;
        if (gained > 0) best = { at, likeness: c.likeness, n: c.n };
        if (step >= steps || c.likeness <= 0 || (step > 2 && gained < 1e-4)) break;
        // A in B's brightness and contrast, so only position is left to explain the difference.
        const gain = Math.sqrt(c.vb / c.va);
        normal.fill(0); right.fill(0);
        for (let y = 0, i = 0; y < side; y++) {
            const py = (y + 0.5) / half - 1;
            for (let x = 0; x < side; x++, i++) {
                if (!inside[i]) continue;
                const px = ((x + 0.5) / half - 1) * ra;
                const gx = (slopeX[i] * half) / rb, gy = slopeY[i] * half;
                const off = (a.value[i] - c.ma) * gain - (sampled[i] - c.mb);
                row[0] = gx * px + gy * py; row[1] = gy * px - gx * py; row[2] = gx; row[3] = gy;
                for (let r = 0; r < 4; r++) {
                    right[r] += row[r] * off;
                    for (let k = r; k < 4; k++) normal[r * 4 + k] += row[r] * row[k];
                }
            }
        }
        for (let r = 0; r < 4; r++) {
            for (let k = 0; k < r; k++) normal[r * 4 + k] = normal[k * 4 + r];
            normal[r * 5] *= 1.001;
        }
        if (!solve(normal, right)) break;
        at = [at[0] + right[0], at[1] + right[1], at[2] + right[2], at[3] + right[3]];
        const scale = Math.hypot(at[0], at[1]);
        if (at[0] < 0 || scale < MIN_SCALE || scale > 1 / MIN_SCALE || Math.abs(at[1]) > MAX_TILT * scale) break;
    }
    return best;
}

/** Less in common than this and it is another picture. */
export const MIN_OVERLAP = 0.45;
const MIN_SCALE = 0.6;
/** Sine of the most a crooked photo is straightened by: about eleven degrees. */
const MAX_TILT = 0.2;

/** `atLeast`: at the small size, or it is not looked at any closer. */
export function fit(a: Picture, b: Picture, atLeast = 0.7, from: Placement = [1, 0, 0, 0]): Fit {
    const [small, full] = a.layers, [bSmall, bFull] = b.layers;
    let best = settle(small, a.ratio, bSmall, b.ratio, from, 12);
    if (best.likeness < atLeast) return { likeness: Math.max(0, best.likeness), overlap: 0, placement: best.at };
    best = settle(full, a.ratio, bFull, b.ratio, best.at, 10);
    const ofA = best.n / PIXELS;
    const scale = Math.hypot(best.at[0], best.at[1]);
    return {
        likeness: Math.max(0, best.likeness),
        overlap: Math.min(ofA, (ofA * scale * scale * a.ratio) / b.ratio),
        placement: best.at,
    };
}

// ---------- what a picture may have been cropped to ----------

/** Part of a picture: where it is, and its own shape. */
interface Look {
    at: Placement;
    ratio: number;
    o: number;
    /** All of it, as it is. */
    whole?: boolean;
}

const CROPS = [0.9, 0.8, 0.7];
const SHAPES = [1, 5 / 4, 4 / 5, 4 / 3, 3 / 4, 3 / 2, 2 / 3, 16 / 9, 9 / 16];
/** Codes are only compared for pictures of nearly the same shape: the log of one over the other. */
const SAME_SHAPE = 0.15;
const TILT = (5 * Math.PI) / 180;

function looksOf(ratio: number, whole: boolean): Look[] {
    const looks: Look[] = [];
    if (whole) return [{ at: [1, 0, 0, 0], ratio, o: 0, whole }];
    for (const o of ORIENTATIONS) looks.push({ at: [1, 0, 0, 0], ratio: isTurned(o) ? 1 / ratio : ratio, o, whole: o === 0 });
    for (const size of CROPS) {
        for (const y of [-1, 0, 1]) {
            for (const x of [-1, 0, 1]) looks.push({ at: [size, 0, x * (1 - size) * ratio, y * (1 - size)], ratio, o: 0 });
        }
    }
    for (const tilt of [-TILT, TILT]) looks.push({ at: [0.8 * Math.cos(tilt), 0.8 * Math.sin(tilt), 0, 0], ratio, o: 0 });
    for (const shape of SHAPES) {
        if (Math.abs(Math.log(shape / ratio)) < 0.1) continue;
        const size = Math.min(1, ratio / shape);
        if (Math.min(shape / ratio, ratio / shape) < MIN_OVERLAP) continue;
        for (const step of [-1, 0, 1]) {
            looks.push({ at: [size, 0, size === 1 ? step * (ratio - shape) : 0, size === 1 ? 0 : step * (1 - size)], ratio: shape, o: 0 });
        }
    }
    return looks;
}

/** Only the code of the picture itself is wanted. */
const WHOLE: Look = { at: [1, 0, 0, 0], ratio: 1, o: 0 };

const seen = new Float32Array(CODE_SIDE * CODE_SIDE);

/** What `look` shows of a picture (blurred, `SIDE` square), left in `seen`. */
function lookAt(value: Float32Array, ratio: number, look: Look) {
    const side = SIDE;
    const [p, q, tx, ty] = look.at;
    const half = side / 2, last = side - 1.001;
    for (let y = 0; y < CODE_SIDE; y++) {
        const py = (y + 0.5) / (CODE_SIDE / 2) - 1;
        for (let x = 0; x < CODE_SIDE; x++) {
            const px = ((x + 0.5) / (CODE_SIDE / 2) - 1) * look.ratio;
            const bx = Math.min(last, Math.max(0, ((p * px - q * py + tx) / ratio + 1) * half - 0.5));
            const by = Math.min(last, Math.max(0, (q * px + p * py + ty + 1) * half - 0.5));
            const ix = bx | 0, iy = by | 0, fx = bx - ix, fy = by - iy, j = iy * side + ix;
            seen[y * CODE_SIDE + x] = (value[j] * (1 - fx) + value[j + 1] * fx) * (1 - fy)
                + (value[j + side] * (1 - fx) + value[j + side + 1] * fx) * fy;
        }
    }
}

// ---------- finding the pairs ----------

export interface Closeness {
    /** Bits of 64 the codes may differ by for a pair to be lined up at all. */
    code: number;
    /** How alike they must be once they are. */
    likeness: number;
    /** How much of the larger one they must share. */
    overlap: number;
    /** Only as a whole and the same way up: no crops, nothing turned or mirrored. */
    whole: boolean;
}

/** How alike two pictures turned out to be, in the terms a `Closeness` asks for. */
export type Alikeness = Closeness;

/** Comparisons under which it is quicker to make them all than to build the tables: about a thousand photos. */
const FEW = 50_000_000;

/**
 * Bits of a code, in three parts; two codes `d` apart agree to within `d / 3`
 * in one of them. Looking further than 3 bits from each part costs more than
 * it finds: only pairs right at the limit are missed, and not most of those.
 */
const PARTS: [shift: number, bits: number][] = [[0, 22], [22, 21], [43, 21]];

function partOf(low: number, high: number, part: number): number {
    if (part === 0) return low & 0x3fffff;
    if (part === 1) return ((low >>> 22) | ((high & 0x7ff) << 10)) & 0x1fffff;
    return high >>> 11;
}

/** Every number of `bits` bits with at most `most` of them set. */
function nearby(bits: number, most: number): Int32Array {
    const out = [0];
    for (let from = 0, n = 0; n < most; n++) {
        const end = out.length;
        for (; from < end; from++) {
            const lowest = out[from] === 0 ? bits : 31 - Math.clz32(out[from] & -out[from]);
            for (let b = 0; b < lowest; b++) out.push(out[from] | (1 << b));
        }
    }
    return Int32Array.from(out);
}

/** Which of the pictures' crops to look among, so that several workers can share a library. */
export interface Share { of: number; mine: number }

export interface Finding {
    share?: Share;
    /** A pair this says yes to is not looked at. */
    alreadyTogether?: (a: number, b: number) => boolean;
    /** Gets 0 to 1. */
    onProgress?: (done: number) => void;
}

/**
 * The pairs that are the same picture, as places in `prints`: every picture
 * as a whole, against every look of every other. A `null` is left out. `alike`
 * is called for each as it is found, and may be more than once for the same
 * pair, with how alike they are seen that way.
 */
export function findPairs(
    prints: readonly (string | null)[],
    closeness: Closeness,
    alike: (a: number, b: number, how: Alikeness) => void,
    { share = { of: 1, mine: 0 }, alreadyTogether = () => false, onProgress = () => {} }: Finding = {},
) {
    const { code: most, whole } = closeness;
    const pictureAt = remembering(2000, (i: number) => pictureOf(readFingerprint(prints[i]!)));

    // The code of every picture, and of every look of the ones that are this share's.
    const wholes = new Int32Array(prints.length * 2);
    const shapes = new Float32Array(prints.length).fill(NaN);
    const owners: number[] = [];
    const looks: Look[] = [];
    const codes: number[] = [];
    const code = new Int32Array(2);
    prints.forEach((text, i) => {
        if (i % 500 === 0) onProgress((i / prints.length) * 0.5);
        if (text === null || isBlankPrint(text)) return;
        const print = readFingerprint(text);
        const smooth = blur(print.grey, SIDE);
        shapes[i] = Math.log(print.ratio);
        const list = i % share.of === share.mine ? looksOf(print.ratio, whole) : [WHOLE];
        list.forEach((look, k) => {
            // The eight ways up come first, from the one transform.
            if (k === 0) lookAt(smooth, print.ratio, { ...look, ratio: print.ratio });
            else if (look.o === 0) lookAt(smooth, print.ratio, look);
            if (k === 0 || look.o === 0) transform(seen);
            writeCode(look.o, code, 0);
            if (k === 0) wholes.set(code, i * 2);
            if (list[0] === WHOLE) return;
            owners.push(i);
            looks.push(look);
            codes.push(code[0], code[1]);
        });
    });

    // For each part of the code, the looks by the value they have for it.
    // Each keeps its own copy of the codes in that order: reading them is
    // where the time goes, and this way one read finds the next ones too.
    const total = owners.length;
    const reach = Math.min(3, Math.floor(most / 3));
    const tables = total * prints.length <= FEW ? [] : PARTS.map(([, bits], part) => {
        const heads = new Int32Array((1 << bits) + 1);
        for (let n = 0; n < total; n++) heads[partOf(codes[n * 2], codes[n * 2 + 1], part) + 1]++;
        for (let v = 0; v < 1 << bits; v++) heads[v + 1] += heads[v];
        // One bit for each value there is anything under. Most have nothing,
        // and this is small enough to stay in the processor's own memory.
        const some = new Int32Array(1 << (bits - 5));
        for (let v = 0; v < 1 << bits; v++) if (heads[v + 1] > heads[v]) some[v >>> 5] |= 1 << (v & 31);
        const filled = heads.slice();
        const entries = new Int32Array(total * 3);
        for (let n = 0; n < total; n++) {
            entries.set([codes[n * 2], codes[n * 2 + 1], n], 3 * filled[partOf(codes[n * 2], codes[n * 2 + 1], part)]++);
        }
        return { heads, some, entries, near: nearby(bits, reach) };
    });

    const closest = new Map<number, { d: number; n: number }>();
    for (let i = 0; i < prints.length; i++) {
        if (i % 500 === 0) onProgress(0.5 + (i / prints.length) * 0.5);
        if (Number.isNaN(shapes[i])) continue;
        const low = wholes[i * 2], high = wholes[i * 2 + 1];
        closest.clear();
        const consider = (n: number, d: number) => {
            const other = owners[n];
            if (other === i || Math.abs(Math.log(looks[n].ratio) - shapes[i]) > SAME_SHAPE) return;
            const before = closest.get(other);
            if (!before || d < before.d || (d === before.d && n < before.n)) closest.set(other, { d, n });
        };
        if (tables.length === 0) {
            for (let n = 0; n < total; n++) {
                const d = bitsSet(low ^ codes[n * 2]) + bitsSet(high ^ codes[n * 2 + 1]);
                if (d <= most) consider(n, d);
            }
        }
        tables.forEach(({ heads, some, entries, near }, part) => {
            const mine = partOf(low, high, part);
            for (let m = 0; m < near.length; m++) {
                const value = mine ^ near[m];
                if ((some[value >>> 5] >>> (value & 31) & 1) === 0) continue;
                for (let e = heads[value] * 3, end = heads[value + 1] * 3; e < end; e += 3) {
                    const d = bitsSet(low ^ entries[e]) + bitsSet(high ^ entries[e + 1]);
                    if (d <= most) consider(entries[e + 2], d);
                }
            }
        });
        if (closest.size === 0) continue;
        for (const [other, { d, n }] of [...closest].sort((a, b) => a[1].d - b[1].d || a[0] - b[0])) {
            if (alreadyTogether(i, other)) continue;
            const { o, at, whole: all = false } = looks[n];
            // `o` is how the other was turned to look like this one, so it is the one turned.
            const theirs = o === 0 ? pictureAt(other) : pictureOf(orient(readFingerprint(prints[other]!), o));
            const { likeness, overlap } = fit(pictureAt(i), theirs, Math.min(0.7, closeness.likeness), at);
            if (likeness < closeness.likeness || overlap < closeness.overlap) continue;
            alike(i, other, { code: d, likeness, overlap, whole: all });
            // Part of the other was closer still, but they came out lined up
            // much the same: that must not hide that they are alike as they are.
            if (all || o !== 0 || Math.abs(shapes[i] - shapes[other]) > SAME_SHAPE) continue;
            const code = bitsSet(low ^ wholes[other * 2]) + bitsSet(high ^ wholes[other * 2 + 1]);
            if (code <= most) alike(i, other, { code, likeness, overlap, whole: true });
        }
    }
    onProgress(1);
}

function remembering<T>(most: number, make: (i: number) => T): (i: number) => T {
    const made = new Map<number, T>();
    return i => {
        let it = made.get(i);
        if (it === undefined) {
            if (made.size >= most) made.delete(made.keys().next().value!);
            made.set(i, it = make(i));
        }
        return it;
    };
}
