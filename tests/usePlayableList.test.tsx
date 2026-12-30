// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlayableList } from '../src/hooks/usePlayableList';
import { useShuffleCycle } from '../src/hooks/useShuffleCycle';
import { NO_GRID_FILTERS } from '../src/gridFilters';
import { makeShuffleHistoryKey } from '../src/shuffleHistory';
import type { ShowSearch } from '../src/hooks/useShowSearch';

/**
 * The derive, not the ordering maths.
 *
 * `sortPlayable`, `applyLibraryFilters`, `resolvePosition` and the shuffle
 * order are pure and tested on their own. What only exists here is the
 * effect: what re-runs it and what must not, that a slow date lookup landing
 * after the settings changed is discarded, and that the position is resolved
 * in the same batch as the list rather than a render later.
 */

const file = (name: string, type: 'image' | 'video' = 'image'): MediaFile =>
    ({ name, path: `/lib/${name}`, type });
const four = ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'].map(n => file(n));

let getDates: ReturnType<typeof vi.fn>;
let toasts: string[];

beforeEach(() => {
    toasts = [];
    getDates = vi.fn(async (paths: string[]) =>
        Object.fromEntries(paths.map((p, i) => [p, 1000 - i])));
    (globalThis as any).window.api = {
        getStore: vi.fn(async () => null),
        setStore: vi.fn(),
        getDates,
    };
});

afterEach(cleanup);

interface Props {
    allFiles?: MediaFile[];
    currentDirs?: string[];
    mediaFilter?: string;
    sortOrder?: string;
    isShuffle?: boolean;
    favoritesOnly?: boolean;
    tagFilter?: string;
    today?: string | null;
    search?: ShowSearch | null;
    favorites?: Set<string>;
    fileTags?: Record<string, string[]>;
}

// Stable defaults: `currentDirs` and `showToast` are dependencies of the
// derive, and a fresh one per render re-derives forever. In the app they come
// from state and from `useToast`, both stable.
const LIB = ['/lib'];
const NO_FAVORITES = new Set<string>();
const NO_TAGS: Record<string, string[]> = {};
const searchOver = vi.fn();
const pushToast = (m: string) => { toasts.push(m); };

/** The real shuffle cycle, so the derive is wired as it is in the app. */
const mount = async (initial: Props = {}) => {
    const hook = renderHook((props: Props) => {
        const shuffle = useShuffleCycle();
        return {
            shuffle,
            list: usePlayableList({
                allFiles: props.allFiles ?? four,
                currentDirs: props.currentDirs ?? LIB,
                mediaFilter: props.mediaFilter ?? 'all',
                sortOrder: props.sortOrder ?? 'name',
                isShuffle: props.isShuffle ?? false,
                favoritesOnly: props.favoritesOnly ?? false,
                tagFilter: props.tagFilter ?? '',
                today: props.today ?? null,
                search: props.search ?? null,
                onSearchOver: searchOver,
                favorites: props.favorites ?? NO_FAVORITES,
                fileTags: props.fileTags ?? NO_TAGS,
                shuffle,
                showToast: pushToast,
            }),
        };
    }, { initialProps: initial });
    await waitFor(() => expect(hook.result.current.shuffle.ready).toBe(true));
    return hook;
};

const names = (hook: { result: { current: { list: { files: MediaFile[] } } } }) =>
    hook.result.current.list.files.map(f => f.name);

describe('usePlayableList', () => {
    it('derives the playable list from the scanned files', async () => {
        const hook = await mount();
        await waitFor(() => expect(names(hook)).toEqual(['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg']));
    });

    it('applies the media filter', async () => {
        const hook = await mount({ allFiles: [file('a.jpg'), file('b.mp4', 'video')] });
        hook.rerender({ allFiles: [file('a.jpg'), file('b.mp4', 'video')], mediaFilter: 'videos' });
        await waitFor(() => expect(names(hook)).toEqual(['b.mp4']));
    });

    // Deleting the last file used to leave it on screen: the derive bailed
    // out and `files` kept the stale list.
    it('empties the list when the source empties', async () => {
        const hook = await mount();
        await waitFor(() => expect(names(hook)).toHaveLength(4));
        hook.rerender({ allFiles: [] });
        await waitFor(() => expect(names(hook)).toEqual([]));
        expect(hook.result.current.list.position.index).toBe(0);
    });

    it('toasts when the filters match nothing', async () => {
        const hook = await mount();
        hook.rerender({ favoritesOnly: true });
        await waitFor(() => expect(toasts).toContain('No files match the filters'));
        expect(names(hook)).toEqual([]);
    });
});

