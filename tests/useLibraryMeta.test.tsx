// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLibraryMeta, type MetadataStorage } from '../src/hooks/useLibraryMeta';

/**
 * The hook, not its pure parts.
 *
 * `createSidecarSaver` is tested on its own against a fake clock, which
 * covers the policy. What it cannot cover is the wiring: that the saver is
 * built and configured before anything can edit, that the mode reaches it,
 * that the roots travel with the edit, and that quitting flushes. Each of
 * those is an effect, and effects were where this hook's bugs lived.
 */

const EMPTY_META: LibraryMeta = { favorites: [], tags: {}, tagNames: [], ratings: {}, culling: {} };

let saves: { roots: string[]; meta: LibraryMeta }[];

beforeEach(() => {
    vi.useFakeTimers();
    saves = [];
    (globalThis as any).window.api = {
        libraryLoad: vi.fn(async () => EMPTY_META),
        librarySave: vi.fn(async (roots: string[], meta: LibraryMeta) => { saves.push({ roots, meta }); }),
    };
});

// Vitest runs without globals, so testing-library registers no cleanup of
// its own and hooks would outlive their tests.
afterEach(() => { cleanup(); vi.useRealTimers(); });

const mount = (dirs = ['/lib'], storage: MetadataStorage = 'sidecar') =>
    renderHook(
        ({ d, s }: { d: string[]; s: MetadataStorage }) => useLibraryMeta(d, s),
        { initialProps: { d: dirs, s: storage } },
    );

/** Let the sidecar load land: nothing is written before it has. */
const loaded = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

/**
 * Past the 800ms save debounce. Synchronous on purpose: the write records
 * itself the moment the timer fires, so awaiting here would only invite the
 * fake clock and React's async work to fight each other.
 */
const settle = () => { act(() => { vi.advanceTimersByTime(1000); }); };

