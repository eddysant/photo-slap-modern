// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useThings } from '../src/hooks/useThings';
import { START_AFTER_MS } from '../src/photoLooker';
import { DRIVE_RETRY_MS } from '../src/photoScan';
import { setMediaVersion } from '../src/mediaVersions';

class FakeWorker {
    static all: FakeWorker[] = [];
    static read: (name: string) => number[] | null = () => [16];
    static asked: string[] = [];
    static kinds: string[] = [];
    terminated = false;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    constructor() { FakeWorker.all.push(this); }
    postMessage({ url, kinds }: { url: string; kinds: string[] }) {
        const name = /([^/]+)\.(jpg|heic)/.exec(url)![1];
        FakeWorker.asked.push(name);
        FakeWorker.kinds.push(kinds.join('+'));
        const things = FakeWorker.read(name);
        const all: Record<string, unknown> = { things, look: `look of ${name}` };
        const seen = things && Object.fromEntries(kinds.map(k => [k, all[k]]));
        setTimeout(() => { if (!this.terminated) this.onmessage?.({ data: { seen } }); }, 100);
    }
    terminate() { this.terminated = true; }
}

const photo = (name: string): MediaFile => ({ name: `${name}.jpg`, path: `/${name}.jpg`, type: 'image' });
const pass = async (ms: number) => {
    // The model turns out to be here first, and only then does anything start.
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(ms));
};
let known: Record<string, number[]>;
let knownLooks: string[];
let stored: { kind: string; path: string; stamp: string; value: unknown }[];
let isDriveThere: boolean;
let isFetched: boolean;

