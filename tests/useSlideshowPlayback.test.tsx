// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NEXT_PHOTO_WAIT_MS, PHOTO_LOAD_LIMIT_MS, useSlideshowPlayback, VIDEO_STALL_TIMEOUT_MS } from '../src/hooks/useSlideshowPlayback';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const photo = (name: string) => ({ path: `/lib/${name}`, name, type: 'image' }) as MediaFile;
const video = (name: string) => ({ path: `/lib/${name}`, name, type: 'video' }) as MediaFile;

type Props = { file: MediaFile; onAdvance: (cause: string) => void; isPlaying?: boolean; onStalled?: (f: MediaFile) => void; isShown?: boolean; nextReady?: () => Promise<void> | null };
const mount = (initial: Props) => renderHook((p: Props) => useSlideshowPlayback({
    isPlaying: p.isPlaying ?? true,
    currentFile: p.file,
    isShown: p.isShown ?? true,
    nextReady: p.nextReady ?? (() => null),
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

/**
 * "A photo for a moment, then another, and the counter up by two." The timer
 * ran from the counter moving, so a photo that took 2.9s to arrive was seen
 * for 84ms of its 3s, and one that took longer was not seen at all.
 */
describe('a photo that is slow to arrive', () => {
    it('has its whole time from when it can be seen', () => {
        const onAdvance = vi.fn();
        const file = photo('slow.heic');
        const { rerender } = mount({ file, onAdvance, isShown: false });
        vi.advanceTimersByTime(2900);
        rerender({ file, onAdvance, isShown: true });
        vi.advanceTimersByTime(2999);
        expect(onAdvance).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(onAdvance.mock.calls).toEqual([['timer']]);
    });

    it('does not hold the show for ever if it never comes', () => {
        const onAdvance = vi.fn();
        mount({ file: photo('hung.jpg'), onAdvance, isShown: false });
        vi.advanceTimersByTime(PHOTO_LOAD_LIMIT_MS - 1);
        expect(onAdvance).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(onAdvance.mock.calls).toEqual([['image-stall']]);
    });
});

describe('a next photo that is not ready', () => {
    const waiting = () => {
        let settle = () => { };
        const promise = new Promise<void>(r => { settle = r; });
        return { settle, nextReady: () => promise };
    };

    it('keeps the slide up until it is, then moves once', async () => {
        const onAdvance = vi.fn();
        const { settle, nextReady } = waiting();
        mount({ file: photo('a.jpg'), onAdvance, nextReady });
        vi.advanceTimersByTime(7000);                    // two intervals and more
        expect(onAdvance).not.toHaveBeenCalled();
        settle();
        await vi.advanceTimersByTimeAsync(0);
        expect(onAdvance.mock.calls).toEqual([['timer']]);
    });

    it('is waited for only so long', () => {
        const onAdvance = vi.fn();
        mount({ file: photo('a.jpg'), onAdvance, nextReady: waiting().nextReady });
        vi.advanceTimersByTime(3000 + NEXT_PHOTO_WAIT_MS - 1);
        expect(onAdvance).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(onAdvance).toHaveBeenCalledTimes(1);
    });

    /** The arrow pressed, or the show paused, while it waited. */
    it.each([
        ['another slide', { file: photo('b.jpg') }],
        ['a paused show', { isPlaying: false }],
    ])('does not move %s when it comes', async (_what, change) => {
        const onAdvance = vi.fn();
        const { settle, nextReady } = waiting();
        const { rerender } = mount({ file: photo('a.jpg'), onAdvance, nextReady });
        vi.advanceTimersByTime(3500);
        rerender({ file: photo('a.jpg'), onAdvance, nextReady, ...change });
        settle();
        await vi.advanceTimersByTimeAsync(100);
        expect(onAdvance).not.toHaveBeenCalled();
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
