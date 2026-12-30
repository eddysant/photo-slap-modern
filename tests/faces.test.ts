import { describe, expect, it } from 'vitest';
import { FACE_FIND_SIZE, readFaces, toFaceFindInput, toFaceInput, uprightFace } from '../src/faces';

const STANDARD = [38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041];

describe('the pixels each model is given', () => {
    const rgba = new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]);
    it('are blue first for the one and red first for the other', () => {
        expect([...toFaceFindInput(rgba)]).toEqual([3, 6, 2, 5, 1, 4]);
        expect([...toFaceInput(rgba)]).toEqual([1, 4, 2, 5, 3, 6]);
    });
});

describe('reading the finder', () => {
    const output = () => new Float32Array(8400 * 16);
    const put = (out: Float32Array, col: number, row: number, sure: number) =>
        out.set([sure, sure, 0.5, 0.5, Math.log(10), Math.log(12), 0, 0, 1, 0, 0.5, 0.5, 0, 1, 1, 1], (row * (FACE_FIND_SIZE / 8) + col) * 16);

    it('finds where a face is', () => {
        const out = output();
        put(out, 20, 30, 0.9);
        const [face, ...more] = readFaces(out);
        expect(more).toEqual([]);
        expect(face.box.map(Math.round)).toEqual([124, 196, 80, 96]);
        expect(face.points.slice(0, 4)).toEqual([160, 240, 168, 240]);
    });

    it('says once what it found twice, and nothing of what it is not sure of', () => {
        const out = output();
        put(out, 20, 30, 0.85);
        put(out, 21, 30, 0.95);
        put(out, 60, 60, 0.6);
        const faces = readFaces(out);
        expect(faces).toHaveLength(1);
        expect(faces[0].sure).toBeCloseTo(0.95);
    });
});

describe('turning a face upright', () => {
    it('brings the points to where they belong, however it stood', () => {
        for (const [turn, scale] of [[0, 1], [0.6, 2.5], [-1.4, 0.4]]) {
            const cos = Math.cos(turn) * scale;
            const sin = Math.sin(turn) * scale;
            const points = STANDARD.map((_, i) => (i % 2 ? sin * STANDARD[i - 1] + cos * STANDARD[i] + 40 : cos * STANDARD[i] - sin * STANDARD[i + 1] + 300));
            const [a, b, c, d, e, f] = uprightFace(points);
            for (let i = 0; i < 10; i += 2) {
                expect(a * points[i] + c * points[i + 1] + e).toBeCloseTo(STANDARD[i], 2);
                expect(b * points[i] + d * points[i + 1] + f).toBeCloseTo(STANDARD[i + 1], 2);
            }
            // Never a stretch.
            expect([d, c]).toEqual([a, -b].map(n => expect.closeTo(n, 8)));
        }
    });
});
