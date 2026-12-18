import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSlideTrace, sanitizeTrace, type SlideChange } from '../src/slideTrace';

function harness() {
    let t = 1000;
    const written: Array<{ reason: string; entries: unknown[] }> = [];
    const timers: Array<() => void> = [];
    const trace = createSlideTrace({
        write: p => written.push(p),
        now: () => t,
        schedule: fn => { timers.push(fn); },
    });
    return {
        trace, written,
        advance: (ms: number) => { t += ms; },
        settle: () => { while (timers.length) timers.shift()!(); },
    };
}

const move = (from: number, to: number, extra: Partial<SlideChange> = {}): SlideChange => ({
    from, to, total: 100, media: 'image', playing: true, transition: 'crt', samePhoto: false, ...extra,
});

describe('the slide trace', () => {
    it('writes nothing for an ordinary show', () => {
        const h = harness();
        for (let i = 0; i < 20; i++) {
            h.advance(3000);
            h.trace.request('timer', 'next');
            h.trace.change(move(i, i + 1));
        }
        h.settle();
        expect(h.written).toEqual([]);
    });

    it('writes what moved the show when two things ask for the next slide together', () => {
        const h = harness();
        h.advance(3000);
        h.trace.request('video-ended', 'next');
        h.trace.change(move(4, 5, { media: 'video' }));
        h.advance(400);
        h.trace.request('timer', 'next');
        h.trace.change(move(5, 6));
        h.settle();
        expect(h.written).toHaveLength(1);
        expect(h.written[0].reason).toBe('double-request');
        expect(h.written[0].entries).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'request', cause: 'video-ended' }),
            expect.objectContaining({ kind: 'request', cause: 'timer' }),
            expect.objectContaining({ kind: 'change', from: 5, to: 6 }),
        ]));
    });

    it('a photo replaced moments after it arrived is written even with one request', () => {
        const h = harness();
        h.advance(3000);
        h.trace.request('timer', 'next');
        h.trace.change(move(1, 2));
        h.advance(300);
        h.trace.change(move(2, 3)); // nothing asked for this one
        h.settle();
        expect(h.written.map(w => w.reason)).toEqual(['quick-change']);
    });

    it('a jump of two in one move is written', () => {
        const h = harness();
        h.advance(3000);
        h.trace.request('timer', 'next');
        h.trace.change(move(10, 12));
        h.settle();
        expect(h.written.map(w => w.reason)).toEqual(['odd-step']);
    });

    it('wrapping round the end is one step, not an odd one', () => {
        const h = harness();
        h.advance(3000);
        h.trace.request('timer', 'next');
        h.trace.change(move(99, 0));
        h.settle();
        expect(h.written).toEqual([]);
    });

    it('someone pressing the arrow quickly is not a bug', () => {
        const h = harness();
        for (let i = 0; i < 5; i++) {
            h.advance(200);
            h.trace.request('key', 'next');
            h.trace.change(move(i, i + 1));
        }
        h.settle();
        expect(h.written).toEqual([]);
    });

    it('a photo arriving in front of the one on screen is recorded but is not a move', () => {
        const h = harness();
        h.advance(3000);
        h.trace.request('timer', 'next');
        h.trace.change(move(1, 2));
        h.advance(200);
        h.trace.change(move(2, 3, { samePhoto: true, total: 101 }));
        h.settle();
        expect(h.written).toEqual([]);
        expect(h.trace.entries().slice(-1)[0]).toMatchObject({ samePhoto: true });
    });

    it('writes at most once in a while, however often it is provoked', () => {
        const h = harness();
        for (let i = 0; i < 10; i++) {
            h.advance(500);
            h.trace.request('timer', 'next');
            h.trace.request('menu', 'next');
            h.settle();
        }
        expect(h.written).toHaveLength(1);
    });

    it('keeps a bounded history', () => {
        const h = harness();
        for (let i = 0; i < 500; i++) { h.advance(3000); h.trace.request('timer', 'next'); h.trace.change(move(i % 100, (i + 1) % 100)); }
        expect(h.trace.entries().length).toBeLessThanOrEqual(40);
    });
});

describe('what main lets into the log', () => {
    it('keeps known keys with known kinds of value', () => {
        const clean = sanitizeTrace({ reason: 'double-request', entries: [
            { at: 5, kind: 'request', cause: 'timer', dir: 'next' },
            { at: 9, kind: 'change', from: 1, to: 2, total: 9, media: 'image', playing: true, transition: 'crt', samePhoto: false },
        ] });
        expect(clean).toEqual({ reason: 'double-request', entries: [
            { at: 5, kind: 'request', cause: 'timer', dir: 'next' },
            { at: 9, kind: 'change', from: 1, to: 2, total: 9, media: 'image', playing: true, transition: 'crt', samePhoto: false },
        ] });
    });

    it('drops anything that could carry a name', () => {
        const clean = sanitizeTrace({ reason: 'quick-change', entries: [
            { at: 5, kind: 'change', name: 'Holiday.jpg', path: '/Users/x/Holiday.jpg', transition: '/Volumes/Drive/Holiday', cause: 'Holiday', from: 'Holiday' },
        ] });
        expect(JSON.stringify(clean)).not.toMatch(/Holiday|Users|Volumes/);
        expect(clean!.entries[0]).toEqual({ at: 5, kind: 'change' });
    });

    it('refuses an unknown reason or a payload that is not one', () => {
        expect(sanitizeTrace({ reason: 'whatever', entries: [] })).toBeNull();
        expect(sanitizeTrace('nope')).toBeNull();
        expect(sanitizeTrace(null)).toBeNull();
    });

    it('caps how much one write can carry', () => {
        const entries = Array.from({ length: 1000 }, (_, i) => ({ at: i, kind: 'request', cause: 'timer', dir: 'next' }));
        expect(sanitizeTrace({ reason: 'double-request', entries })!.entries.length).toBeLessThanOrEqual(60);
    });
});

describe('drift guards', () => {
    const app = fs.readFileSync(path.join(__dirname, '../src/App.tsx'), 'utf8');
    const main = fs.readFileSync(path.join(__dirname, '../electron/main.ts'), 'utf8');

    /**
     * The trace is only worth reading if everything that moves the show says
     * why. A new call to nextSlide that skips the wrapper would be the one
     * cause the log could never name.
     */
    it('every move of the show in App goes through a traced wrapper', () => {
        const calls = (name: string) => (app.match(new RegExp(`\\b${name}\\(`, 'g')) ?? []).length;
        expect(calls('nextSlide')).toBe(1);  // inside nextFrom
        expect(calls('prevSlide')).toBe(1);  // inside prevFrom
        expect(calls('jumpTo')).toBe(1);     // inside jumpFrom
        expect(app).toMatch(/onAdvance: advanceOnTimer/);
        expect(app).not.toMatch(/onClick=\{(nextSlide|prevSlide)\}/);
        expect(app).not.toMatch(/'(next|prev)': (nextSlide|prevSlide),/);
    });

    it('main writes the trace only through its check', () => {
        expect(main).toMatch(/const clean = sanitizeTrace\(payload\);\s*\n?\s*if \(clean\) appLog\.write\('slide-trace', clean\)/);
        expect((main.match(/'slide-trace'/g) ?? []).length).toBe(1);
    });
});
