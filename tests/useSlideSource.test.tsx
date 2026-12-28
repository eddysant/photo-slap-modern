// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useImagePreloader } from '../src/hooks/useImagePreloader';
import { useSlideSource } from '../src/hooks/useSlideSource';
import { setMediaVersion } from '../src/mediaVersions';
import { getDisplayUrl, getUpscaledUrl } from '../src/utils';

const box = { w: 3072, h: 2048 };
const plain = (p: string) => getDisplayUrl(p, box);
const copy = (p: string, dim = 2560) => getUpscaledUrl(p, dim);

let decodes: Array<{ url: string; done: (ok?: boolean) => Promise<void> }>;
beforeEach(() => {
    decodes = [];
    HTMLImageElement.prototype.decode = vi.fn(function (this: HTMLImageElement) {
        return new Promise<void>((res, rej) => {
            decodes.push({ url: this.getAttribute('src')!, done: (ok = true) => act(async () => { if (ok) res(); else rej(new Error('bad')); }) });
        });
    });
});
afterEach(cleanup);

type Props = { path: string; enlarged: string | null; isZoomed?: boolean };
const mount = (initialProps: Props) => renderHook(
    ({ path, enlarged, isZoomed = false }: Props) => useSlideSource(path, 'image', isZoomed, box, enlarged), { initialProps });

describe('a photo edited while it is up', () => {
    it('stays until the new one is decoded', async () => {
        const { result, rerender } = mount({ path: '/s1.jpg', enlarged: null });
        const before = plain('/s1.jpg');
        setMediaVersion('/s1.jpg', '2:2');
        rerender({ path: '/s1.jpg', enlarged: null });
        expect(result.current).toBe(before);
        await decodes[0].done();
        expect(result.current).toBe(plain('/s1.jpg'));
        expect(result.current).not.toBe(before);
    });

    it('stays for good when the new one cannot be shown', async () => {
        const { result, rerender } = mount({ path: '/s2.jpg', enlarged: null });
        const before = plain('/s2.jpg');
        setMediaVersion('/s2.jpg', '2:2');
        rerender({ path: '/s2.jpg', enlarged: null });
        await decodes[0].done(false);
        expect(result.current).toBe(before);
    });

    it('is not left at the full-size old one after a zoom', async () => {
        const { result, rerender } = mount({ path: '/s3.jpg', enlarged: null });
        rerender({ path: '/s3.jpg', enlarged: null, isZoomed: true });
        await decodes[0].done();
        expect(result.current).toBe(getDisplayUrl('/s3.jpg'));
        rerender({ path: '/s3.jpg', enlarged: null });
        setMediaVersion('/s3.jpg', '2:2');
        rerender({ path: '/s3.jpg', enlarged: null });
        await decodes[1].done();
        expect(result.current).toBe(plain('/s3.jpg'));
    });

    it('goes from the old enlarged copy to the new photo, then to its copy', async () => {
        const old = copy('/s4.jpg');
        const { result, rerender } = mount({ path: '/s4.jpg', enlarged: old });
        setMediaVersion('/s4.jpg', '2:2');
        rerender({ path: '/s4.jpg', enlarged: null });
        expect(result.current).toBe(old);
        await decodes.find(d => d.url === plain('/s4.jpg'))!.done();
        expect(result.current).toBe(plain('/s4.jpg'));
        rerender({ path: '/s4.jpg', enlarged: copy('/s4.jpg') });
        expect(result.current).toBe(plain('/s4.jpg'));
        await decodes.find(d => d.url === copy('/s4.jpg'))!.done();
        expect(result.current).toBe(copy('/s4.jpg'));
    });
});

describe('a small photo and its enlarged copy', () => {
    it('is shown as the copy from the start when there is one', () => {
        expect(mount({ path: '/a.jpg', enlarged: copy('/a.jpg') }).result.current).toBe(copy('/a.jpg'));
    });

    /** `src` on a visible image blanks it until the new pixels are there. */
    it('changes to a copy made while it is up only once that is decoded', async () => {
        const { result, rerender } = mount({ path: '/a.jpg', enlarged: null });
        rerender({ path: '/a.jpg', enlarged: copy('/a.jpg') });
        expect(result.current).toBe(plain('/a.jpg'));
        await decodes[0].done();
        expect(result.current).toBe(copy('/a.jpg'));
    });

    it('stays as it is when the copy cannot be shown', async () => {
        const { result, rerender } = mount({ path: '/a.jpg', enlarged: null });
        rerender({ path: '/a.jpg', enlarged: copy('/a.jpg') });
        await decodes[0].done(false);
        expect(result.current).toBe(plain('/a.jpg'));
    });

    it('keeps the copy it has while one for another size of window arrives', async () => {
        const { result, rerender } = mount({ path: '/a.jpg', enlarged: copy('/a.jpg') });
        rerender({ path: '/a.jpg', enlarged: copy('/a.jpg', 1280) });
        expect(result.current).toBe(copy('/a.jpg'));
        await decodes[1].done();
        expect(result.current).toBe(copy('/a.jpg', 1280));
    });

    it('goes back to the photo itself when the option goes off', async () => {
        const { result, rerender } = mount({ path: '/a.jpg', enlarged: copy('/a.jpg') });
        await decodes[0].done();
        rerender({ path: '/a.jpg', enlarged: null });
        expect(result.current).toBe(plain('/a.jpg'));
    });

    it('is not swapped for the original by zooming in', () => {
        const { result, rerender } = mount({ path: '/a.jpg', enlarged: copy('/a.jpg') });
        rerender({ path: '/a.jpg', enlarged: copy('/a.jpg'), isZoomed: true });
        expect(decodes.map(d => d.url)).toEqual([copy('/a.jpg')]);
        expect(result.current).toBe(copy('/a.jpg'));
    });

    it('never lends its copy to the next slide', async () => {
        const seen: Array<string | null> = [];
        const { rerender } = renderHook(({ path, enlarged }: Props) => {
            const src = useSlideSource(path, 'image', false, box, enlarged);
            seen.push(`${path} ${src}`);
        }, { initialProps: { path: '/a.jpg', enlarged: copy('/a.jpg') } as Props });
        await decodes[0].done();
        rerender({ path: '/b.jpg', enlarged: null });
        expect(seen.filter(s => s!.startsWith('/b.jpg')).every(s => s === `/b.jpg ${plain('/b.jpg')}`)).toBe(true);
    });
});

it('the copy is what is decoded ahead of its slide', () => {
    const files = ['/a.jpg', '/b.jpg', '/c.jpg'].map(path => ({ path, name: path, type: 'image' }) as MediaFile);
    const insteadOf = (p: string) => (p === '/b.jpg' ? copy(p) : null);
    renderHook(() => useImagePreloader(files, 0, box, insteadOf));
    expect(decodes.map(d => d.url)).toEqual([copy('/b.jpg'), plain('/c.jpg')]);
});