beforeEach(() => {
    vi.useFakeTimers();
    FakeWorker.all = []; FakeWorker.asked = []; FakeWorker.kinds = []; FakeWorker.read = () => [16];
    known = {}; knownLooks = []; stored = []; isDriveThere = true; isFetched = true;
    vi.stubGlobal('Worker', FakeWorker);
    (globalThis as any).window.api = {
        getPhotoNotes: async (kind: string, paths: string[]) => ({
            known: kind === 'things' ? Object.fromEntries(paths.filter(p => p in known).map(p => [p, known[p]]))
                : Object.fromEntries(paths.filter(p => knownLooks.includes(p)).map(p => [p, 'a look'])),
            stamps: isDriveThere ? Object.fromEntries(paths.map(p => [p, '1:1'])) : {},
        }),
        putPhotoNotes: async (kind: string, entries: typeof stored) => { stored.push(...entries.map(e => ({ ...e, kind }))); return entries.length; },
        ensureModel: async () => ({ ok: isFetched }),
        onModelProgress: () => () => {},
        fileAvailability: async () => (isDriveThere ? 'present' : 'unavailable'),
    };
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const mount = (files: MediaFile[], isOn = true) =>
    renderHook((p: { files: MediaFile[]; isOn: boolean }) => useThings(p.files, p.isOn), { initialProps: { files, isOn } });

describe('looking at the library', () => {
    it('looks at nothing while it is off', async () => {
        const hook = mount([photo('a')], false);
        await pass(60_000);
        expect(hook.result.current).toBeNull();
        expect(FakeWorker.all).toHaveLength(0);
    });

    it('looks at each photo once, says how far it is, and lets go of the model', async () => {
        const files = [photo('a'), { name: 'v.mp4', path: '/v.mp4', type: 'video' } as MediaFile, photo('b')];
        const hook = mount(files);
        await pass(START_AFTER_MS + 150);
        expect(hook.result.current?.progress).toBe(0.5);
        await pass(5000);
        expect(hook.result.current?.progress).toBeNull();
        expect([...hook.result.current!.found]).toEqual([['/a.jpg', [16]], ['/b.jpg', [16]]]);
        expect(stored.map(e => [e.kind, e.path, e.stamp, e.value])).toEqual([
            ['things', '/a.jpg', '1:1', [16]], ['things', '/b.jpg', '1:1', [16]],
            ['look', '/a.jpg', '1:1', 'look of a'], ['look', '/b.jpg', '1:1', 'look of b'],
        ]);
        expect(FakeWorker.all.map(w => w.terminated)).toEqual([true]);
        // A delete, then a photo copied in.
        hook.rerender({ files: [files[0]], isOn: true });
        await pass(10_000);
        hook.rerender({ files: [files[0], photo('new')], isOn: true });
        await pass(10_000);
        expect(FakeWorker.asked).toEqual(['a', 'b', 'new']);
    });

    it('never loads the model when it has seen them all before', async () => {
        known = { '/a.jpg': [2] };
        knownLooks = ['/a.jpg'];
        const hook = mount([photo('a')]);
        await pass(START_AFTER_MS + 100);
        expect(hook.result.current?.found.get('/a.jpg')).toEqual([2]);
        expect(FakeWorker.all).toHaveLength(0);
    });

    it('asks only for what is not known yet, and what is known can be searched meanwhile', async () => {
        known = { '/a.jpg': [2] };
        knownLooks = ['/b.jpg'];
        const hook = mount(['a', 'b', 'c'].map(photo));
        await pass(START_AFTER_MS + 50);
        expect(hook.result.current?.found.get('/a.jpg')).toEqual([2]);
        await pass(5000);
        expect(FakeWorker.kinds).toEqual(['look', 'things', 'things+look']);
        expect([...hook.result.current!.found.keys()].sort()).toEqual(['/a.jpg', '/b.jpg', '/c.jpg']);
    });

    it('drops what is left of a folder that has been closed, and takes it up again', async () => {
        const first = Array.from({ length: 50 }, (_, i) => photo(`x${i}`));
        const hook = mount(first);
        await pass(START_AFTER_MS + 250);
        hook.rerender({ files: [photo('other')], isOn: true });
        await pass(2000);
        expect(FakeWorker.asked.length).toBeLessThan(6);
        expect(FakeWorker.asked).toContain('other');
        hook.rerender({ files: first, isOn: true });
        await pass(20_000);
        expect(new Set(FakeWorker.asked).size).toBe(51);
        expect(hook.result.current?.found.size).toBe(51);
    });

    it('looks again at a photo that was edited, and passes over one it cannot read', async () => {
        FakeWorker.read = name => (name === 'bad' ? null : [16]);
        const hook = mount([photo('ed'), photo('bad')]);
        await pass(10_000);
        expect(hook.result.current?.found.has('/bad.jpg')).toBe(false);
        setMediaVersion('/ed.jpg', '2:2');
        FakeWorker.read = () => [2];
        hook.rerender({ files: [photo('ed'), photo('bad')], isOn: true });
        await pass(10_000);
        expect(FakeWorker.asked).toEqual(['ed', 'bad', 'ed']);
        expect(hook.result.current?.found.get('/ed.jpg')).toEqual([2]);
    });

    it('waits for a drive that has gone rather than passing over everything on it', async () => {
        FakeWorker.read = () => (isDriveThere ? [16] : null);
        const files = Array.from({ length: 5 }, (_, i) => photo(`d${i}`));
        const hook = mount(files);
        await pass(START_AFTER_MS + 150);
        isDriveThere = false;
        await pass(DRIVE_RETRY_MS * 3);
        expect(hook.result.current?.progress).not.toBeNull();
        isDriveThere = true;
        await pass(DRIVE_RETRY_MS + 5000);
        expect(hook.result.current?.progress).toBeNull();
        expect(hook.result.current?.found.size).toBe(5);
    });

    it('stops at once when it is switched off, keeping what it saw', async () => {
        const hook = mount(Array.from({ length: 50 }, (_, i) => photo(`s${i}`)));
        await pass(START_AFTER_MS + 550);
        hook.rerender({ files: [], isOn: false });
        await pass(5000);
        expect(hook.result.current).toBeNull();
        expect(FakeWorker.asked.length).toBeLessThan(8);
        expect(FakeWorker.all[0].terminated).toBe(true);
        expect(stored.length).toBeGreaterThanOrEqual(5);
    });

    it('gives up when the model cannot be loaded', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.stubGlobal('Worker', class extends FakeWorker { postMessage() { setTimeout(() => this.onerror?.({ message: 'no' }), 10); } });
        const hook = mount([photo('a'), photo('b')]);
        await pass(START_AFTER_MS + 5000);
        expect(hook.result.current?.progress).toBeNull();
        expect(FakeWorker.all).toHaveLength(1);
    });
});
