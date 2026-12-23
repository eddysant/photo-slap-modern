// @vitest-environment jsdom
import { StrictMode, useLayoutEffect, useRef } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SlidePhoto } from '../src/components/SlidePhoto';
import { useShownPhotos } from '../src/hooks/useShownPhotos';

afterEach(cleanup);

/** Slides as a transition keeps them: any number mounted, one of them current. */
function Stage({ mounted, reload = 0 }: { mounted: string[]; reload?: number }) {
    const { shown, onShown, onGone } = useShownPhotos();
    return (
        <>
            {mounted.map(p => <SlidePhoto key={`${p}${reload}`} path={p} alt={p} onShown={onShown} onGone={onGone} />)}
            <output>{[...shown].join(' ')}</output>
        </>
    );
}
const shown = (c: HTMLElement) => c.querySelector('output')!.textContent;

describe('which photos can be seen', () => {
    it('is not the slide mounting, but its photo arriving', () => {
        const { container, getByAltText, rerender } = render(<StrictMode><Stage mounted={['a']} /></StrictMode>);
        expect(shown(container)).toBe('');
        fireEvent.load(getByAltText('a'));
        expect(shown(container)).toBe('a');
        rerender(<StrictMode><Stage mounted={['a', 'b']} /></StrictMode>); // b coming in over a
        expect(shown(container)).toBe('a');
        fireEvent.load(getByAltText('b'));
        rerender(<StrictMode><Stage mounted={['b']} /></StrictMode>);
        expect(shown(container)).toBe('b');
    });

    /** A photo already in memory loads before React has run the slide's effects. */
    it('is not lost when the photo loads at once', () => {
        function Early() {
            const isLoaded = useRef(false);
            useLayoutEffect(() => {
                if (isLoaded.current) return;
                isLoaded.current = true;
                document.querySelector('img')!.dispatchEvent(new Event('load'));
            }, []);
            return <Stage mounted={['a']} />;
        }
        const { container } = render(<StrictMode><Early /></StrictMode>);
        expect(shown(container)).toBe('a');
    });

    /** Next, then previous: the same element, which will not load again. */
    it('still holds for a slide called back before it had gone', () => {
        const { container, getByAltText, rerender } = render(<Stage mounted={['a']} />);
        fireEvent.load(getByAltText('a'));
        rerender(<Stage mounted={['a']} />);
        expect(shown(container)).toBe('a');
    });

    it('starts over when the photo is asked for again', () => {
        const { container, getByAltText, rerender } = render(<Stage mounted={['a']} />);
        fireEvent.load(getByAltText('a'));
        rerender(<Stage mounted={['a']} reload={1} />); // its library came back
        expect(shown(container)).toBe('');
        fireEvent.load(getByAltText('a'));
        expect(shown(container)).toBe('a');
    });
});

describe('moving in on a subject', () => {
    const size = (el: HTMLElement, w: number, h: number) => {
        for (const [k, v] of Object.entries({ offsetWidth: w, offsetHeight: h, naturalWidth: w, naturalHeight: h })) Object.defineProperty(el, k, { value: v, configurable: true });
    };
    const none = () => { };
    const slide = (props: object) => (
        <div className="slide-frame"><SlidePhoto path="a" alt="a" onShown={none} onGone={none} zoomMs={3000} {...props} /></div>
    );
    const box = { x: 0.6, y: 0.4, w: 0.1, h: 0.1 };

    it('waits for the photo, takes the slide\'s time, and holds while paused', () => {
        const { container, getByAltText, rerender } = render(slide({ zoomTo: box }));
        const img = getByAltText('a');
        size(container.querySelector('.slide-frame')!, 1600, 1000);
        size(img, 1500, 1000);
        expect(img.className).not.toContain('subject-zoom');
        fireEvent.load(img);
        expect(img.className).toContain('subject-zoom');
        expect(img.style.getPropertyValue('--subject-move')).toMatch(/scale\(1\.800\)/);
        expect(img.style.animationDuration).toBe('3000ms');
        expect(img.style.animationPlayState).toBe('running');
        rerender(slide({ zoomTo: box, isZoomPaused: true }));
        expect(img.style.animationPlayState).toBe('paused');
        rerender(slide({ zoomTo: null }));
        expect(img.className).not.toContain('subject-zoom');
    });
});
