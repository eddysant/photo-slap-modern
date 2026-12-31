// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEARCH_AFTER_MS, useDescribed } from '../src/hooks/useDescribed';
import { setMediaVersion } from '../src/mediaVersions';

class FakeWorker {
    static all: FakeWorker[] = [];
    static takes = 100;
    looks: string[] = [];
    queries: string[] = [];
    terminated = false;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    constructor() { FakeWorker.all.push(this); }
    postMessage({ looks, query }: { looks: [string, string][]; query: string | null }) {
        this.looks.push(...looks.map(([path]) => path));
        if (query === null) return;
        this.queries.push(query);
        const paths = [...this.looks].reverse();
        setTimeout(() => { if (!this.terminated) this.onmessage?.({ data: { query, paths } }); }, FakeWorker.takes);
    }
    terminate() { this.terminated = true; }
}

const photo = (name: string): MediaFile => ({ name: `${name}.jpg`, path: `/${name}.jpg`, type: 'image' });
const files = [photo('a'), { name: 'v.mp4', path: '/v.mp4', type: 'video' } as MediaFile, photo('b')];
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
let looked: string[];

beforeEach(() => {
    vi.useFakeTimers();
    FakeWorker.all = []; FakeWorker.takes = 100;
    looked = ['/a.jpg', '/b.jpg'];
    vi.stubGlobal('Worker', FakeWorker);
    (globalThis as any).window.api = {
        getPhotoNotes: async (_kind: string, paths: string[]) => ({ known: Object.fromEntries(paths.filter(p => looked.includes(p)).map(p => [p, 'look'])), stamps: {} }),
    };
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const mount = (query: string, isOn = true) => renderHook(
    (p: { query: string; files: MediaFile[]; isOn: boolean; isLooking: boolean; withVideos?: boolean }) =>
        useDescribed(p.query, p.files, p.isOn, p.withVideos ?? false, p.isLooking),
    { initialProps: { query, files, isOn, isLooking: false } as { query: string; files: MediaFile[]; isOn: boolean; isLooking: boolean; withVideos?: boolean } });
const props = { files, isOn: true, isLooking: false };

describe('searching by description', () => {
    it('loads nothing for a name or a thing, or while it is off', async () => {
        for (const [query, isOn] of [['', true], ['dog', true], ['IMG_1', true], ['beach', false]] as const) {
            const hook = mount(query, isOn);
            await pass(5000);
            expect(hook.result.current).toEqual({ paths: null, isSearching: false });
        }
        expect(FakeWorker.all).toHaveLength(0);
    });

    it('searches once the typing stops, and hands each look over once', async () => {
        const hook = mount('bea');
        await pass(SEARCH_AFTER_MS - 50);
        hook.rerender({ ...props, query: 'beach' });
        expect(hook.result.current).toEqual({ paths: null, isSearching: true });
        await pass(SEARCH_AFTER_MS + 200);
        expect(hook.result.current).toEqual({ paths: ['/b.jpg', '/a.jpg'], isSearching: false });
        hook.rerender({ ...props, query: 'snow' });
        await pass(1000);
        expect(FakeWorker.all).toHaveLength(1);
        expect(FakeWorker.all[0].queries).toEqual(['beach', 'snow']);
        expect(FakeWorker.all[0].looks).toEqual(['/a.jpg', '/b.jpg']);
    });

    it('looks in videos when they are looked in, and takes them up when that is switched on', async () => {
        looked = ['/a.jpg', '/v.mp4', '/b.jpg'];
        const hook = mount('beach');
        await pass(1000);
        expect(hook.result.current.paths).toEqual(['/b.jpg', '/a.jpg']);
        hook.rerender({ ...props, query: 'beach', withVideos: true });
        await pass(1000);
        expect(FakeWorker.all[0].looks).toEqual(['/a.jpg', '/b.jpg', '/v.mp4']);
        expect(hook.result.current.paths).toContain('/v.mp4');
    });

    it('never shows the answer to an earlier search', async () => {
        FakeWorker.takes = 1000;
        const hook = mount('beach');
        await pass(SEARCH_AFTER_MS + 500);
        hook.rerender({ ...props, query: 'snow' });
        await pass(600); // the beach has been found
        expect(hook.result.current).toEqual({ paths: null, isSearching: true });
        await pass(3000);
        expect(hook.result.current.paths).toHaveLength(2);
    });

    it('takes in what has been looked at, or edited, since', async () => {
        looked = ['/a.jpg'];
        const hook = mount('beach');
        await pass(1000);
        expect(hook.result.current.paths).toEqual(['/a.jpg']);
        looked = ['/a.jpg', '/b.jpg'];
        setMediaVersion('/a.jpg', '2:2');
        hook.rerender({ ...props, query: 'beach', isLooking: true });
        await pass(1000);
        expect(FakeWorker.all[0].looks).toEqual(['/a.jpg', '/a.jpg', '/b.jpg']);
    });

    it('lets go of the model with the grid, and says nothing was found when it cannot load', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const hook = mount('beach');
        await pass(SEARCH_AFTER_MS + 20);
        act(() => FakeWorker.all[0].onerror?.({ message: 'no' }));
        expect(hook.result.current).toEqual({ paths: [], isSearching: false });
        hook.unmount();
        expect(FakeWorker.all[0].terminated).toBe(true);
    });
});