describe('what re-derives the list, and what must not', () => {
    // A heart press re-deriving the list would reset the slide index.
    it('ignores a change to the favorites set while no filter uses it', async () => {
        const hook = await mount();
        await waitFor(() => expect(names(hook)).toHaveLength(4));
        const before = hook.result.current.list.files;
        hook.rerender({ favorites: new Set(['/lib/a.jpg']) });
        expect(hook.result.current.list.files).toBe(before);
    });

    it('re-derives when the favorites filter is switched on', async () => {
        const favorites = new Set(['/lib/c.jpg']);
        const hook = await mount({ favorites });
        hook.rerender({ favorites, favoritesOnly: true });
        await waitFor(() => expect(names(hook)).toEqual(['c.jpg']));
    });

    it('filters against the favorites as they are now, not as they were', async () => {
        const hook = await mount();
        hook.rerender({ favorites: new Set(['/lib/b.jpg']) });
        hook.rerender({ favorites: new Set(['/lib/b.jpg']), favoritesOnly: true });
        await waitFor(() => expect(names(hook)).toEqual(['b.jpg']));
    });

    it('re-derives when a tag filter is applied', async () => {
        const fileTags = { '/lib/a.jpg': ['trip'], '/lib/d.jpg': ['trip'] };
        const hook = await mount({ fileTags });
        hook.rerender({ fileTags, tagFilter: 'trip' });
        await waitFor(() => expect(names(hook)).toEqual(['a.jpg', 'd.jpg']));
    });

    it('does not re-derive on a render that changes nothing', async () => {
        const hook = await mount();
        await waitFor(() => expect(names(hook)).toHaveLength(4));
        const before = hook.result.current.list.files;
        hook.rerender({});
        hook.rerender({});
        expect(hook.result.current.list.files).toBe(before);
    });
});

describe('the date lookup', () => {
    it('is skipped for a name sort', async () => {
        const hook = await mount();
        await waitFor(() => expect(names(hook)).toHaveLength(4));
        expect(getDates).not.toHaveBeenCalled();
    });

    it('runs for a date sort', async () => {
        const hook = await mount();
        hook.rerender({ sortOrder: 'date-desc' });
        await waitFor(() => expect(getDates).toHaveBeenCalledTimes(1));
        expect(names(hook)).toEqual(['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg']);
    });

    // Reading dates means the first 256 KB of every file in the library, and
    // shuffle discards the order it produces.
    it('is skipped under shuffle even with a date sort', async () => {
        const hook = await mount();
        hook.rerender({ sortOrder: 'date-desc', isShuffle: true });
        await waitFor(() => expect(hook.result.current.list.files).toHaveLength(4));
        expect(getDates).not.toHaveBeenCalled();
    });

    it('asks only about files it has not asked about before', async () => {
        const hook = await mount();
        hook.rerender({ sortOrder: 'date-desc' });
        await waitFor(() => expect(getDates).toHaveBeenCalledTimes(1));
        hook.rerender({ sortOrder: 'date-desc', allFiles: [...four, file('e.jpg')] });
        await waitFor(() => expect(getDates).toHaveBeenCalledTimes(2));
        expect(getDates.mock.calls[1][0]).toEqual(['/lib/e.jpg']);
    });

    // Keying off what came back instead would re-ask about every file the
    // EXIF reader cannot date, on every re-derive.
    it('does not re-ask about a file that came back undated', async () => {
        getDates.mockResolvedValue({});
        const hook = await mount();
        hook.rerender({ sortOrder: 'date-desc' });
        await waitFor(() => expect(getDates).toHaveBeenCalledTimes(1));
        hook.rerender({ sortOrder: 'date-asc' });
        await waitFor(() => expect(names(hook)).toHaveLength(4));
        expect(getDates).toHaveBeenCalledTimes(1);
    });

    it('asks again after the cache is reset for a new folder', async () => {
        const hook = await mount();
        hook.rerender({ sortOrder: 'date-desc' });
        await waitFor(() => expect(getDates).toHaveBeenCalledTimes(1));
        act(() => { hook.result.current.list.resetDateCache(); });
        hook.rerender({ sortOrder: 'date-asc' });
        await waitFor(() => expect(getDates).toHaveBeenCalledTimes(2));
        expect(getDates.mock.calls[1][0]).toHaveLength(4);
    });

    it('announces the wait the first time only', async () => {
        const hook = await mount();
        hook.rerender({ sortOrder: 'date-desc' });
        await waitFor(() => expect(toasts).toContain('Reading photo dates…'));
        hook.rerender({ sortOrder: 'date-asc' });
        await waitFor(() => expect(names(hook)).toEqual(['d.jpg', 'c.jpg', 'b.jpg', 'a.jpg']));
        expect(toasts.filter(t => t === 'Reading photo dates…')).toHaveLength(1);
    });

    // The lookup is awaited, so the settings can change underneath it.
    it('discards a lookup that lands after the settings moved on', async () => {
        let release: (v: Record<string, number>) => void = () => { };
        getDates.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
        const hook = await mount();
        hook.rerender({ sortOrder: 'date-desc' });
        await waitFor(() => expect(getDates).toHaveBeenCalledTimes(1));
        hook.rerender({ sortOrder: 'name' });
        await waitFor(() => expect(names(hook)).toEqual(['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg']));
        await act(async () => {
            release({ '/lib/a.jpg': 1, '/lib/b.jpg': 2, '/lib/c.jpg': 3, '/lib/d.jpg': 4 });
        });
        expect(names(hook)).toEqual(['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg']);
    });
});

