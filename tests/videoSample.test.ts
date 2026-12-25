import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { samplePoints, isFlatFrame } from '../src/videoSample';

/** A 16x16 RGBA frame from a brightness per pixel. */
const frame = (luma: (i: number) => number, alpha = 255) => {
    const data = new Uint8ClampedArray(16 * 16 * 4);
    for (let i = 0; i < 256; i++) {
        const v = luma(i);
        data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v;
        data[i * 4 + 3] = alpha;
    }
    return { width: 16, height: 16, data } as unknown as ImageData;
};

describe('choosing the frame a video is compared by', () => {
    it('looks about a second in first, then further through', () => {
        expect(samplePoints(60)).toEqual([1, 15, 30, 45]);
        expect(samplePoints(1)).toEqual([0.5, 0.25, 0.75]);
        expect(samplePoints(NaN)).toEqual([0]);
        expect(samplePoints(Infinity)).toEqual([0]);
    });

    it('calls a black frame flat, compression noise and all, and a picture not', () => {
        expect(isFlatFrame(frame(() => 0).data)).toBe(true);
        expect(isFlatFrame(frame(i => (i * 7) % 9).data)).toBe(true);       // within 9 levels: noise on black
        expect(isFlatFrame(frame(() => 200).data)).toBe(true);              // a white card is no better
        expect(isFlatFrame(frame(i => (i % 16) * 16).data)).toBe(false);    // a gradient
        expect(isFlatFrame(frame(i => (i === 100 ? 255 : 0)).data)).toBe(false); // one bright pixel is a picture
    });

    it('calls a frame with nothing drawn flat', () => {
        expect(isFlatFrame(frame(() => 0, 0).data)).toBe(true);
    });

    it('is what the scan uses', () => {
        const modal = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'DedupeModal.tsx'), 'utf8');
        const sampler = modal.slice(modal.indexOf('const hashVideoFrame'), modal.indexOf('const startScan'));
        expect(sampler).toMatch(/videoWidth === 0\) return finish\(null\)/);
        expect(sampler).toMatch(/samplePoints\(video\.duration\)/);
        expect(sampler).toMatch(/if \(!isFlatFrame\(frame\.data\)\) return finish\(fingerprintOf\(frame\.data, /);
    });
});
