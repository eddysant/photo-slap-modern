/**
 * Reading the face finder (YuNet), and turning each face it finds upright and
 * to the size the model that tells people apart was taught on.
 */

/** What the finder is given: the photo's longest side, the rest left black. */
export const FACE_FIND_SIZE = 640;
/** What the photo is fetched at. The faces are cut from this, so that a small one has some detail. */
export const FACE_PHOTO_SIZE = 1280;
/** A face, cut out. */
export const FACE_SIZE = 112;

/** Below this it is as often a pattern, or the back of a head. */
export const FACE_SURE = 0.75;
/** Narrower than this in the fetched photo, there is too little of it to tell whose it is. */
export const FACE_NARROWEST = 36;

const STRIDES = [8, 16, 32];
const NUMBERS = 16; // of each place looked at: a face or not twice, where it is, five points
const OVERLAP = 0.3;

export interface FoundFace {
    sure: number;
    /** Left, top, width, height, in the finder's pixels, as the points are. */
    box: [number, number, number, number];
    /** The eyes, the nose and the corners of the mouth: x, y, x, y… */
    points: number[];
}

/** Pixels as the finder was taught to see them: blue first, and not scaled. */
export function toFaceFindInput(rgba: Uint8ClampedArray): Float32Array {
    const n = rgba.length / 4;
    const out = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
        out[i] = rgba[i * 4 + 2];
        out[n + i] = rgba[i * 4 + 1];
        out[2 * n + i] = rgba[i * 4];
    }
    return out;
}

/** And as the other model was: red first. */
export function toFaceInput(rgba: Uint8ClampedArray): Float32Array {
    const n = rgba.length / 4;
    const out = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) out[c * n + i] = rgba[i * 4 + c];
    return out;
}

const overlapOf = (a: FoundFace['box'], b: FoundFace['box']) => {
    const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
    const h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
    if (w <= 0 || h <= 0) return 0;
    return (w * h) / (a[2] * a[3] + b[2] * b[3] - w * h);
};

export function readFaces(output: ArrayLike<number>, size = FACE_FIND_SIZE): FoundFace[] {
    const all: FoundFace[] = [];
    let at = 0;
    for (const stride of STRIDES) {
        const across = size / stride;
        for (let i = 0; i < across * across; i++, at += NUMBERS) {
            const unit = (n: number) => Math.min(1, Math.max(0, n));
            const sure = Math.sqrt(unit(output[at]) * unit(output[at + 1]));
            if (sure < FACE_SURE) continue;
            const col = i % across;
            const row = Math.floor(i / across);
            const w = Math.exp(output[at + 4]) * stride;
            const h = Math.exp(output[at + 5]) * stride;
            all.push({
                sure,
                box: [(col + output[at + 2]) * stride - w / 2, (row + output[at + 3]) * stride - h / 2, w, h],
                points: Array.from({ length: 10 }, (_, k) => (output[at + 6 + k] + (k % 2 ? row : col)) * stride),
            });
        }
    }
    all.sort((a, b) => b.sure - a.sure);
    const kept: FoundFace[] = [];
    for (const face of all) if (!kept.some(k => overlapOf(k.box, face.box) > OVERLAP)) kept.push(face);
    return kept;
}

/** Where the five points stand in every face the second model was shown. */
const STANDARD = [38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041];

/**
 * The turn, scale and shift that bring a face's points closest to where they
 * should be, as a canvas takes it. Never a stretch: that would change the face.
 */
export function uprightFace(points: readonly number[]): [number, number, number, number, number, number] {
    const middle = (of: readonly number[], c: number) => (of[c] + of[c + 2] + of[c + 4] + of[c + 6] + of[c + 8]) / 5;
    const [px, py, sx, sy] = [middle(points, 0), middle(points, 1), middle(STANDARD, 0), middle(STANDARD, 1)];
    let along = 0;
    let across = 0;
    let spread = 0;
    for (let i = 0; i < 10; i += 2) {
        const [x, y, u, v] = [points[i] - px, points[i + 1] - py, STANDARD[i] - sx, STANDARD[i + 1] - sy];
        along += x * u + y * v;
        across += x * v - y * u;
        spread += x * x + y * y;
    }
    const a = along / (spread || 1);
    const b = across / (spread || 1);
    return [a, b, -b, a, sx - a * px + b * py, sy - b * px - a * py];
}
