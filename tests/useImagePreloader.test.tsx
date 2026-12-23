// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useImagePreloader } from '../src/hooks/useImagePreloader';
import { getDisplayUrl } from '../src/utils';

let decoded: string[];

beforeEach(() => {
    decoded = [];
    HTMLImageElement.prototype.decode = vi.fn(function (this: HTMLImageElement) {
        decoded.push(this.getAttribute('src') ?? '');
        return Promise.resolve();
    });
});
afterEach(() => { cleanup(); });

const files: MediaFile[] = Array.from({ length: 40 }, (_, i) => ({ path: `/lib/p${i}.jpg`, name: `p${i}.jpg`, type: 'image' }) as MediaFile);
const url = (i: number) => getDisplayUrl(files[i].path, 2560);

describe('the image preloader', () => {
    /**
     * A slide enters the window six ahead, where only the fetch is worth
     * doing, and has to be decoded once it comes within two. Decoding only
     * on entry meant that in ordinary forward play no slide after the first
     * two was ever decoded ahead of its transition.
     */
    it('decodes every slide before it is shown, in a show moving forward', () => {
        const { rerender } = renderHook(({ index }) => useImagePreloader(files, index, 2560), { initialProps: { index: 0 } });
        for (let index = 1; index < 20; index++) {
            expect(decoded, `slide ${index}`).toContain(url(index));
            rerender({ index });
        }
    });

    it('decodes each slide once, not once per step', () => {
        const { rerender } = renderHook(({ index }) => useImagePreloader(files, index, 2560), { initialProps: { index: 0 } });
        for (let index = 1; index < 20; index++) rerender({ index });
        expect(new Set(decoded).size).toBe(decoded.length);
    });

    /** What the slide timer asks before it changes the slide. */
    it('says whether the next slide could be painted now', async () => {
        const finish: Record<string, (ok: boolean) => void> = {};
        HTMLImageElement.prototype.decode = vi.fn(function (this: HTMLImageElement) {
            return new Promise<void>((res, rej) => { finish[this.getAttribute('src')!] = ok => (ok ? res() : rej(new Error('bad'))); });
        });
        const { result, rerender } = renderHook(({ index }) => useImagePreloader(files, index, 2560), { initialProps: { index: 0 } });
        const wait = result.current();
        expect(wait).toBeInstanceOf(Promise);
        finish[url(1)](true);
        await wait;
        expect(result.current()).toBeNull();

        rerender({ index: 1 });                 // p2, asked for a slide ago and still decoding
        const second = result.current();
        expect(second).toBeInstanceOf(Promise);
        finish[url(2)](false);                  // cannot be decoded: the slide itself will say so
        await second;
        expect(result.current()).toBeNull();
    });

    it('has nothing to wait for when the next slide is a video', () => {
        HTMLImageElement.prototype.decode = vi.fn(() => new Promise<void>(() => { }));
        const list = [files[0], { path: '/lib/v.mp4', name: 'v.mp4', type: 'video' } as MediaFile, files[2]];
        const { result } = renderHook(() => useImagePreloader(list, 0, 2560));
        expect(result.current()).toBeNull();
    });

    it('decodes no more than two ahead', () => {
        renderHook(() => useImagePreloader(files, 0, 2560));
        expect(decoded).toEqual([url(1), url(2)]);
    });
});