describe('the slide position', () => {
    it('lands on the pinned file in the same batch as the new list', async () => {
        const hook = await mount();
        await waitFor(() => expect(names(hook)).toHaveLength(4));
        act(() => { hook.result.current.list.position.pinPath('/lib/c.jpg'); });
        hook.rerender({ allFiles: four.filter(f => f.name !== 'a.jpg') });
        await waitFor(() => expect(names(hook)).toHaveLength(3));
        expect(hook.result.current.list.position.index).toBe(1);
    });

    // "Slide 1" is the one answer that is always wrong after a delete.
    it('keeps the place of a viewer whose file is removed', async () => {
        const hook = await mount();
        await waitFor(() => expect(names(hook)).toHaveLength(4));
        act(() => { hook.result.current.list.position.goTo(2) });
        act(() => { hook.result.current.list.position.pinSurvivorOf(['/lib/c.jpg']); });
        hook.rerender({ allFiles: four.filter(f => f.name !== 'c.jpg') });
        await waitFor(() => expect(names(hook)).toEqual(['a.jpg', 'b.jpg', 'd.jpg']));
        expect(hook.result.current.list.position.index).toBe(2);
    });

    /**
     * Two removals that reach the derive one at a time, with one pin between
     * them: the duplicate review trashing a group a file after another, each
     * landing before the last one's derive ran. The pending request is a
     * single slot, so the first derive spends it and the second finds nothing
     * asked for — which used to mean slide 1. A change to the library's
     * contents never means "start again".
     */
    it('keeps its place across a removal that arrives with nothing pinned', async () => {
        const hook = await mount();
        await waitFor(() => expect(names(hook)).toHaveLength(4));
        // On d.jpg, so that slide 1 — c.jpg once a and b are gone — is visibly wrong.
        act(() => { hook.result.current.list.position.goTo(3); });
        act(() => { hook.result.current.list.position.pinSurvivorOf(['/lib/a.jpg']); });
        hook.rerender({ allFiles: four.filter(f => f.name !== 'a.jpg') });
        await waitFor(() => expect(names(hook)).toHaveLength(3));
        hook.rerender({ allFiles: four.filter(f => f.name !== 'a.jpg' && f.name !== 'b.jpg') });
        await waitFor(() => expect(names(hook)).toEqual(['c.jpg', 'd.jpg']));
        const { files, position } = hook.result.current.list;
        expect(files[position.index]?.name).toBe('d.jpg');
    });

    it('does the same under shuffle', async () => {
        const many = Array.from({ length: 12 }, (_, i) => file(`p${String(i).padStart(2, '0')}.jpg`));
        const hook = await mount({ allFiles: many, isShuffle: true });
        await waitFor(() => expect(names(hook)).toHaveLength(12));
        act(() => { hook.result.current.list.position.goTo(6); });
        const watching = hook.result.current.list.files[6].name;
        const others = hook.result.current.list.files.filter(f => f.name !== watching).slice(0, 3).map(f => f.path);
        act(() => { hook.result.current.list.position.pinSurvivorOf([others[0]]); });
        hook.rerender({ allFiles: many.filter(f => f.path !== others[0]), isShuffle: true });
        await waitFor(() => expect(names(hook)).toHaveLength(11));
        hook.rerender({ allFiles: many.filter(f => !others.includes(f.path)), isShuffle: true });
        await waitFor(() => expect(names(hook)).toHaveLength(9));
        const { files, position } = hook.result.current.list;
        expect(files[position.index]?.name).toBe(watching);
    });

    it('still starts a re-sort at the beginning', async () => {
        const hook = await mount();
        await waitFor(() => expect(names(hook)).toHaveLength(4));
        act(() => { hook.result.current.list.position.goTo(2); });
        hook.rerender({ sortOrder: 'date-desc' });
        await waitFor(() => expect(getDates).toHaveBeenCalled());
        await waitFor(() => expect(hook.result.current.list.position.index).toBe(0));
    });

    it('starts a new folder at the beginning', async () => {
        const hook = await mount();
        act(() => { hook.result.current.list.position.goTo(3); });
        hook.rerender({ allFiles: [file('z.jpg')], currentDirs: ['/other'] });
        await waitFor(() => expect(names(hook)).toEqual(['z.jpg']));
        expect(hook.result.current.list.position.index).toBe(0);
    });
});

