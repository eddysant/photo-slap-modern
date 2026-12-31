// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eachFrame } from '../src/videoFrames';
import { packLook } from '../src/describe';
import { useThings } from '../src/hooks/useThings';
import { START_AFTER_MS } from '../src/photoLooker';
import { DRIVE_RETRY_MS } from '../src/photoScan';
import { setMediaVersion } from '../src/mediaVersions';

vi.mock('../src/videoFrames', () => ({ eachFrame: vi.fn() }));

class FakeWorker {
    static all: FakeWorker[] = [];
    static read: (name: string) => number[] | null = () => [16];
    static asked: string[] = [];
    static kinds: string[] = [];
    terminated = false;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    constructor() { FakeWorker.all.push(this); }
    postMessage({ url, frame, kinds }: { url?: string; frame?: { name: string }; kinds: string[] }) {
        const name = frame?.name ?? /([^/]+)\.(jpg|heic)/.exec(url!)![1];
        FakeWorker.asked.push(name);
        FakeWorker.kinds.push(kinds.join('+'));
        const things = FakeWorker.read(name);
        const all: Record<string, unknown> = { things, look: frame ? lookLike(name) : `look of ${name}` };
        const seen = things && Object.fromEntries(kinds.map(k => [k, all[k]]));
        setTimeout(() => { if (!this.terminated) this.onmessage?.({ data: { seen } }); }, 100);
    }
    terminate() { this.terminated = true; }
}

/** Frames whose names start with the same letter look the same. */
const lookLike = (name: string) => packLook(Float32Array.from({ length: 512 }, (_, i) => (i % 5 === name.charCodeAt(0) % 5 ? 1 : 0)));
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

const mount = (files: MediaFile[], isOn = true, withVideos = false) =>
    renderHook((p: { files: MediaFile[]; isOn: boolean; withVideos?: boolean }) => useThings(p.files, p.isOn, p.withVideos ?? false), { initialProps: { files, isOn, withVideos } as { files: MediaFile[]; isOn: boolean; withVideos?: boolean } });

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

describe('looking in videos', () => {
    const clip = { name: 'v.mp4', path: '/v.mp4', type: 'video' } as MediaFile;
    /** Hands over these frames, for as long as the video is wanted. */
    const holds = (...names: string[]) => vi.mocked(eachFrame).mockImplementation(async (_path, _size, isWanted, look) => {
        for (const [at, name] of names.entries()) {
            if (!isWanted()) return false;
            await look({ name } as unknown as ImageBitmap, at);
        }
        return true;
    });
    const storedFor = (kind: string) => stored.filter(e => e.kind === kind && e.path === '/v.mp4').map(e => e.value);
    beforeEach(() => { vi.mocked(eachFrame).mockReset(); });

    it('is after the photos, and one answer for the whole video', async () => {
        holds('a1', 'a2', 'b1');
        FakeWorker.read = name => ({ a1: [2, 16], a2: [16], b1: [0, 0] })[name] ?? [7];
        const hook = mount([clip, photo('p')], true, true);
        await pass(START_AFTER_MS + 5000);
        expect(FakeWorker.asked).toEqual(['p', 'a1', 'a2', 'b1']);
        // The dog of two frames and the person seen for certain in one; not what was seen once.
        expect(hook.result.current?.found.get('/v.mp4')).toEqual([0, 16]);
        expect(storedFor('things')).toEqual([[0, 16]]);
        expect(storedFor('look')).toEqual([lookLike('a') + lookLike('b')]);
        expect(hook.result.current?.progress).toBeNull();
    });

    it('asks a video only for what is not known about it', async () => {
        holds('a1', 'a2');
        known = { '/v.mp4': [2] };
        const hook = mount([clip], true, true);
        await pass(START_AFTER_MS + 5000);
        expect(FakeWorker.kinds).toEqual(['look', 'look']);
        expect(storedFor('things')).toEqual([]);
        expect(hook.result.current?.found.get('/v.mp4')).toEqual([2]);
    });

    it('remembers one with nothing to see in it, and not one it could not read', async () => {
        holds();
        const hook = mount([clip], true, true);
        await pass(START_AFTER_MS + 1000);
        expect(storedFor('things')).toEqual([[]]);
        expect(storedFor('look')).toEqual(['']);
        hook.unmount();
        stored = [];
        vi.mocked(eachFrame).mockResolvedValue(false);
        mount([clip], true, true);
        await pass(START_AFTER_MS + 1000);
        expect(stored).toEqual([]);
    });

    it('stops part-way when it is switched off, and starts no worker after', async () => {
        holds(...Array.from({ length: 20 }, (_, i) => `a${i}`));
        const hook = mount([clip], true, true);
        await pass(START_AFTER_MS + 250);
        hook.rerender({ files: [clip], isOn: false, withVideos: true });
        await pass(5000);
        expect(FakeWorker.asked.length).toBeLessThan(5);
        expect(FakeWorker.all).toHaveLength(1);
        expect(stored).toEqual([]);
    });

    it('finds nothing in them once they are not looked in any more', async () => {
        holds('a1', 'a2');
        known = { '/p.jpg': [3] };
        knownLooks = ['/p.jpg'];
        const hook = mount([clip, photo('p')], true, true);
        await pass(START_AFTER_MS + 5000);
        expect(hook.result.current?.found.has('/v.mp4')).toBe(true);
        hook.rerender({ files: [clip, photo('p')], isOn: true, withVideos: false });
        await pass(START_AFTER_MS + 5000);
        expect([...hook.result.current!.found.keys()]).toEqual(['/p.jpg']);
    });
});