describe('useLibraryMeta writing', () => {
    it('saves a favorite to the opened roots', async () => {
        const { result } = mount();
        await loaded();
        act(() => { result.current.setFavorite(['/lib/a.jpg'], true); });
        settle();
        expect(saves).toHaveLength(1);
        expect(saves[0].roots).toEqual(['/lib']);
        expect(saves[0].meta.favorites).toEqual(['/lib/a.jpg']);
    });

    /**
     * The mode has to have reached the saver before the first edit can. It
     * is built in an effect; if configuring it ever moves to a second effect
     * that runs first, the saver keeps its default and this is the only
     * thing that notices.
     */
    it('writes nothing at all when mounted in memory mode', async () => {
        const { result } = mount(['/lib'], 'memory');
        await loaded();
        act(() => { result.current.setFavorite(['/lib/a.jpg'], true); });
        settle();
        expect(saves).toEqual([]);
        expect(result.current.favorites.has('/lib/a.jpg')).toBe(true);
    });

    it('stops writing when the setting changes to memory', async () => {
        const { result, rerender } = mount();
        await loaded();
        rerender({ d: ['/lib'], s: 'memory' });
        act(() => { result.current.setFavorite(['/lib/a.jpg'], true); });
        settle();
        expect(saves).toEqual([]);
    });

    it('drops a write queued just before the switch', async () => {
        const { result, rerender } = mount();
        await loaded();
        act(() => { result.current.setFavorite(['/lib/a.jpg'], true); });
        rerender({ d: ['/lib'], s: 'memory' });   // inside the debounce
        settle();
        expect(saves).toEqual([]);
    });

    it('writes the session when the setting changes back to sidecars', async () => {
        const { result, rerender } = mount(['/lib'], 'memory');
        await loaded();
        act(() => { result.current.setTag('/lib/a.jpg', 'beach', true); });
        settle();
        expect(saves).toEqual([]);

        act(() => { rerender({ d: ['/lib'], s: 'sidecar' }); });
        expect(saves).toHaveLength(1);
        expect(saves[0].meta.tags).toEqual({ '/lib/a.jpg': ['beach'] });
    });

    /**
     * The library-wiping bug: an edit in one library and another opened
     * inside the debounce. Writing the first library's metadata against the
     * second library's roots empties the second library's sidecar.
     */
    it('writes to the library the edit was made in, not the one now open', async () => {
        const { result, rerender } = mount(['/library-a']);
        await loaded();
        act(() => { result.current.setFavorite(['/library-a/a.jpg'], true); });
        rerender({ d: ['/library-b'], s: 'sidecar' });
        settle();
        expect(saves).toHaveLength(1);
        expect(saves[0].roots).toEqual(['/library-a']);
        expect(saves[0].meta.favorites).toEqual(['/library-a/a.jpg']);
    });

    /** Closing the window unmounts nothing: this is the event a quit sends. */
    it('flushes a pending write when the window closes', async () => {
        const { result } = mount();
        await loaded();
        act(() => { result.current.setFavorite(['/lib/a.jpg'], true); });
        act(() => { window.dispatchEvent(new Event('beforeunload')); });
        expect(saves).toHaveLength(1);
        expect(saves[0].meta.favorites).toEqual(['/lib/a.jpg']);
    });

    it('gives a file that comes back everything it had', async () => {
        const { result } = mount();
        await loaded();
        act(() => {
            result.current.setFavorite(['/lib/a.jpg', '/lib/b.jpg'], true);
            result.current.setTag('/lib/a.jpg', 'beach', true);
            result.current.setRating(['/lib/a.jpg'], 4);
            result.current.setCulling(['/lib/a.jpg'], 'keep');
        });
        const before = result.current;
        act(() => { result.current.forget(['/lib/a.jpg']); });   // deleted
        expect(result.current.favorites.has('/lib/a.jpg')).toBe(false);
        act(() => { result.current.recall(['/lib/a.jpg']); });   // undone
        settle();
        expect(result.current.favorites).toEqual(before.favorites);
        const last = saves[saves.length - 1].meta;
        expect(last.tags).toEqual({ '/lib/a.jpg': ['beach'] });
        expect(last.ratings).toEqual({ '/lib/a.jpg': 4 });
        expect(last.culling).toEqual({ '/lib/a.jpg': 'keep' });
    });

    it('does not give a file what an earlier one at its path had', async () => {
        const { result } = mount();
        await loaded();
        act(() => { result.current.setFavorite(['/lib/a.jpg'], true); });
        act(() => { result.current.forget(['/lib/a.jpg']); });
        act(() => { result.current.forget(['/lib/a.jpg']); });   // another file, no heart
        act(() => { result.current.recall(['/lib/a.jpg']); });
        expect(result.current.favorites.size).toBe(0);
    });

    it('flushes a pending write when the app goes away', async () => {
        const { result, unmount } = mount();
        await loaded();
        act(() => { result.current.setFavorite(['/lib/a.jpg'], true); });
        expect(saves).toEqual([]);
        act(() => { unmount(); });
        expect(saves).toHaveLength(1);
        expect(saves[0].meta.favorites).toEqual(['/lib/a.jpg']);
    });

    it('has nothing to flush when the session is memory-only', async () => {
        const { result, unmount } = mount(['/lib'], 'memory');
        await loaded();
        act(() => { result.current.setFavorite(['/lib/a.jpg'], true); });
        act(() => { unmount(); });
        expect(saves).toEqual([]);
    });

    it('coalesces a burst of edits into one write', async () => {
        const { result } = mount();
        await loaded();
        act(() => {
            result.current.setFavorite(['/lib/a.jpg'], true);
            result.current.setRating(['/lib/a.jpg'], 5);
            result.current.setTag('/lib/a.jpg', 'beach', true);
        });
        settle();
        expect(saves).toHaveLength(1);
        expect(saves[0].meta.ratings).toEqual({ '/lib/a.jpg': 5 });
    });

    /** StrictMode double-invokes effects; a save must not be doubled. */
    it('writes once under StrictMode', async () => {
        const dirs = ['/lib']; // the same array each render, as App's state is
        const { result } = renderHook(() => useLibraryMeta(dirs, 'sidecar'), { wrapper: StrictMode });
        await loaded();
        act(() => { result.current.setFavorite(['/lib/a.jpg'], true); });
        settle();
        expect(saves).toHaveLength(1);
    });
});

