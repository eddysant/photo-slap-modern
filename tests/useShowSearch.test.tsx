// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addPlaces, NOWHERE, type Place } from '../src/places';
import { NO_GRID_FILTERS, searchLabel, type GridFilterState } from '../src/gridFilters';
import { DESCRIBE_AGAIN_MS, JOIN_AFTER_MS, useShowSearch } from '../src/hooks/useShowSearch';

/** Says every photo with "sea" in its name fits. */
class FakeWorker {
    static all: FakeWorker[] = [];
    looks: string[] = [];
    terminated = false;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    constructor() { FakeWorker.all.push(this); }
    postMessage({ looks, query }: { looks: [string, string][]; query: string | null }) {
        this.looks.push(...looks.map(([path]) => path));
        if (query === null) return;
        setTimeout(() => { if (!this.terminated) this.onmessage?.({ data: { query, paths: this.looks.filter(p => p.includes('sea')) } }); }, 100);
    }
    terminate() { this.terminated = true; }
}

const photo = (name: string): MediaFile => ({ name: `${name}.jpg`, path: `/${name}.jpg`, type: 'image' });
const metadata = { favorites: new Set<string>(), tags: {} as Record<string, string[]>, healthIssues: null, ratings: {} as Record<string, number>, culling: {} };
const lookedAt = (...names: string[]) => ({ found: new Map(names.map(n => [`/${n}.jpg`, [] as number[]])), progress: null as number | null });
const looksFor = (more: Partial<GridFilterState>): GridFilterState => ({ ...NO_GRID_FILTERS, ...more });
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

type Inputs = Parameters<typeof useShowSearch>[0];
const base: Inputs = { allFiles: [photo('a'), photo('b')], currentDirs: ['/'], metadata, things: null, people: null, whenAndWhere: null };
const mount = (more: Partial<Inputs> = {}) => renderHook((p: Inputs) => useShowSearch(p), { initialProps: { ...base, ...more } });
const playing = (hook: ReturnType<typeof mount>) => (hook.result.current.playing ? [...hook.result.current.playing.paths] : null);

