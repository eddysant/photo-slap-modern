/**
 * Finding what a photo is of, and how to move in on it.
 *
 * The detector is YOLOX (Megvii, Apache 2.0), Nano here and its larger sibling
 * Tiny for searching (`things.ts`), both trained on the 80 everyday things of COCO: people, ten kinds of animal,
 * vehicles, food, objects. This file is everything around it that is
 * arithmetic, so it can be tested without running it.
 */

/** The square the model looks at. A photo is scaled into its top-left corner. */
export const DETECT_SIZE = 416;
const CLASSES = 80;
const FIELDS = 5 + CLASSES;
const STRIDES = [8, 16, 32];

/** A box in fractions of the photo, 0 to 1 from its top left. */
export interface SubjectBox { x: number; y: number; w: number; h: number }
export interface Detection extends SubjectBox { label: number; score: number }

/**
 * What is known about a photo: where its subject is, that it has none, or
 * `late` — the answer came with the photo already on screen and was "none",
 * so nothing about how it is shown may change now.
 */
export type Subject = SubjectBox | 'none' | 'late';

export const PERSON = 0;
const isAnimal = (label: number) => label >= 14 && label <= 23;
/** Chair, couch, plant, bed, table, toilet: in the picture, seldom what it is of. */
const isFurniture = (label: number) => label >= 56 && label <= 61;

const KEEP_SCORE = 0.4;
/** A thing that is neither a person nor an animal has to be surer to count. */
const THING_SCORE = 0.6;
const MIN_AREA = 0.005;
const OVERLAP = 0.45;

const area = (b: SubjectBox) => b.w * b.h;

function overlap(a: SubjectBox, b: SubjectBox): number {
    const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    const h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    return (w * h) / (area(a) + area(b) - w * h);
}

/** Planar BGR, 0-255, over a grey square: what the model was trained on. */
export function toModelInput(rgba: ArrayLike<number>): Float32Array {
    const n = DETECT_SIZE * DETECT_SIZE;
    const out = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) {
        out[i] = rgba[i * 4 + 2];
        out[n + i] = rgba[i * 4 + 1];
        out[2 * n + i] = rgba[i * 4];
    }
    return out;
}

/** The model's raw grid, as boxes in fractions of a photo that took up `width` x `height` of the square. */
export function readDetections(data: ArrayLike<number>, width: number, height: number, atLeast = KEEP_SCORE): Detection[] {
    const found: Detection[] = [];
    let at = 0;
    for (const stride of STRIDES) {
        const cells = DETECT_SIZE / stride;
        for (let gy = 0; gy < cells; gy++) {
            for (let gx = 0; gx < cells; gx++, at += FIELDS) {
                if (data[at + 4] < atLeast) continue; // the score can only be lower
                let label = 0;
                for (let c = 1; c < CLASSES; c++) if (data[at + 5 + c] > data[at + 5 + label]) label = c;
                const score = data[at + 4] * data[at + 5 + label];
                if (score < atLeast) continue;
                const w = Math.exp(data[at + 2]) * stride;
                const h = Math.exp(data[at + 3]) * stride;
                const left = Math.max(0, ((data[at] + gx) * stride - w / 2) / width);
                const top = Math.max(0, ((data[at + 1] + gy) * stride - h / 2) / height);
                const right = Math.min(1, ((data[at] + gx) * stride + w / 2) / width);
                const bottom = Math.min(1, ((data[at + 1] + gy) * stride + h / 2) / height);
                if (right > left && bottom > top) found.push({ label, score, x: left, y: top, w: right - left, h: bottom - top });
            }
        }
    }
    found.sort((a, b) => b.score - a.score);
    const kept: Detection[] = [];
    for (const d of found) if (kept.every(k => overlap(k, d) < OVERLAP)) kept.push(d);
    return kept;
}

function around(boxes: SubjectBox[]): SubjectBox {
    const x = Math.min(...boxes.map(b => b.x));
    const y = Math.min(...boxes.map(b => b.y));
    return { x, y, w: Math.max(...boxes.map(b => b.x + b.w)) - x, h: Math.max(...boxes.map(b => b.y + b.h)) - y };
}

/**
 * People first, then animals, then whatever else is surest and largest. A
 * group is one subject; passers-by, much smaller than the largest person,
 * are not in it. `aspect` is the photo's width over its height.
 */
export function chooseSubject(detections: Detection[], aspect: number): SubjectBox | null {
    const seen = detections.filter(d => area(d) >= MIN_AREA && !isFurniture(d.label));
    for (const kind of [(d: Detection) => d.label === PERSON, (d: Detection) => isAnimal(d.label)]) {
        const them = seen.filter(kind);
        if (them.length === 0) continue;
        const largest = Math.max(...them.map(area));
        const group = them.filter(d => area(d) >= largest / 4);
        const box = around(group);
        if (group.length === 1 && group[0].label === PERSON) {
            // Someone standing: head and shoulders to the hip, not the feet.
            box.h = Math.min(box.h, 1.4 * box.w * aspect);
        }
        return box;
    }
    const things = seen.filter(d => d.score >= THING_SCORE);
    if (things.length === 0) return null;
    return around([things.reduce((a, b) => (b.score * Math.sqrt(area(b)) > a.score * Math.sqrt(area(a)) ? b : a))]);
}

export interface Move { scale: number; x: number; y: number }

const MIN_ZOOM = 1.12;
/** Past this the display-sized variant of the photo starts to look soft. */
const MAX_ZOOM = 1.8;
/** How much of the frame the subject should come to fill. */
const FILL = 0.8;

/**
 * Where a photo drawn `photo` large in the middle of `frame` ends up when the
 * show has moved in on `box`: a scale about its centre, then a shift in the
 * same units. The photo's edge never comes further into the frame than it
 * has to, and the top of the subject is never cut off for its middle's sake —
 * the top is where the face is.
 */
export function moveTo(box: SubjectBox, photo: { w: number; h: number }, frame: { w: number; h: number }): Move {
    const fits = Math.min((FILL * frame.w) / (box.w * photo.w), (FILL * frame.h) / (box.h * photo.h));
    const scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, fits));
    const w = photo.w * scale;
    const h = photo.h * scale;
    const within = (shift: number, spare: number) => (spare <= 0 ? 0 : Math.min(spare, Math.max(-spare, shift)));

    const x = -(box.x + box.w / 2 - 0.5) * w;
    const headroom = ((1 - FILL) / 2) * frame.h;
    const topAt = -(box.y - 0.5) * h - frame.h / 2 + headroom;
    const y = Math.max(-(box.y + box.h / 2 - 0.5) * h, topAt);
    return { scale, x: within(x, (w - frame.w) / 2), y: within(y, (h - frame.h) / 2) };
}
