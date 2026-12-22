// @vitest-environment jsdom
import { StrictMode } from 'react';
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