describe('identity', () => {
    it('is unchanged by a render that changes nothing', async () => {
        const hook = await mount();
        await waitFor(() => expect(names(hook)).toHaveLength(4));
        const before = hook.result.current.list;
        hook.rerender({});
        expect(hook.result.current.list).toBe(before);
    });
});

describe('on this day', () => {
    const yearsAgo = (n: number, days = 0) => {
        const d = new Date();
        return new Date(d.getFullYear() - n, d.getMonth(), d.getDate() + days, 12).getTime();
    };

    it('plays only what was taken around today in earlier years, shuffled or not', async () => {
        getDates.mockImplementation(async () => ({
            '/lib/a.jpg': yearsAgo(0), '/lib/b.jpg': yearsAgo(4), '/lib/c.jpg': yearsAgo(1, 40), '/lib/d.jpg': yearsAgo(1, 2),
        }));
        const hook = await mount();
        await waitFor(() => expect(names(hook)).toHaveLength(4));
        expect(getDates).not.toHaveBeenCalled();
        expect(hook.result.current.list.dayDates).toBeNull();
        hook.rerender({ today: 'today' });
        await waitFor(() => expect(names(hook)).toEqual(['b.jpg', 'd.jpg']));
        expect(hook.result.current.list.dayDates).not.toBeNull();
        hook.rerender({ today: 'today', isShuffle: true });
        await waitFor(() => expect(hook.result.current.shuffle.progress.total).toBe(2));
        expect(names(hook).sort()).toEqual(['b.jpg', 'd.jpg']);
        hook.rerender({ today: null });
        await waitFor(() => expect(names(hook)).toHaveLength(4));
        expect(hook.result.current.list.dayDates).toBeNull();
    });

    it('plays everything, and says so once, when there is nothing from this day', async () => {
        getDates.mockImplementation(async (paths: string[]) => Object.fromEntries(paths.map(p => [p, yearsAgo(1, 60)])));
        const hook = await mount({ today: 'today' });
        await waitFor(() => expect(names(hook)).toHaveLength(4));
        const said = () => toasts.filter(t => t.startsWith('No photos from around this day'));
        expect(said()).toHaveLength(1);
        expect(hook.result.current.list.dayDates).toBeNull();
        hook.rerender({ today: 'today', allFiles: four.slice(1) }); // a delete is not a reason to say it again
        await waitFor(() => expect(names(hook)).toHaveLength(3));
        expect(said()).toHaveLength(1);
    });
});

