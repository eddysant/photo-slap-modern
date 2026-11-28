import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { pickBest, splitGroup, bytesOf, groupMaxima, gridKeyAction } from '../src/dedupeBest';

const st = (size: number) => ({ size, mtimeMs: 0 });

describe('pickBest', () => {
    it('picks the most pixels over a larger file', () => {
        // A messaging-app re-save can be bigger on disk and still be the
        // smaller photo; pixels decide.
        expect(pickBest(
            ['small.jpg', 'big.jpg'],
            { 'small.jpg': st(9_000_000), 'big.jpg': st(3_000_000) },
            { 'small.jpg': { w: 1600, h: 1200 }, 'big.jpg': { w: 4032, h: 3024 } },
        )).toBe('big.jpg');
    });

    it('breaks a pixel tie on file size', () => {
        expect(pickBest(
            ['a.jpg', 'b.jpg'],
            { 'a.jpg': st(2_000_000), 'b.jpg': st(5_000_000) },
            { 'a.jpg': { w: 4000, h: 3000 }, 'b.jpg': { w: 4000, h: 3000 } },
        )).toBe('b.jpg');
    });

    it('keeps scan order on a full tie, so an exact group keeps the file the old review offered', () => {
        const files = ['first.jpg', 'second.jpg', 'third.jpg'];
        const stats = Object.fromEntries(files.map(f => [f, st(1000)]));
        const dims = Object.fromEntries(files.map(f => [f, { w: 10, h: 10 }]));
        expect(pickBest(files, stats, dims)).toBe('first.jpg');
    });

    it('falls through to size when nothing could be measured, as for videos', () => {
        expect(pickBest(
            ['a.mp4', 'b.mp4'],
            { 'a.mp4': st(10), 'b.mp4': st(20) },
            {},
        )).toBe('b.mp4');
    });

    it('treats a rotated photo as the same number of pixels', () => {
        expect(pickBest(
            ['landscape.jpg', 'portrait.jpg'],
            { 'landscape.jpg': st(100), 'portrait.jpg': st(200) },
            { 'landscape.jpg': { w: 4000, h: 3000 }, 'portrait.jpg': { w: 3000, h: 4000 } },
        )).toBe('portrait.jpg');
    });

    it('has nothing to pick from an empty group', () => {
        expect(pickBest([], {}, {})).toBeNull();
    });
});

describe('splitGroup', () => {
    it('splits by the selection and keeps the grid order', () => {
        expect(splitGroup(['a', 'b', 'c', 'd'], new Set(['c', 'a']))).toEqual({ kept: ['a', 'c'], trash: ['b', 'd'] });
    });

    it('trashes nothing when everything is kept', () => {
        expect(splitGroup(['a', 'b'], new Set(['a', 'b'])).trash).toEqual([]);
    });
});

describe('bytesOf', () => {
    it('adds up sizes and counts an unknown file as nothing', () => {
        expect(bytesOf(['a', 'b', 'gone'], { a: st(100), b: st(250) })).toBe(350);
    });
});

describe('groupMaxima', () => {
    it('names the most pixels and the largest size', () => {
        expect(groupMaxima(
            ['a', 'b'],
            { a: st(100), b: st(50) },
            { a: { w: 10, h: 10 }, b: { w: 20, h: 20 } },
        )).toEqual({ pixels: 400, size: 100 });
    });

    it('highlights nothing when every file ties, because then it says nothing', () => {
        expect(groupMaxima(
            ['a', 'b'],
            { a: st(100), b: st(100) },
            { a: { w: 10, h: 10 }, b: { w: 10, h: 10 } },
        )).toEqual({ pixels: null, size: null });
    });
});

describe('gridKeyAction', () => {
    it('maps the review keys', () => {
        expect(gridKeyAction('Enter')).toEqual({ kind: 'apply' });
        expect(gridKeyAction('k')).toEqual({ kind: 'keepAll' });
        expect(gridKeyAction('S')).toEqual({ kind: 'skip' });
        expect(gridKeyAction(' ')).toEqual({ kind: 'preview' });
    });

    it('numbers tiles from 1, with 0 as the tenth', () => {
        expect(gridKeyAction('1')).toEqual({ kind: 'toggle', index: 0 });
        expect(gridKeyAction('9')).toEqual({ kind: 'toggle', index: 8 });
        expect(gridKeyAction('0')).toEqual({ kind: 'toggle', index: 9 });
    });

    it('ignores everything else', () => {
        expect(gridKeyAction('ArrowRight')).toBeNull();
        expect(gridKeyAction('Backspace')).toBeNull();
        expect(gridKeyAction('x')).toBeNull();
    });
});

/**
 * Reads the source. The slideshow's own keydown handler is on the window,
 * where 1–3 quick-move the slide on screen and Backspace trashes it — so a
 * digit meant for a tile would also file away the photo behind the modal,
 * unless the modal takes the key first and stops it there.
 */
describe('the duplicate review owns the keyboard while it is open', () => {
    const source = fs.readFileSync(path.join(import.meta.dirname, '../src/components/DedupeModal.tsx'), 'utf8');

    it('listens in the capture phase and stops the key reaching the slideshow', () => {
        expect(source).toMatch(/addEventListener\('keydown', onKey, true\)/);
        expect(source).toMatch(/removeEventListener\('keydown', onKey, true\)/);
        const handler = source.slice(source.indexOf('const onKey'), source.indexOf("addEventListener('keydown', onKey"));
        // Before anything can return early, or an unhandled key slips through.
        const stop = handler.indexOf('e.stopPropagation()');
        expect(stop).toBeGreaterThan(-1);
        expect(stop).toBeLessThan(handler.indexOf("['INPUT', 'SELECT', 'TEXTAREA']"));
        expect(stop).toBeLessThan(handler.indexOf("if (e.key === 'Escape')"));
    });

    it('does not offer the pre-pick until the group is measured', () => {
        const body = source.slice(source.indexOf('const resolveGroup'));
        expect(body).toMatch(/if \(busy \|\| !measured\) return;/);
        expect(body).toMatch(/if \(kept\.length === 0\) return;/);
    });
});