describe('useLibraryMeta loading', () => {
    // Real timers here: these wait on the load promise, not on the debounce.
    beforeEach(() => { vi.useRealTimers(); });

    it('reads existing sidecars even when writing is off', async () => {
        (globalThis as any).window.api.libraryLoad = vi.fn(async () => ({
            ...EMPTY_META, favorites: ['/lib/kept.jpg'], tagNames: ['beach'],
        }));
        const { result } = mount(['/lib'], 'memory');
        await waitFor(() => expect(result.current.favorites.has('/lib/kept.jpg')).toBe(true));
        expect(result.current.tagNames).toEqual(['beach']);
        expect(saves).toEqual([]);
    });

    it('does not write anything back just for having loaded', async () => {
        const { result } = mount();
        await waitFor(() => expect(result.current.tagNames).toEqual([]));
        await new Promise(r => setTimeout(r, 1000));
        expect(saves).toEqual([]);
    });

    /**
     * The load replaces the whole state when it lands. A heart press made
     * while it was still in flight used to vanish without a trace — and the
     * load globs the entire library, so on a network volume that window is
     * wide enough to hit.
     */
    it('keeps an edit made while the load was still in flight', async () => {
        let release: (meta: LibraryMeta) => void = () => {};
        (globalThis as any).window.api.libraryLoad = vi.fn(() => new Promise(r => { release = r; }));

        const { result } = mount();
        act(() => { result.current.setFavorite(['/lib/early.jpg'], true); });
        expect(result.current.favorites.has('/lib/early.jpg')).toBe(true);

        await act(async () => {
            release({ ...EMPTY_META, favorites: ['/lib/stored.jpg'], tagNames: ['beach'] });
            await Promise.resolve();
        });

        await waitFor(() => expect(result.current.favorites.has('/lib/stored.jpg')).toBe(true));
        expect(result.current.favorites.has('/lib/early.jpg')).toBe(true);
        expect(result.current.tagNames).toEqual(['beach']);
    });

    /**
     * The sidecar-wiping one. The save's debounce is 800ms; a load slower
     * than that — a drive spinning up — had the write land first, holding one
     * heart and none of what the library already had.
     */
    it('writes nothing until the library has been read, then everything', async () => {
        vi.useFakeTimers();
        let release: (meta: LibraryMeta) => void = () => {};
        (globalThis as any).window.api.libraryLoad = vi.fn(() => new Promise(r => { release = r; }));
        const { result } = mount();
        act(() => { result.current.setFavorite(['/lib/early.jpg'], true); });
        act(() => { vi.advanceTimersByTime(5000); });
        expect(saves).toEqual([]);

        await act(async () => { release({ ...EMPTY_META, favorites: ['/lib/stored.jpg'], ratings: { '/lib/stored.jpg': 5 } }); });
        settle();
        expect(saves).toHaveLength(1);
        expect(saves[0].meta.favorites.sort()).toEqual(['/lib/early.jpg', '/lib/stored.jpg']);
        expect(saves[0].meta.ratings).toEqual({ '/lib/stored.jpg': 5 });
    });

    it('never writes over a library it could not read, and asks again', async () => {
        vi.useFakeTimers();
        const load = vi.fn<() => Promise<LibraryMeta>>(async () => { throw new Error('EIO'); });
        (globalThis as any).window.api.libraryLoad = load;
        const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { result } = mount();
        await loaded();
        act(() => { result.current.setFavorite(['/lib/early.jpg'], true); });
        settle();
        expect(saves).toEqual([]);

        load.mockImplementation(async () => ({ ...EMPTY_META, favorites: ['/lib/stored.jpg'] }));
        await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
        settle();
        expect(saves).toHaveLength(1);
        expect(saves[0].meta.favorites.sort()).toEqual(['/lib/early.jpg', '/lib/stored.jpg']);
        quiet.mockRestore();
    });

    it('still saves an edit when another library is opened before the load lands', async () => {
        const releases: Record<string, (meta: LibraryMeta) => void> = {};
        (globalThis as any).window.api.libraryLoad = vi.fn((roots: string[]) => new Promise(r => { releases[roots[0]] = r; }));
        const { result, rerender } = mount(['/a']);
        act(() => { result.current.setFavorite(['/a/new.jpg'], true); });
        rerender({ d: ['/b'], s: 'sidecar' });
        await act(async () => { releases['/a']({ ...EMPTY_META, favorites: ['/a/stored.jpg'] }); });
        expect(saves).toHaveLength(1);
        expect(saves[0].roots).toEqual(['/a']);
        expect(saves[0].meta.favorites.sort()).toEqual(['/a/new.jpg', '/a/stored.jpg']);
    });

    it('turning saving on during a load waits for it too', async () => {
        vi.useFakeTimers();
        let release: (meta: LibraryMeta) => void = () => {};
        (globalThis as any).window.api.libraryLoad = vi.fn(() => new Promise(r => { release = r; }));
        const { rerender } = mount(['/lib'], 'memory');
        const dirs = ['/lib'];
        rerender({ d: dirs, s: 'memory' });
        rerender({ d: dirs, s: 'sidecar' });
        expect(saves).toEqual([]);
        await act(async () => { release({ ...EMPTY_META, favorites: ['/lib/stored.jpg'] }); });
        settle();
        expect(saves.map(s => s.meta.favorites)).toEqual([['/lib/stored.jpg']]);
    });
});
