import { describe, expect, it } from 'vitest';
import { chooseSubject, DETECT_SIZE, moveTo, readDetections, toModelInput, type Detection } from '../src/subject';

const CELLS = 52 * 52 + 26 * 26 + 13 * 13;
const PERSON = 0, CAR = 2, DOG = 16, CHAIR = 56;
const at = (label: number, x: number, y: number, w: number, h: number, score = 0.9): Detection => ({ label, score, x, y, w, h });

describe('reading the model', () => {
    /** One box of `w` x `h` model pixels centred on (cx, cy), written into the 32-stride grid. */
    const grid = (boxes: { cx: number; cy: number; w: number; h: number; label: number; score: number }[]) => {
        const data = new Float32Array(CELLS * 85);
        for (const b of boxes) {
            const gx = Math.floor(b.cx / 32), gy = Math.floor(b.cy / 32);
            const row = (52 * 52 + 26 * 26 + gy * 13 + gx) * 85;
            data.set([b.cx / 32 - gx, b.cy / 32 - gy, Math.log(b.w / 32), Math.log(b.h / 32), b.score], row);
            data[row + 5 + b.label] = 1;
        }
        return data;
    };

    it('gives boxes in fractions of the photo, not of the square it was put in', () => {
        const [d] = readDetections(grid([{ cx: 208, cy: 104, w: 104, h: 104, label: DOG, score: 0.8 }]), 416, 208);
        expect(d.label).toBe(DOG);
        expect(d.x).toBeCloseTo(0.375); expect(d.w).toBeCloseTo(0.25);
        expect(d.y).toBeCloseTo(0.25); expect(d.h).toBeCloseTo(0.5);
    });

    it('keeps a box inside the photo, drops a weak one, and counts one thing once', () => {
        const found = readDetections(grid([
            { cx: 10, cy: 200, w: 200, h: 200, label: CAR, score: 0.7 },
            { cx: 40, cy: 200, w: 200, h: 200, label: CAR, score: 0.9 },
            { cx: 300, cy: 300, w: 50, h: 50, label: DOG, score: 0.3 },
        ]), 416, 416);
        expect(found).toHaveLength(1);
        expect(found[0].score).toBeCloseTo(0.9);
        expect(found[0].x).toBe(0);
        expect(found[0].x + found[0].w).toBeCloseTo(140 / 416);
    });

    it('hands the model blue, green, red, a plane at a time', () => {
        const n = DETECT_SIZE * DETECT_SIZE;
        const rgba = new Uint8ClampedArray(n * 4);
        rgba.set([10, 20, 30, 255], 4);
        const input = toModelInput(rgba);
        expect([input[1], input[n + 1], input[2 * n + 1]]).toEqual([30, 20, 10]);
    });
});

describe('what a photo is of', () => {
    it('is the people, before a larger car', () => {
        expect(chooseSubject([at(CAR, 0, 0.3, 0.8, 0.6, 0.95), at(PERSON, 0.7, 0.3, 0.2, 0.2, 0.5)], 1)).toMatchObject({ x: 0.7 });
    });

    it('is the dog, when nobody is there', () => {
        expect(chooseSubject([at(CAR, 0, 0, 0.8, 0.8), at(DOG, 0.5, 0.5, 0.25, 0.25)], 1)).toMatchObject({ x: 0.5, w: 0.25 });
    });

    it('is a group together, but not a passer-by', () => {
        const box = chooseSubject([at(PERSON, 0.2, 0.2, 0.2, 0.6), at(PERSON, 0.5, 0.3, 0.2, 0.5), at(PERSON, 0.95, 0.5, 0.04, 0.12)], 1)!;
        expect(box.x).toBeCloseTo(0.2);
        expect(box.x + box.w).toBeCloseTo(0.7);
        expect(box.h).toBeCloseTo(0.6);
    });

    it('is the upper part of someone standing', () => {
        const box = chooseSubject([at(PERSON, 0.4, 0.1, 0.1, 0.8)], 1.5)!;
        expect(box.y).toBe(0.1);
        expect(box.h).toBeCloseTo(0.21);   // 1.4 times as tall as wide, in pixels of a 3:2 photo
    });

    it('is nothing, for furniture, a speck, or an uncertain object', () => {
        expect(chooseSubject([], 1)).toBeNull();
        expect(chooseSubject([at(CHAIR, 0.2, 0.2, 0.5, 0.5, 0.99)], 1)).toBeNull();
        expect(chooseSubject([at(PERSON, 0.5, 0.5, 0.05, 0.05)], 1)).toBeNull();
        expect(chooseSubject([at(CAR, 0.2, 0.2, 0.5, 0.5, 0.5)], 1)).toBeNull();
    });
});

describe('moving in on it', () => {
    const frame = { w: 1600, h: 1000 };
    /** Where a point of the photo ends up in the frame, from its top left. */
    const land = (m: ReturnType<typeof moveTo>, photo: { w: number; h: number }, x: number, y: number) => ({
        x: frame.w / 2 + (x - 0.5) * photo.w * m.scale + m.x,
        y: frame.h / 2 + (y - 0.5) * photo.h * m.scale + m.y,
    });

    it('brings a small subject to the middle, without going too close', () => {
        const photo = { w: 1500, h: 1000 };
        const box = { x: 0.6, y: 0.4, w: 0.1, h: 0.1 };
        const m = moveTo(box, photo, frame);
        expect(m.scale).toBe(1.8);
        expect(land(m, photo, 0.65, 0.45).x).toBeCloseTo(800);
    });

    it('never drags the photo off an edge it still covers', () => {
        for (const photo of [{ w: 1500, h: 1000 }, { w: 1600, h: 900 }, { w: 667, h: 1000 }]) {
            for (const [x, y] of [[0, 0], [0.9, 0], [0, 0.9], [0.9, 0.9], [0.45, 0.45]]) {
                const m = moveTo({ x, y, w: 0.1, h: 0.1 }, photo, frame);
                const a = land(m, photo, 0, 0), b = land(m, photo, 1, 1);
                for (const [lo, hi, size] of [[a.x, b.x, frame.w], [a.y, b.y, frame.h]]) {
                    if (hi - lo >= size) { expect(lo).toBeLessThanOrEqual(0.001); expect(hi).toBeGreaterThanOrEqual(size - 0.001); }
                    else expect(lo).toBeCloseTo(size - hi); // narrower than the frame: stays in the middle
                }
            }
        }
    });

    it('keeps the top of a subject too tall to fit', () => {
        const photo = { w: 800, h: 1000 };
        const m = moveTo({ x: 0.2, y: 0.03, w: 0.6, h: 0.95 }, photo, frame);
        expect(m.scale).toBe(1.12);
        expect(land(m, photo, 0.5, 0.03).y).toBeGreaterThanOrEqual(0);
    });
});