beforeEach(() => {
    vi.useFakeTimers();
    FakeWorker.all = [];
    vi.stubGlobal('Worker', FakeWorker);
    (globalThis as any).window.api = {
        getPhotoNotes: async (_kind: string, paths: string[]) => ({ known: Object.fromEntries(paths.map(p => [p, 'look'])), stamps: {} }),
    };
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('what a search is called', () => {
    it('puts every filter in words, and is nothing without one', () => {
        expect(searchLabel(NO_GRID_FILTERS)).toBeNull();
        expect(searchLabel(looksFor({ query: '  ' }))).toBeNull();
        expect(searchLabel(looksFor({ query: ' beach ', favoritesOnly: true, tag: 'Summer', rating: '1', culling: 'keep', health: 'missing-date' })))
            .toBe('beach, favorites, Summer, 1 star, kept, missing date');
    });
});

describe('a search being played', () => {
    it('plays what it was given, until it is stopped', () => {
        const hook = mount();
        act(() => hook.result.current.play(looksFor({ query: 'a' }), ['/a.jpg']));
        expect(hook.result.current.playing?.label).toBe('a');
        expect(playing(hook)).toEqual(['/a.jpg']);
        act(() => hook.result.current.stop());
        expect(playing(hook)).toBeNull();
    });

    it('is not played with nothing found, or nothing asked for', () => {
        const hook = mount();
        act(() => hook.result.current.play(looksFor({ query: 'zebra' }), []));
        act(() => hook.result.current.play(NO_GRID_FILTERS, ['/a.jpg']));
        expect(playing(hook)).toBeNull();
    });

    it('takes in a photo from the same place and year, and no other', async () => {
        const mexico: Place = { id: 1, kind: 'country', name: 'Mexico', also: [], isWord: false };
        const known = (paths: string[]) => ({
            dates: new Map(paths.map(p => [p, new Date(p === '/old.jpg' ? 2012 : 2019, 3, 2).getTime()])),
            places: addPlaces(NOWHERE, paths.map(p => [p, p === '/b.jpg' ? [] : [mexico]] as const)),
        });
        const hook = mount({ whenAndWhere: known(['/a.jpg', '/b.jpg']) });
        act(() => hook.result.current.play(looksFor({ query: 'Mexico 2019' }), ['/a.jpg']));
        hook.rerender({ ...base, allFiles: ['a', 'b', 'c', 'old'].map(photo), whenAndWhere: known(['/a.jpg', '/b.jpg', '/c.jpg', '/old.jpg']) });
        await act(() => vi.advanceTimersByTimeAsync(30_000));
        expect(playing(hook)).toEqual(['/a.jpg', '/c.jpg']);
        // Switched off, the same words are looked for in file names.
        hook.rerender({ ...base, allFiles: ['a', 'b', 'c', 'mexico 2019'].map(photo), whenAndWhere: null });
        await act(() => vi.advanceTimersByTimeAsync(30_000));
        expect(playing(hook)).toEqual(['/a.jpg', '/c.jpg']);
    });

    it('goes with its folder, and does not come back with it', () => {
        const hook = mount();
        act(() => hook.result.current.play(looksFor({ query: 'a' }), ['/a.jpg']));
        hook.rerender({ ...base, currentDirs: ['/other'] });
        expect(playing(hook)).toBeNull();
        hook.rerender(base);
        expect(playing(hook)).toBeNull();
    });

    it('takes in a photo that matches later, however fast others arrive, and lets none go', async () => {
        const hook = mount();
        act(() => hook.result.current.play(looksFor({ rating: 'unrated' }), ['/a.jpg']));
        let allFiles = base.allFiles;
        for (let i = 0; i < 12; i++) {
            allFiles = [...allFiles, photo(`new${i}`)];
            hook.rerender({ ...base, allFiles, metadata: { ...metadata, ratings: { '/a.jpg': 5, '/b.jpg': 1 } } });
            await pass(JOIN_AFTER_MS / 10);
        }
        expect(playing(hook)).toContain('/new5.jpg');
        expect(playing(hook)).toContain('/a.jpg');
        expect(playing(hook)).not.toContain('/b.jpg');
    });

    it('keeps the same list when nothing new matches', async () => {
        const hook = mount();
        act(() => hook.result.current.play(looksFor({ query: 'a' }), ['/a.jpg']));
        const before = hook.result.current.playing;
        hook.rerender({ ...base, allFiles: [...base.allFiles, photo('c')] });
        await pass(JOIN_AFTER_MS + 100);
        expect(hook.result.current.playing).toBe(before);
    });

    it('asks a description of each photo once, and lets the model go each time', async () => {
        const hook = mount({ things: lookedAt('a', 'b') });
        act(() => hook.result.current.play(looksFor({ query: 'beach' }), ['/a.jpg']));
        await pass(JOIN_AFTER_MS + 500);
        hook.rerender({ ...base, allFiles: [...base.allFiles, photo('sea')], things: lookedAt('a', 'b', 'sea') });
        await pass(JOIN_AFTER_MS + 500);
        expect(playing(hook)).toEqual(['/a.jpg', '/sea.jpg']);
        hook.rerender({ ...base, allFiles: base.allFiles, things: lookedAt('a', 'b', 'sea') });
        await pass(JOIN_AFTER_MS + 500);
        expect(FakeWorker.all.map(w => w.looks)).toEqual([['/a.jpg', '/b.jpg'], ['/sea.jpg']]);
        expect(FakeWorker.all.every(w => w.terminated)).toBe(true);
    });

    it('does not load the model over and over while photos are still being looked at', async () => {
        const hook = mount();
        const allFiles = [...base.allFiles, photo('sea')];
        const some = (n: number) => ({ ...lookedAt(...['a', 'b', 'sea'].slice(0, n)), progress: 0.5 });
        hook.rerender({ ...base, allFiles, things: some(1) });
        act(() => hook.result.current.play(looksFor({ query: 'beach' }), ['/a.jpg']));
        for (let t = 0; t < DESCRIBE_AGAIN_MS - JOIN_AFTER_MS; t += JOIN_AFTER_MS) {
            hook.rerender({ ...base, allFiles, things: some(3) });
            await pass(JOIN_AFTER_MS);
        }
        expect(FakeWorker.all).toHaveLength(0);
        hook.rerender({ ...base, allFiles, things: lookedAt('a', 'b', 'sea') });
        await pass(JOIN_AFTER_MS + 500);
        expect(playing(hook)).toContain('/sea.jpg');
    });

    it('goes by who somebody was when it was made: "rose" given up does not turn into the flower', async () => {
        const things = lookedAt('a', 'b', 'sea');
        const allFiles = [...base.allFiles, photo('sea'), photo('rose1')];
        const rose = (...paths: string[]) => [{ name: 'Rose', paths: new Set(paths) }];
        const hook = mount({ allFiles, things, people: rose('/a.jpg') });
        act(() => hook.result.current.play(looksFor({ query: 'rose' }), ['/a.jpg']));
        hook.rerender({ ...base, allFiles, things, people: rose('/a.jpg', '/b.jpg') });
        await pass(JOIN_AFTER_MS + 500);
        expect(playing(hook)).toEqual(['/a.jpg', '/b.jpg']);
        hook.rerender({ ...base, allFiles, things, people: [] });
        await pass(JOIN_AFTER_MS + 500);
        expect(FakeWorker.all).toHaveLength(0);
        expect(playing(hook)).toEqual(['/a.jpg', '/b.jpg']);
    });

    it('nor "cat" into every vacation, once searching by things is off', async () => {
        const hook = mount({ things: { found: new Map([['/a.jpg', [15]]]), progress: null } });
        act(() => hook.result.current.play(looksFor({ query: 'cat' }), ['/a.jpg']));
        hook.rerender({ ...base, allFiles: [...base.allFiles, photo('vacation')], things: null });
        await pass(JOIN_AFTER_MS + 500);
        expect(playing(hook)).toEqual(['/a.jpg']);
    });

    it('stops looking when it is stopped', async () => {
        const hook = mount({ things: lookedAt('a', 'b') });
        act(() => hook.result.current.play(looksFor({ query: 'beach' }), ['/a.jpg']));
        act(() => hook.result.current.stop());
        await pass(JOIN_AFTER_MS * 2);
        expect(FakeWorker.all).toHaveLength(0);
    });
});
