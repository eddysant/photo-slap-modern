// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSlideshowPlayback, VIDEO_STALL_TIMEOUT_MS } from '../src/hooks/useSlideshowPlayback';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const photo = (name: string) => ({ path: `/lib/${name}`, name, type: 'image' }) as MediaFile;
const video = (name: string) => ({ path: `/lib/${name}`, name, type: 'video' }) as MediaFile;

type Props = { file: MediaFile; onAdvance: (cause: string) => void; isPlaying?: boolean; onStalled?: (f: MediaFile) => void };
const mount = (initial: Props) => renderHook((p: Props) => useSlideshowPlayback({
    isPlaying: p.isPlaying ?? true,
    currentFile: p.file,
    isUserPaused: false,
    slideDuration: 3000,
    onAdvance: p.onAdvance,
    onStalled: p.onStalled ?? (() => { }),
}), { initialProps: initial });

describe('the image timer', () => {
    it('advances after the slide duration', () => {
        const advance = vi.fn();
        mount({ file: photo('a.jpg'), onAdvance: advance });
        vi.advanceTimersByTime(2999);
        expect(advance).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(advance).toHaveBeenCalledTimes(1);
    });

    /**
     * `onAdvance` is a new function whenever the playable list changes, and
     * the timer used to restart with it. Photos arriving every couple of
     * seconds — an import, a sync, the folder watcher — kept a 3s show on
     * the same slide for as long as they came.
     */
    it('is not restarted by the list changing under the same slide', () => {
        const calls: number[] = [];
        const file = photo('a.jpg');
        const { rerender } = mount({ file, onAdvance: () => calls.push(0) });
        for (let i = 1; i <= 5; i++) {
            vi.advanceTimersByTime(2000);
            rerender({ file: { ...file }, onAdvance: () => calls.push(i) });
        }
        // Ten seconds at 3s a slide; and each advance calls the newest callback.
        expect(calls).toEqual([1, 2, 4]);
    });

    it('starts again for a new slide', () => {
        const advance = vi.fn();
        const { rerender } = mount({ file: photo('a.jpg'), onAdvance: advance });
        vi.advanceTimersByTime(2000);
        rerender({ file: photo('b.jpg'), onAdvance: advance });
        vi.advanceTimersByTime(2000);
        expect(advance).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1000);
        expect(advance).toHaveBeenCalledTimes(1);
    });

    it('stops while paused', () => {
        const advance = vi.fn();
        mount({ file: photo('a.jpg'), onAdvance: advance, isPlaying: false });
        vi.advanceTimersByTime(10_000);
        expect(advance).not.toHaveBeenCalled();
    });
});

describe('the video watchdog', () => {
    it('skips a video that makes no progress, through the newest callbacks', () => {
        const stalled = vi.fn();
        const file = video('v.mp4');
        const first = vi.fn();
        const latest = vi.fn();
        const { rerender } = mount({ file, onAdvance: first, onStalled: stalled });
        vi.advanceTimersByTime(5000);
        rerender({ file: { ...file }, onAdvance: latest, onStalled: stalled });
        vi.advanceTimersByTime(VIDEO_STALL_TIMEOUT_MS);
        expect(stalled).toHaveBeenCalledTimes(1);
        expect(latest).toHaveBeenCalledTimes(1);
        // One move, one cause: the trace took a stall for two requests at once.
        expect(latest).toHaveBeenCalledWith('video-stall');
        expect(first).not.toHaveBeenCalled();
    });
});
