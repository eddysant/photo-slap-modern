// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_GRID_FILTERS } from '../src/gridFilters';
import { KEEP_AFTER_MS, useKeptSearch } from '../src/hooks/useKeptSearch';
import { useShowSearch, type ShowSearch } from '../src/hooks/useShowSearch';
import { loadPlayedSearch, type PlayedSearch } from '../src/playedSearch';

let kept: (PlayedSearch | null)[];
const last = () => kept[kept.length - 1];
const search = (id: number, ...paths: string[]): ShowSearch => ({
    id, label: 'beach', filters: { ...NO_GRID_FILTERS, query: 'beach' }, paths: new Set(paths), rest: 'beach', goesByThings: true,
});
const DIRS = ['/lib'];
interface Now { isOn: boolean; dirs: string[]; playing: ShowSearch | null }
const mount = (first: Now) => renderHook(({ isOn, dirs, playing }: Now) => useKeptSearch(isOn, dirs, playing), { initialProps: first });

beforeEach(() => {
    vi.useFakeTimers();
    kept = [];
    (globalThis as any).window.api = { putPlayedSearch: vi.fn(async (s: PlayedSearch | null) => { kept.push(s); }) };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the search kept for the next launch', () => {
    it('is written as soon as it is played, and gone as soon as it is ended', () => {
        const hook = mount({ isOn: true, dirs: DIRS, playing: null });
        hook.rerender({ isOn: true, dirs: DIRS, playing: search(1, '/lib/a.jpg') });
        expect(last()).toMatchObject({ dirs: DIRS, label: 'beach', paths: ['/lib/a.jpg'] });
        hook.rerender({ isOn: true, dirs: DIRS, playing: null });
        expect(last()).toBeNull();
    });

    it('is written at most once a minute as photos join it, and on the way out', () => {
        const hook = mount({ isOn: true, dirs: DIRS, playing: search(1, '/lib/a.jpg') });
        for (let i = 0; i < 5; i++) hook.rerender({ isOn: true, dirs: DIRS, playing: search(1, '/lib/a.jpg', `/lib/${i}.jpg`) });
        expect(kept).toHaveLength(1);
        act(() => { vi.advanceTimersByTime(KEEP_AFTER_MS); });
        expect(kept).toHaveLength(2);
        expect(kept[1]!.paths).toEqual(['/lib/a.jpg', '/lib/4.jpg']);
        hook.rerender({ isOn: true, dirs: DIRS, playing: search(1, '/lib/a.jpg', '/lib/late.jpg') });
        window.dispatchEvent(new Event('beforeunload'));
        expect(last()!.paths).toContain('/lib/late.jpg');
    });

    // The setting reads as off until it has loaded, and the folder may be on
    // a drive that is still being waited for.
    it('is left alone until a folder is open, and before the setting has loaded', () => {
        const hook = mount({ isOn: false, dirs: [], playing: null });
        hook.rerender({ isOn: true, dirs: [], playing: null });
        window.dispatchEvent(new Event('beforeunload'));
        hook.unmount();
        expect(kept).toEqual([]);
    });

    it('is not kept while that is off, and what was kept goes when it is switched off', () => {
        const hook = mount({ isOn: false, dirs: DIRS, playing: search(1, '/lib/a.jpg') });
        expect(kept).toEqual([]);
        hook.rerender({ isOn: true, dirs: DIRS, playing: search(1, '/lib/a.jpg') });
        expect(kept).toHaveLength(1);
        hook.rerender({ isOn: false, dirs: DIRS, playing: search(1, '/lib/a.jpg') });
        expect(last()).toBeNull();
        hook.rerender({ isOn: true, dirs: DIRS, playing: search(1, '/lib/a.jpg') });
        expect(last()).not.toBeNull();
    });

    it('comes back as it was, into the folder it was made in, and is what is kept again', () => {
        const inputs = {
            allFiles: [], things: null, people: null, whenAndWhere: null,
            metadata: { favorites: new Set<string>(), tags: {}, healthIssues: null, ratings: {}, culling: {} },
        };
        const hook = renderHook(({ dirs }: { dirs: string[] }) => {
            const show = useShowSearch({ ...inputs, currentDirs: dirs });
            useKeptSearch(true, dirs, show.playing);
            return show;
        }, { initialProps: { dirs: [] as string[] } });
        const saved = loadPlayedSearch({ dirs: DIRS, label: 'beach', filters: { ...NO_GRID_FILTERS, query: 'beach' }, paths: ['/lib/a.jpg'], rest: 'beach', goesByThings: true })!;
        act(() => {
            hook.result.current.resume(saved);
            hook.rerender({ dirs: DIRS });
        });
        expect(hook.result.current.playing).toMatchObject({ label: 'beach', filters: saved.filters });
        expect(kept.every(k => k !== null)).toBe(true);
        expect(last()).toEqual(saved);
    });
});

describe('reading one back', () => {
    const good = { dirs: DIRS, label: 'x', filters: { ...NO_GRID_FILTERS, query: 'x' }, paths: ['/lib/x.jpg'], rest: 'x', goesByThings: false };
    it('takes only what is one', () => {
        expect(loadPlayedSearch(JSON.parse(JSON.stringify(good)))).toEqual(good);
        for (const bad of [null, 'x', {}, { ...good, dirs: [] }, { ...good, paths: [] }, { ...good, paths: [1] }, { ...good, filters: { query: 'x' } }, { ...good, rest: undefined }]) {
            expect(loadPlayedSearch(bad)).toBeNull();
        }
    });
});
