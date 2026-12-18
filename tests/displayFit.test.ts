import { describe, it, expect } from 'vitest';
import { fittedDim, parseBox } from '../electron/displayFit';

// The user's screen: 1470x956 points at 2x, fullscreen.
const SCREEN = { w: 3072, h: 2048 };
const known = (w: number, h: number) => ({ w, h, orientationKnown: true });

describe('fittedDim', () => {
    it('sizes a portrait photo on a landscape screen by the height it fills', () => {
        // 3024x4032 fitted into 3072x2048 is 1536x2048: the old request was 3072.
        expect(fittedDim(3072, SCREEN, known(3024, 4032))).toBe(2048);
    });

    it('sizes a portrait photo on a 1080p photo frame by its height', () => {
        // 1920x1080 at 1x is a 2048x1536 box: 1536 where it was 2048.
        expect(fittedDim(2048, { w: 2048, h: 1536 }, known(3024, 4032))).toBe(1536);
    });

    it('leaves a 4:3 landscape where it was: the buckets already fit it', () => {
        // 2048 * 4/3 = 2731, bucketed to 3072 — the same as the longest side.
        expect(fittedDim(3072, SCREEN, known(4032, 3024))).toBe(3072);
    });

    it('sizes a panorama by the width, and a tall one by the height', () => {
        expect(fittedDim(3072, SCREEN, known(8000, 2000))).toBe(3072);
        expect(fittedDim(3072, SCREEN, known(1000, 6000))).toBe(2048);
    });

    it('never asks for more than the renderer did', () => {
        expect(fittedDim(2048, { w: 2048, h: 2048 }, known(8000, 1000))).toBe(2048);
    });

    it('never enlarges a photo smaller than the box', () => {
        // Bucketed up from 1200 to the floor: at or above the photo, so main serves the original.
        expect(fittedDim(3072, SCREEN, known(1200, 900))).toBeGreaterThanOrEqual(1200);
    });

    it('takes the larger of both turns when the rotation is not known', () => {
        // A HEIC stored landscape may display portrait, or the other way round.
        const unknown = { w: 3024, h: 4032, orientationKnown: false };
        expect(fittedDim(3072, SCREEN, unknown)).toBe(fittedDim(3072, SCREEN, known(4032, 3024)));
    });

    it('falls back to the request when the box or the shape is missing', () => {
        expect(fittedDim(3072, null, known(3024, 4032))).toBe(3072);
        expect(fittedDim(3072, SCREEN, null)).toBe(3072);
        expect(fittedDim(3072, SCREEN, known(0, 0))).toBe(3072);
    });
});

describe('parseBox', () => {
    it('reads WxH and refuses anything else', () => {
        expect(parseBox('3072x2048')).toEqual({ w: 3072, h: 2048 });
        expect(parseBox(null)).toBeNull();
        expect(parseBox('3072')).toBeNull();
        expect(parseBox('0x100')).toBeNull();
        expect(parseBox('99999x100')).toBeNull();
        expect(parseBox('-1x100')).toBeNull();
    });
});
