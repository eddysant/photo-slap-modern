// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZoomPan } from '../src/components/ZoomPan';
import { useSlideBox, useSlideSource } from '../src/hooks/useSlideSource';
import { useSlideZoom } from '../src/hooks/useSlideZoom';
import { MAX_SLIDE_DIM, getDisplayUrl } from '../src/utils';

beforeEach(() => {
    HTMLImageElement.prototype.decode = vi.fn(() => Promise.resolve());
});
afterEach(() => { cleanup(); });

const wheelIn = (el: Element) => el.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true, cancelable: true }));

/**
 * The slideshow as App builds it: one ZoomPan per slide, inside a wrapper
 * keyed by the path, so moving on unmounts the old one and mounts a new one.
 */
function Show({ path, seen }: { path: string; seen: Array<{ path: string; isZoomed: boolean; src: string | null }> }) {
    const { isZoomed, onZoomChange } = useSlideZoom(path);
    const src = useSlideSource(path, 'image', isZoomed, useSlideBox());
    seen.push({ path, isZoomed, src });
    return (
        <div key={path}>
            <ZoomPan resetKey={path} onZoomChange={onZoomChange}>
                <img src={src ?? ''} alt="" />
            </ZoomPan>
        </div>
    );
}

describe('zoom belongs to the photo it was made on', () => {
    /**
     * Moving on threw the zoomed ZoomPan away without it ever saying so, and
     * the flag stayed true: every later slide fetched the full-size variant
     * and Ken Burns stayed paused for the rest of the session.
     */
    it('a zoom does not carry over to the next slide', async () => {
        const seen: Array<{ path: string; isZoomed: boolean; src: string | null }> = [];
        const { container, rerender } = render(<Show path="/lib/a.jpg" seen={seen} />);
        await act(async () => { wheelIn(container.querySelector('.zoom-pan')!); });
        expect(seen[seen.length - 1]).toMatchObject({ path: '/lib/a.jpg', isZoomed: true, src: getDisplayUrl('/lib/a.jpg', MAX_SLIDE_DIM) });

        seen.length = 0;
        await act(async () => { rerender(<Show path="/lib/b.jpg" seen={seen} />); });
        expect(seen.every(s => !s.isZoomed), JSON.stringify(seen)).toBe(true);
        expect(seen[seen.length - 1]!.src).not.toContain('w=4096');

        // and coming back to the photo that was zoomed finds it at 1x, as its
        // fresh ZoomPan is
        seen.length = 0;
        await act(async () => { rerender(<Show path="/lib/a.jpg" seen={seen} />); });
        expect(seen.every(s => !s.isZoomed), JSON.stringify(seen)).toBe(true);
    });

    it('the next slide never renders with the previous photo\'s full-size variant', async () => {
        const seen: Array<{ path: string; isZoomed: boolean; src: string | null }> = [];
        const { container, rerender } = render(<Show path="/lib/a.jpg" seen={seen} />);
        await act(async () => { wheelIn(container.querySelector('.zoom-pan')!); });
        seen.length = 0;
        await act(async () => { rerender(<Show path="/lib/b.jpg" seen={seen} />); });
        for (const s of seen) expect(s.src).toContain('b.jpg');
    });

    it('a report about a photo that has been replaced changes nothing', () => {
        const { result, rerender } = renderHook(({ path }) => useSlideZoom(path), { initialProps: { path: '/lib/b.jpg' } });
        act(() => result.current.onZoomChange(true, '/lib/b.jpg'));
        // the outgoing slide's ZoomPan, unmounting after the new one zoomed
        act(() => result.current.onZoomChange(false, '/lib/a.jpg'));
        expect(result.current.isZoomed).toBe(true);
        rerender({ path: '/lib/c.jpg' });
        expect(result.current.isZoomed).toBe(false);
    });
});

describe('ZoomPan reports', () => {
    it('says it stopped being zoomed when it is unmounted zoomed, naming its key', async () => {
        const onZoomChange = vi.fn();
        const { container, unmount } = render(<ZoomPan resetKey="a" onZoomChange={onZoomChange}><div /></ZoomPan>);
        await act(async () => { wheelIn(container.querySelector('.zoom-pan')!); });
        expect(onZoomChange).toHaveBeenLastCalledWith(true, 'a');
        unmount();
        expect(onZoomChange).toHaveBeenLastCalledWith(false, 'a');
    });

    it('a reset by a new key reports the old key unzoomed', async () => {
        const onZoomChange = vi.fn();
        const { container, rerender } = render(<ZoomPan resetKey="a" onZoomChange={onZoomChange}><div /></ZoomPan>);
        await act(async () => { wheelIn(container.querySelector('.zoom-pan')!); });
        rerender(<ZoomPan resetKey="b" onZoomChange={onZoomChange}><div /></ZoomPan>);
        expect(onZoomChange).toHaveBeenLastCalledWith(false, 'a');
    });

    it('a new callback does not reset a zoom', async () => {
        const { container, rerender } = render(<ZoomPan resetKey="a" onZoomChange={() => {}}><div /></ZoomPan>);
        await act(async () => { wheelIn(container.querySelector('.zoom-pan')!); });
        rerender(<ZoomPan resetKey="a" onZoomChange={() => {}}><div /></ZoomPan>);
        expect((container.querySelector('.zoom-pan-content') as HTMLElement).style.transform).not.toContain('scale(1)');
    });
});
