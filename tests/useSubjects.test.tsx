// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSubjects } from '../src/hooks/useSubjects';
import { setMediaVersion } from '../src/mediaVersions';

class FakeWorker {
    static all: FakeWorker[] = [];
    asked: string[] = [];
    terminated = false;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    constructor() { FakeWorker.all.push(this); }
    postMessage(m: { path: string }) { this.asked.push(m.path); }
    terminate() { this.terminated = true; }
    answer(path: string, box: unknown) { act(() => this.onmessage?.({ data: { path, box } })); }
}
beforeEach(() => { FakeWorker.all = []; vi.stubGlobal('Worker', FakeWorker); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const files = ['a.jpg', 'b.jpg', 'v.mp4', 'c.jpg', 'd.jpg'].map(name =>
    ({ path: `/${name}`, name, type: name.endsWith('mp4') ? 'video' : 'image' }) as MediaFile);
const box = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };
type Props = { index: number; enabled?: boolean; shown?: ReadonlySet<string> };
const mount = (initialProps: Props) => renderHook(
    ({ index, enabled = true, shown = new Set<string>() }: Props) => useSubjects(files, index, enabled, shown), { initialProps });

describe('looking for subjects', () => {
    it('loads nothing until it is wanted, and lets go when it is not', () => {
        const { rerender } = mount({ index: 0, enabled: false });
        expect(FakeWorker.all).toHaveLength(0);
        rerender({ index: 0, enabled: true });
        expect(FakeWorker.all).toHaveLength(1);
        rerender({ index: 0, enabled: false });
        expect(FakeWorker.all[0].terminated).toBe(true);
    });

    it('asks ahead of the show, once a photo, and never about a video', () => {
        const { rerender } = mount({ index: 0 });
        expect(FakeWorker.all[0].asked).toEqual(['/a.jpg', '/b.jpg']);
        rerender({ index: 1 });
        rerender({ index: 2 });
        rerender({ index: 1 });
        expect(FakeWorker.all[0].asked).toEqual(['/a.jpg', '/b.jpg', '/c.jpg', '/d.jpg']);
    });

    it('asks again about a photo that was edited', () => {
        const list = ['e1', 'e2', 'e3'].map(name => ({ path: `/${name}.jpg`, name, type: 'image' }) as MediaFile);
        const shown = new Set<string>();
        const { rerender } = renderHook(({ files: f }) => useSubjects(f, 0, true, shown), { initialProps: { files: list } });
        expect(FakeWorker.all[0].asked).toEqual(['/e1.jpg', '/e2.jpg', '/e3.jpg']);
        setMediaVersion('/e2.jpg', '2:2');
        rerender({ files: [...list] });
        expect(FakeWorker.all[0].asked.slice(3)).toEqual(['/e2.jpg']);
    });

    it('answers for the slide on show', () => {
        const { result, rerender } = mount({ index: 0 });
        FakeWorker.all[0].answer('/b.jpg', box);
        expect(result.current).toBeUndefined();
        rerender({ index: 1 });
        expect(result.current).toEqual(box);
    });

    /** "None" is what lets Ken Burns start, which re-frames the photo. */
    it('changes nothing about a photo already on screen when it has no subject', () => {
        const { result } = mount({ index: 0, shown: new Set(['/a.jpg']) });
        FakeWorker.all[0].answer('/a.jpg', null);
        expect(result.current).toBe('late');
    });

    it('waits for nothing when it cannot start', () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => { });
        const { result } = mount({ index: 0 });
        act(() => FakeWorker.all[0].onerror?.({ message: 'no wasm' }));
        expect(result.current).toBe('none');
        expect(error).toHaveBeenCalledTimes(1);
        error.mockRestore();
    });
});