describe('a show held to a search', () => {
    const looking = (id: number, ...found: string[]): ShowSearch =>
        ({ id, label: 'beach', filters: NO_GRID_FILTERS, rest: '', goesByThings: false, paths: new Set(found.map(n => `/lib/${n}`)) });
    const at = (hook: Awaited<ReturnType<typeof mount>>) => hook.result.current.list.files[hook.result.current.list.position.index]?.name;
    beforeEach(() => searchOver.mockClear());

    it('plays only what was found, from its first, with the rest there for the grid', async () => {
        const hook = await mount();
        await waitFor(() => expect(names(hook)).toHaveLength(4));
        act(() => hook.result.current.list.position.goTo(3));
        hook.rerender({ search: looking(1, 'd.jpg', 'b.jpg') });
        await waitFor(() => expect(names(hook)).toEqual(['b.jpg', 'd.jpg']));
        expect(at(hook)).toBe('b.jpg');
        expect(hook.result.current.list.unsearched?.files).toHaveLength(4);
    });

    it('stays on the photo showing when more is found, and when it goes back to everything', async () => {
        const hook = await mount({ search: looking(1, 'c.jpg', 'd.jpg') });
        await waitFor(() => expect(names(hook)).toHaveLength(2));
        act(() => hook.result.current.list.position.goTo(1));
        hook.rerender({ search: looking(1, 'a.jpg', 'c.jpg', 'd.jpg') });
        await waitFor(() => expect(names(hook)).toHaveLength(3));
        expect(at(hook)).toBe('d.jpg');
        act(() => hook.result.current.list.position.hold());
        hook.rerender({ search: null });
        await waitFor(() => expect(names(hook)).toHaveLength(4));
        expect(at(hook)).toBe('d.jpg');
        expect(hook.result.current.list.unsearched).toBeNull();
        expect(searchOver).not.toHaveBeenCalled();
    });

    it('plays everything, and says so, once nothing of it is left', async () => {
        const hook = await mount({ search: looking(1, 'a.jpg') });
        await waitFor(() => expect(names(hook)).toEqual(['a.jpg']));
        const search = looking(1, 'a.jpg');
        hook.rerender({ search, allFiles: four.slice(1) });
        await waitFor(() => expect(names(hook)).toEqual(['b.jpg', 'c.jpg', 'd.jpg']));
        expect(searchOver).toHaveBeenCalled();
        expect(toasts.join()).toMatch(/Nothing left to play in “beach”/);
    });

    it('goes by what the options leave, and falls back to all of the search when none of it is from today', async () => {
        getDates.mockImplementation(async (paths: string[]) => Object.fromEntries(paths.map(p => [p, Date.now()])));
        const hook = await mount({ search: looking(1, 'a.jpg', 'b.jpg'), favoritesOnly: true, favorites: new Set(['/lib/b.jpg', '/lib/c.jpg']), today: '2026-1-1' });
        await waitFor(() => expect(names(hook)).toEqual(['b.jpg']));
        expect(hook.result.current.list.unsearched?.files.map(f => f.name)).toEqual(['b.jpg', 'c.jpg']);
    });

    it("leaves the library's own shuffle cycle alone", async () => {
        const hook = await mount({ isShuffle: true });
        await waitFor(() => expect(names(hook)).toHaveLength(4));
        const order = names(hook);
        const whole = makeShuffleHistoryKey(LIB, 'all');
        act(() => hook.result.current.shuffle.recordView(whole, '/lib/a.jpg', hook.result.current.list.files));
        const isIt = { isShuffle: true, search: looking(1, 'a.jpg', 'b.jpg') };
        hook.rerender(isIt);
        await waitFor(() => expect(names(hook)).toHaveLength(2));
        expect(hook.result.current.shuffle.viewedIn(whole)).toEqual(['/lib/a.jpg']);
        expect(hook.result.current.shuffle.progress).toEqual({ viewed: 0, total: 2 });
        hook.rerender({ isShuffle: true });
        await waitFor(() => expect(names(hook)).toEqual(order));
    });
});
