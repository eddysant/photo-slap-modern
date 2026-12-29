import { describe, expect, it } from 'vitest';
import { isScreenshot, kindOf, stillTheSame, suggest, without } from '../src/badShots';
import { isQuality, measureQuality, toGrey, type Quality } from '../src/quality';

const W = 384, H = 256;
/** Overlapping blocks of random greys: hard edges in both directions, and flat parts. */
function scene(seed = 1): Float32Array {
    let state = seed;
    const random = () => (state = (state * 16807) % 2147483647) / 2147483647;
    const out = new Float32Array(W * H).fill(120);
    for (let n = 0; n < 160; n++) {
        const [x, y, w, h, v] = [random() * W, random() * H, 6 + random() * 50, 6 + random() * 50, random() * 255];
        for (let j = Math.floor(y); j < Math.min(H, y + h); j++) for (let i = Math.floor(x); i < Math.min(W, x + w); i++) out[j * W + i] = v;
    }
    return out;
}
/** Averaged along a line of `length` pixels, as a shake does. */
function shaken(photo: Float32Array, dx: number, dy: number, length: number): Float32Array {
    const out = new Float32Array(photo.length);
    const at = (x: number, y: number) => photo[Math.max(0, Math.min(H - 1, y)) * W + Math.max(0, Math.min(W - 1, x))];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        let sum = 0;
        for (let i = 0; i < length; i++) sum += at(x + dx * (i - (length >> 1)), y + dy * (i - (length >> 1)));
        out[y * W + x] = sum / length;
    }
    return out;
}
const soft = (photo: Float32Array) => [[1, 0], [0, 1], [1, 0], [0, 1]].reduce((p, [dx, dy]) => shaken(p, dx, dy, 5), photo);
const kind = (photo: Float32Array) => kindOf(measureQuality(photo, W, H));

describe('looking at a photo', () => {
    it('calls a sharp photo sharp, and one out of focus blurry', () => {
        for (const seed of [1, 2, 3]) {
            expect(kind(scene(seed))).toBeNull();
            expect(kind(soft(scene(seed)))).toBe('blurry');
        }
    });

    it('sees a shake whichever way it went, though the edges along it stay sharp', () => {
        for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [-1, 1]]) expect(kind(shaken(scene(), dx, dy, 13))).toBe('blurry');
    });

    it('goes by the sharpest part: a face in focus before a blurred background is a good photo', () => {
        const photo = soft(scene());
        const sharp = scene();
        for (let y = 64; y < 192; y++) for (let x = 128; x < 256; x++) photo[y * W + x] = sharp[y * W + x];
        expect(kind(photo)).toBeNull();
    });

    it('tells a black photo from one with nothing in it, and from a dark one with a light in it', () => {
        expect(kind(new Float32Array(W * H).fill(3))).toBe('dark');
        expect(kind(new Float32Array(W * H).fill(180))).toBe('blank');
        expect(kind(new Float32Array(W * H).fill(255))).toBe('blank');
        const night = scene().map(v => v / 40);
        for (let y = 0; y < 60; y++) for (let x = 0; x < 60; x++) night[y * W + x] = 230;
        expect(kind(night)).toBeNull();
    });

    it('has an answer for a photo too small to measure', () => {
        expect(measureQuality(new Float32Array(9).fill(50), 3, 3)[0]).toBeNull();
        expect(toGrey([255, 255, 255, 255, 0, 0, 0, 255])[0]).toBeCloseTo(255);
    });

    it('is checked before it is kept', () => {
        expect(isQuality([12, 200, 40])).toBe(true);
        expect(isQuality([null, 0, 0])).toBe(true);
        for (const bad of [null, [1, 2], ['1', 2, 3], [1, 2, NaN], [1, 2, 3, 4]]) expect(isQuality(bad)).toBe(false);
    });
});

describe('telling a screenshot', () => {
    it('by its name', () => {
        for (const name of ['Screenshot 2026-01-02 at 10.11.12.png', 'Screen Shot 2019-05-01 at 1.png', 'Screenshot_20240101-101112.jpg',
            'Bildschirmfoto 2024.png', 'Capture d’écran 2024.png', 'Capture d’écran 2024.png'.normalize('NFD'), 'スクリーンショット 2024.png']) {
            expect([name, isScreenshot(`/a/${name}`)]).toEqual([name, true]);
        }
        for (const path of ['/Screenshots/IMG_1.jpg', '/a/sunscreen shop.jpg', '/a/screen.jpg']) expect(isScreenshot(path)).toBe(false);
    });

    it('by being a PNG the size of a phone, either way up', () => {
        expect(isScreenshot('/IMG_1.PNG', { w: 1179, h: 2556 })).toBe(true);
        expect(isScreenshot('/IMG_1.png', { w: 2556, h: 1179 })).toBe(true);
        expect(isScreenshot('/IMG_1.png', { w: 1920, h: 1080 })).toBe(false);
        expect(isScreenshot('/IMG_1.jpg', { w: 1179, h: 2556 })).toBe(false);
        expect(isScreenshot('/IMG_1.png')).toBe(false);
    });
});

describe('suggesting', () => {
    const looked = new Map<string, Quality>([
        ['/soft', [50, 200, 60]], ['/softer', [80, 200, 60]], ['/good', [20, 200, 60]],
        ['/dim', [20, 30, 9]], ['/black', [null, 0, 0]], ['/wall', [null, 200, 5]], ['/shot', [90, 200, 60]], ['/kept', [70, 200, 60]],
    ]);
    it('puts each photo in one kind, likeliest first, and leaves out what was kept', () => {
        expect(suggest(['/shot', '/a shot'], looked, p => p === '/kept')).toEqual({
            blurry: ['/softer', '/soft'], dark: ['/black', '/dim'], blank: ['/wall'], screenshot: ['/a shot', '/shot'],
        });
    });

    it('forgets what has been answered, whatever its kind', () => {
        const rest = without(suggest(['/shot'], looked, () => false), new Set(['/softer', '/shot']));
        expect(rest.blurry).toEqual(['/kept', '/soft']);
        expect(rest.screenshot).toEqual([]);
    });

    it('trashes only what is still the file that was looked at', () => {
        const then = new Map([['/a', '1:1'], ['/b', '1:1'], ['/c', '1:1']]);
        expect(stillTheSame(['/a', '/b', '/c', '/d'], then, { '/a': '1:1', '/b': '2:1', '/d': '1:1' })).toEqual(['/a']);
    });
});
