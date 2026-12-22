// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useSlidePosition } from '../src/hooks/useSlidePosition';

/**
 * The hook, not `resolvePosition`.
 *
 * The decision is pure and tested on its own; what is only testable here is
 * that a request survives from the caller that makes it to the derive that
 * consumes it, that consuming it clears it, and that an index left past the
 * end of a shrunken list heals itself. All three are effects or refs, and
 * all three are where "it jumped back to slide 1" came from.
 */

const file = (name: string): MediaFile => ({ name, path: `/lib/${name}`, type: 'image' });
const four = ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'].map(file);

afterEach(cleanup);

const mount = (files: MediaFile[] = four) =>
    renderHook(({ f }: { f: MediaFile[] }) => useSlidePosition(f), { initialProps: { f: files } });

describe('useSlidePosition', () => {
    it('starts at the beginning', () => {
        expect(mount().result.current.index).toBe(0);
    });

    it('goes where it is told', () => {
        const { result } = mount();
        act(() => { result.current.goTo(2); });
        expect(result.current.index).toBe(2);
    });

    it('resolves a pinned path to its new position', () => {
        const { result } = mount();
        act(() => { result.current.pinPath('/lib/c.jpg'); });
        let resolved = -1;
        act(() => { resolved = result.current.resolveFor([file('x.jpg'), file('c.jpg')]); });
        expect(resolved).toBe(1);
    });

    it('consumes the request, so the next derive starts fresh', () => {
        const { result } = mount();
        act(() => { result.current.pinPath('/lib/c.jpg'); });
        act(() => { result.current.resolveFor(four); });
        let again = -1;
        act(() => { again = result.current.resolveFor(four); });
        expect(again).toBe(0);
    });

    /** A new folder or a re-sort genuinely does mean "start at the top". */
    it('resolves to the first slide when nothing was requested', () => {
        const { result } = mount();
        act(() => { result.current.goTo(3); });
        let resolved = -1;
        act(() => { resolved = result.current.resolveFor(four); });
        expect(resolved).toBe(0);
    });

    it('holds the slide now showing across a rebuild', () => {
        const { result } = mount();
        act(() => { result.current.goTo(2); });
        act(() => { result.current.hold(); });
        let resolved = -1;
        act(() => { resolved = result.current.resolveFor([file('c.jpg'), file('d.jpg')]); });
        expect(resolved).toBe(0);   // c.jpg, wherever it ended up
    });

    it('follows the next survivor when the slide is deleted', () => {
        const { result } = mount();
        act(() => { result.current.goTo(1); });
        act(() => { result.current.pinSurvivorOf(['/lib/b.jpg']); });
        let resolved = -1;
        act(() => { resolved = result.current.resolveFor(four.filter(f => f.name !== 'b.jpg')); });
        expect(resolved).toBe(1);   // c.jpg, where b.jpg was
    });

    /**
     * Slide 1 is the one answer that is always wrong here: a pin that cannot
     * be honoured means something unexpected happened to the list, and
     * throwing the viewer to the top is how every bug in this area showed up.
     */
    it('clamps to where the viewer was when the pinned file is gone too', () => {
        const { result } = mount();
        act(() => { result.current.goTo(2); });
        act(() => { result.current.pinPath('/lib/vanished.jpg'); });
        let resolved = -1;
        act(() => { resolved = result.current.resolveFor(four); });
        expect(resolved).toBe(2);
    });

    it('clamps that fallback into a list that also shrank', () => {
        const { result } = mount();
        act(() => { result.current.goTo(3); });
        act(() => { result.current.pinPath('/lib/vanished.jpg'); });
        let resolved = -1;
        act(() => { resolved = result.current.resolveFor(four.slice(0, 2)); });
        expect(resolved).toBe(1);
    });

    it('honours an index pin, for Resume', () => {
        const { result } = mount();
        act(() => { result.current.pinIndex(2); });
        let resolved = -1;
        act(() => { resolved = result.current.resolveFor(four); });
        expect(resolved).toBe(2);
    });

    it('resolves to the first slide for an empty list', () => {
        const { result } = mount();
        act(() => { result.current.pinPath('/lib/c.jpg'); });
        let resolved = -1;
        act(() => { resolved = result.current.resolveFor([]); });
        expect(resolved).toBe(0);
    });

    /**
     * `files[index]` coming back undefined killed the advance timer and threw
     * while rendering. Lists set outside the derive still have to be safe.
     */
    it('heals an index left past the end of a shrunken list', () => {
        const { result, rerender } = mount();
        act(() => { result.current.goTo(3); });
        rerender({ f: four.slice(0, 2) });
        expect(result.current.index).toBe(1);
    });

    it('applies a pin to a list set outside the derive', () => {
        const { result, rerender } = mount();
        act(() => { result.current.pinPath('/lib/d.jpg'); });
        rerender({ f: four.slice(1) });
        expect(result.current.index).toBe(2);
    });

    /**
     * Two removals in quick succession — the duplicate review trashing a
     * group one file after another. The second removal pins its survivor
     * after the first derive has set its list but before React has run that
     * render's effects. The safety net then saw "a new list and a pending
     * pin", used the second removal's pin up on the first removal's list, and
     * the second derive found nothing pinned and went to slide 1. A list the
     * derive resolved needs no safety net; the pin is the next derive's.
     */
    it('leaves a pin made between a derive and its effects for the next derive', () => {
        const all = ['a', 'b', 'c', 'd', 'e', 'f'].map(n => file(`${n}.jpg`));
        const { result, rerender } = mount(all);
        act(() => { result.current.goTo(3); }); // on d.jpg

        // First removal, of a.jpg: the derive resolves its list...
        const afterFirst = all.filter(f => f.name !== 'a.jpg');
        let first = -1;
        act(() => {
            result.current.pinPath('/lib/d.jpg');
            first = result.current.resolveFor(afterFirst);
            result.current.goTo(first);
            // ...and the second removal, of b.jpg, lands before the effects.
            result.current.pinSurvivorOf(['/lib/b.jpg']);
        });
        rerender({ f: afterFirst });
        expect(first).toBe(2);

        // The second derive must still find its pin.
        const afterSecond = afterFirst.filter(f => f.name !== 'b.jpg');
        let second = -1;
        act(() => { second = result.current.resolveFor(afterSecond); });
        expect(afterSecond[second]?.name).toBe('d.jpg');
    });

    /**
     * And the removal in between sees the list the derive just made, not the
     * one before it: the mirror is updated by an effect, which had not run.
     */
    it('pins against the list the derive just resolved, before its effects run', () => {
        const all = ['a', 'b', 'c', 'd'].map(n => file(`${n}.jpg`));
        const { result, rerender } = mount(all);
        const reordered = [all[3], all[2], all[1], all[0]]; // a re-sort: d c b a
        act(() => {
            result.current.pinIndex(1);                        // land on c.jpg
            result.current.goTo(result.current.resolveFor(reordered));
            result.current.pinSurvivorOf(['/lib/c.jpg']);      // delete it at once
            rerender({ f: reordered });                        // the render the derive asked for
        });
        let next = -1;
        act(() => { next = result.current.resolveFor(reordered.filter(f => f.name !== 'c.jpg')); });
        // c's survivor in the list on screen (d c b a) is b, not d.
        expect(reordered.filter(f => f.name !== 'c.jpg')[next]?.name).toBe('b.jpg');
    });

    /**
     * `hold` means "stay where the viewer is", and the list it waits for can
     * take a while: a re-scan, dates being read. A show that moved on in the
     * meantime was pulled back to the slide it had left.
     */
    it('does not go back to a slide the show has since left', () => {
        const { result } = mount();
        act(() => { result.current.goTo(1); });
        act(() => { result.current.hold(); });             // on b.jpg
        act(() => { result.current.goTo(2); });            // the timer: c.jpg
        const longer = [file('0.jpg'), ...four];
        let resolved = -1;
        act(() => { resolved = result.current.resolveFor(longer, 'stay'); });
        expect(longer[resolved].name).toBe('c.jpg');
    });

    it('nor to the survivor of a removal it has moved past', () => {
        const { result } = mount();
        act(() => { result.current.pinSurvivorOf(['/lib/a.jpg']); });   // on a: survivor b
        act(() => { result.current.goTo(3); });
        const shorter = four.slice(1);
        let resolved = -1;
        act(() => { resolved = result.current.resolveFor(shorter, 'stay'); });
        expect(shorter[resolved].name).toBe('d.jpg');
    });

    /** An undo asks for a photo by name, wherever the show has got to. */
    it('still goes to a file pinned outright', () => {
        const { result } = mount();
        act(() => { result.current.pinPath('/lib/b.jpg'); });
        act(() => { result.current.goTo(3); });
        let resolved = -1;
        act(() => { resolved = result.current.resolveFor(four, 'stay'); });
        expect(resolved).toBe(1);
    });

    /**
     * The derive calls these back to back in one batch; the mirror the hook
     * keeps must already be current by then or the clamp above reads a stale
     * position.
     */
    it('sees the position it was just moved to', () => {
        const { result } = mount();
        act(() => { result.current.goTo(2); });
        act(() => { result.current.pinPath('/lib/vanished.jpg'); });
        let resolved = -1;
        act(() => { resolved = result.current.resolveFor(four); });
        expect(resolved).toBe(2);
    });
});

describe('identity', () => {
    it('is unchanged by a render against the same list', () => {
        const { result, rerender } = mount();
        const before = result.current;
        rerender({ f: four });
        expect(result.current).toBe(before);
    });

    it('keeps its callbacks when the index moves', () => {
        const { result } = mount();
        const before = result.current.resolveFor;
        act(() => { result.current.goTo(2); });
        expect(result.current.index).toBe(2);
        expect(result.current.resolveFor).toBe(before);
    });
});
