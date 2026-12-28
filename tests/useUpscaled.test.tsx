// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUpscaled } from '../src/hooks/useUpscaled';
import { setMediaVersion } from '../src/mediaVersions';
import { getUpscaledUrl } from '../src/utils';
import type { UpscaleJob, UpscaleMessage } from '../src/workers/upscaleWorker';

class FakeWorker {
    static all: FakeWorker[] = [];
    static get last() { return FakeWorker.all[FakeWorker.all.length - 1]; }
    wanted: string[][] = [];
    get now() { return this.wanted[this.wanted.length - 1]; }
    jobs = new Map<string, UpscaleJob>();
    terminated = false;
    onmessage: ((e: { data: UpscaleMessage }) => Promise<void> | void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    constructor() { FakeWorker.all.push(this); }
    postMessage(jobs: UpscaleJob[]) {
        this.wanted.push(jobs.map(j => j.path));
        for (const j of jobs) this.jobs.set(j.path, j);
    }
    terminate() { this.terminated = true; }
    say(data: UpscaleMessage) { return act(async () => { await this.onmessage?.({ data }); }); }
    finish(path: string, jpeg: ArrayBuffer | null = new ArrayBuffer(4)) {
        return this.say({ type: 'done', job: this.jobs.get(path)!, jpeg });
    }
}

const files = ['a.jpg', 'b.jpg', 'v.mp4', 'c.jpg', 'd.jpg', 'e.jpg', 'f.jpg'].map(name =>
    ({ path: `/${name}`, name, type: name.endsWith('mp4') ? 'video' : 'image' }) as MediaFile);
const box = { w: 3072, h: 2048 };
const planUpscale = vi.fn();
const saveUpscaled = vi.fn();
const onUnavailable = vi.fn();
type Props = { index: number; enabled?: boolean; size?: { w: number; h: number } };
/** Past the pause before the GPU is asked for again. */
const pause = () => act(async () => { await vi.advanceTimersByTimeAsync(2000); });
const settle = () => act(async () => { await new Promise(r => setTimeout(r)); });
async function mount(initialProps: Props) {
    const hook = renderHook(({ index, enabled = true, size = box }: Props) =>
        useUpscaled(files, index, enabled, size, onUnavailable), { initialProps });
    await settle();
    return { ...hook, go: async (props: Props) => { hook.rerender(props); await settle(); } };
}

beforeEach(() => {
    FakeWorker.all = [];
    vi.stubGlobal('Worker', FakeWorker);
    planUpscale.mockReset().mockImplementation(async (path: string) => ({ state: 'make', key: `key${path}`, dim: 2560 }));
    saveUpscaled.mockReset().mockResolvedValue(true);
    onUnavailable.mockReset();
    (window as unknown as { api: unknown }).api = { planUpscale, saveUpscaled };
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('enlarging the photos around the show', () => {
    it('loads nothing until it is wanted, and lets go when it is not', async () => {
        const { go, result } = await mount({ index: 0, enabled: false });
        expect(FakeWorker.all).toHaveLength(0);
        expect(planUpscale).not.toHaveBeenCalled();
        await go({ index: 0 });
        await FakeWorker.last.finish('/a.jpg');
        expect(result.current.urlFor('/a.jpg')).not.toBeNull();
        await go({ index: 0, enabled: false });
        expect(FakeWorker.last.terminated).toBe(true);
        expect(result.current.urlFor('/a.jpg')).toBeNull();
    });

    it('makes another copy of a photo that was edited, and drops the one of the old photo', async () => {
        const list = [{ path: '/edit.jpg', name: 'edit.jpg', type: 'image' } as MediaFile];
        const { result, rerender } = renderHook(({ files: f }) => useUpscaled(f, 0, true, box, onUnavailable), { initialProps: { files: list } });
        await settle();
        const old = FakeWorker.last.jobs.get('/edit.jpg')!;
        await FakeWorker.last.finish('/edit.jpg');
        const before = result.current.urlFor('/edit.jpg');
        expect(before).not.toBeNull();

        setMediaVersion('/edit.jpg', '2:2');
        rerender({ files: [...list] });
        await settle();
        expect(result.current.urlFor('/edit.jpg')).toBeNull();
        expect(planUpscale).toHaveBeenCalledTimes(2);
        await FakeWorker.last.say({ type: 'done', job: old, jpeg: new ArrayBuffer(4) }); // one made of the old photo
        expect(result.current.urlFor('/edit.jpg')).toBeNull();
        await FakeWorker.last.finish('/edit.jpg');
        expect(result.current.urlFor('/edit.jpg')).toBe(getUpscaledUrl('/edit.jpg', 2560));
        expect(result.current.urlFor('/edit.jpg')).not.toBe(before);
    });

    it('asks for this slide first, then the ones ahead, and never for a video', async () => {
        const { go } = await mount({ index: 0 });
        expect(FakeWorker.last.now).toEqual(['/a.jpg', '/b.jpg']);
        await go({ index: 3 });
        expect(FakeWorker.last.now).toEqual(['/c.jpg', '/d.jpg', '/e.jpg']);
    });

    it('makes only what is small, and not what is there already', async () => {
        planUpscale.mockImplementation(async (path: string) => (path === '/a.jpg' ? { state: 'no' }
            : { state: 'ready', key: 'k', dim: 2048 }));
        const { result } = await mount({ index: 0 });
        expect(FakeWorker.last.now).toEqual([]);
        expect(result.current.urlFor('/a.jpg')).toBeNull();
        expect(result.current.urlFor('/b.jpg')).toBe(getUpscaledUrl('/b.jpg', 2048));
    });

    it('offers a copy once main has kept it, and not one it would not keep', async () => {
        const { result } = await mount({ index: 0 });
        await FakeWorker.last.finish('/a.jpg');
        expect(saveUpscaled).toHaveBeenCalledWith('/a.jpg', 'key/a.jpg', 2560, expect.any(Uint8Array));
        expect(result.current.urlFor('/a.jpg')).toBe(getUpscaledUrl('/a.jpg', 2560));
        saveUpscaled.mockResolvedValue(false);
        await FakeWorker.last.finish('/b.jpg');
        expect(result.current.urlFor('/b.jpg')).toBeNull();
    });

    /** The cache evicts, and a frame runs for weeks. */
    it('asks again when the show comes back round to a photo', async () => {
        const { go } = await mount({ index: 0 });
        await go({ index: 3 });
        await go({ index: 0 });
        expect(planUpscale.mock.calls.filter(([p]) => p === '/a.jpg')).toHaveLength(2);
    });

    // With two photos the second effect has nothing left to ask, so it told the
    // worker what was wanted before the first one's answers were in.
    it('makes a photo whose answer comes after the show has moved on', async () => {
        const answers: Array<() => void> = [];
        planUpscale.mockImplementation((path: string) => new Promise(res => {
            answers.push(() => res({ state: 'make', key: `key${path}`, dim: 2560 }));
        }));
        const two = files.slice(0, 2);
        const { rerender } = renderHook(({ index }) => useUpscaled(two, index, true, box, onUnavailable), { initialProps: { index: 0 } });
        rerender({ index: 1 });
        await settle();
        answers.forEach(answer => answer());
        await settle();
        expect(FakeWorker.last.now).toEqual(['/b.jpg', '/a.jpg']);
    });

    it('keeps the slide just left, for going back to', async () => {
        const { go, result } = await mount({ index: 0 });
        await FakeWorker.last.finish('/a.jpg');
        await go({ index: 1 });
        expect(result.current.urlFor('/a.jpg')).not.toBeNull();
        await go({ index: 2 });
        expect(result.current.urlFor('/a.jpg')).toBeNull();
    });

    it('hands out the same function while nothing has changed', async () => {
        const { go, result } = await mount({ index: 0 });
        const before = result.current.urlFor;
        await go({ index: 1 });
        expect(result.current.urlFor).toBe(before);
    });

    it('ignores an answer for a size of window that has gone', async () => {
        const answers: Array<(dim: number) => void> = [];
        planUpscale.mockImplementation((path: string) => new Promise(res => {
            if (path === '/a.jpg') answers.push(dim => res({ state: 'ready', key: 'k', dim }));
            else res({ state: 'no' });
        }));
        const { go, result } = await mount({ index: 0 });
        await go({ index: 0, size: { w: 1536, h: 1024 } });
        answers[1](1280);
        await settle();
        answers[0](2560);
        await settle();
        expect(result.current.urlFor('/a.jpg')).toBe(getUpscaledUrl('/a.jpg', 1280));
    });
});

describe('without a GPU', () => {
    it('says so once and stops, until it is turned on again', async () => {
        const { go, result } = await mount({ index: 0 });
        expect(result.current.isOn).toBe(true);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        for (let i = 0; i < 3; i++) {
            expect(onUnavailable).not.toHaveBeenCalled();
            await FakeWorker.last.say({ type: 'no-gpu' });
            await pause();
        }
        vi.useRealTimers();
        await go({ index: 1 });
        expect(result.current.isOn).toBe(false);
        expect(onUnavailable).toHaveBeenCalledTimes(1);
        expect(FakeWorker.all).toHaveLength(3);
        await go({ index: 1, enabled: false });
        await go({ index: 1, enabled: true });
        expect(FakeWorker.all).toHaveLength(4);
    });

    // Seen on hosted Linux about once in thirty launches: no GPU, then one 2s later.
    it('asks again when there is no GPU yet, after a pause, unless it is turned off', async () => {
        const { rerender, result } = await mount({ index: 0 });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await FakeWorker.last.say({ type: 'no-gpu' });
        expect(FakeWorker.all).toHaveLength(1);
        await pause();
        expect(FakeWorker.all).toHaveLength(2);
        vi.useRealTimers();
        await settle();
        await FakeWorker.last.finish('/a.jpg');
        expect(result.current.urlFor('/a.jpg')).not.toBeNull();
        expect(onUnavailable).not.toHaveBeenCalled();

        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await FakeWorker.last.say({ type: 'no-gpu' });
        rerender({ index: 0, enabled: false });
        rerender({ index: 0, enabled: true });
        expect(FakeWorker.all).toHaveLength(3);
        await pause();
        expect(FakeWorker.all).toHaveLength(3);
    });

    it('says so when it cannot start at all', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => { });
        await mount({ index: 0 });
        act(() => FakeWorker.last.onerror?.({ message: 'no model' }));
        expect(onUnavailable).toHaveBeenCalledTimes(1);
        expect(error).toHaveBeenCalledTimes(1);
        error.mockRestore();
    });

    it('starts again when the GPU is taken away, keeping the copies it has', async () => {
        const { result } = await mount({ index: 0 });
        await FakeWorker.last.finish('/a.jpg');
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await FakeWorker.last.say({ type: 'lost' });
        await pause();
        vi.useRealTimers();
        await settle();
        expect(FakeWorker.all).toHaveLength(2);
        expect(FakeWorker.all[0].terminated).toBe(true);
        expect(FakeWorker.last.now).toContain('/b.jpg');
        expect(result.current.urlFor('/a.jpg')).not.toBeNull();
    });

    it('gives up on one that keeps going', async () => {
        await mount({ index: 0 });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        for (let i = 0; i < 3; i++) {
            await FakeWorker.last.say({ type: 'lost' });
            await pause();
        }
        expect(FakeWorker.all).toHaveLength(3);
        expect(onUnavailable).toHaveBeenCalledTimes(1);
    });
});
