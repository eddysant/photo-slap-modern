// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { START_AFTER_MS, useThings } from '../src/hooks/useThings';
import { DRIVE_RETRY_MS } from '../src/photoScan';
import { setMediaVersion } from '../src/mediaVersions';

class FakeWorker {
    static all: FakeWorker[] = [];
    static read: (name: string) => number[] | null = () => [16];
    static asked: string[] = [];
    terminated = false;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    constructor() { FakeWorker.all.push(this); }
    postMessage({ url }: { url: string }) {
        const name = /([^/]+)\.(jpg|heic)/.exec(url)![1];
        FakeWorker.asked.push(name);
        setTimeout(() => { if (!this.terminated) this.onmessage?.({ data: { things: FakeWorker.read(name) } }); }, 100);
    }
    terminate() { this.terminated = true; }
}

const photo = (name: string): MediaFile => ({ name: `${name}.jpg`, path: `/${name}.jpg`, type: 'image' });
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
let known: Record<string, number[]>;
let stored: { path: string; stamp: string; value: unknown }[];
let isDriveThere: boolean;

beforeEach(() => {
    vi.useFakeTimers();
    FakeWorker.all = []; FakeWorker.asked = []; FakeWorker.read = () => [16];
    known = {}; stored = []; isDriveThere = true;
    vi.stubGlobal('Worker', FakeWorker);
    (globalThis as any).window.api = {
        getPhotoNotes: async (_kind: string, paths: string[]) => ({
            known: Object.fromEntries(paths.filter(p => p in known).map(p => [p, known[p]])),
            stamps: isDriveThere ? Object.fromEntries(paths.map(p => [p, '1:1'])) : {},
        }),
        putPhotoNotes: async (_kind: string, entries: typeof stored) => { stored.push(...entries); return entries.length; },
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
        expect(stored.map(e => [e.path, e.stamp])).toEqual([['/a.jpg', '1:1'], ['/b.jpg', '1:1']]);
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
        const hook = mount([photo('a')]);
        await pass(START_AFTER_MS + 100);
        expect(hook.result.current?.found.get('/a.jpg')).toEqual([2]);
        expect(FakeWorker.all).toHaveLength(0);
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
