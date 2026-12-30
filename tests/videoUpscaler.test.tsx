// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoUpscaler } from '../src/components/VideoUpscaler';
import { useVideoUpscaling } from '../src/hooks/useVideoUpscaling';

const gpu = vi.hoisted(() => ({
    isThere: true,
    draw: vi.fn((): boolean => true),
    /** What a browser does when a context is let go of: says that it was lost. */
    dispose: vi.fn(),
}));
vi.mock('../src/videoScaler', () => ({
    createVideoScaler: (canvas: HTMLCanvasElement) => gpu.isThere ? {
        draw: gpu.draw,
        dispose: () => { gpu.dispose(); canvas.dispatchEvent(new Event('webglcontextlost')); },
    } : null,
}));

let onVideoFrame: ((now: number) => void) | null;
let resize: () => void;
let room = 1000;
let ready = 4;
const onFailed = vi.fn();
const onKeptUp = vi.fn();
const onShown = vi.fn();
const onGone = vi.fn();
const canvas = () => document.querySelector('canvas');

beforeEach(() => {
    gpu.isThere = true;
    gpu.draw.mockReset().mockReturnValue(true);
    gpu.dispose.mockReset();
    onFailed.mockReset();
    onKeptUp.mockReset();
    onShown.mockReset();
    onGone.mockReset();
    onVideoFrame = null;
    room = 1000;
    ready = 4;
    let total = 0;
    const video = HTMLVideoElement.prototype;
    Object.assign(video, {
        requestVideoFrameCallback: (cb: (now: number) => void) => { onVideoFrame = cb; return 1; },
        cancelVideoFrameCallback: () => { onVideoFrame = null; },
        getVideoPlaybackQuality: () => ({ totalVideoFrames: total++ }),
    });
    vi.spyOn(video, 'videoWidth', 'get').mockReturnValue(320);
    vi.spyOn(video, 'videoHeight', 'get').mockReturnValue(240);
    vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockImplementation(() => ready);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => room);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => room);
    vi.stubGlobal('ResizeObserver', class {
        constructor(cb: () => void) { resize = cb; }
        observe() {}
        disconnect() {}
    });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const mount = () => render(
    <div><video className="media-element" /><VideoUpscaler path="/a.mp4" onShown={onShown} onGone={onGone} onFailed={onFailed} onKeptUp={onKeptUp} /></div>);
const frame = (now: number) => act(() => onVideoFrame?.(now));

describe('VideoUpscaler', () => {
    it('draws each frame at the size it fills the window', () => {
        mount();
        frame(0);
        expect(gpu.draw).toHaveBeenLastCalledWith(expect.any(HTMLVideoElement), 1000, 750);
        expect(canvas()).not.toBeNull();
    });
    it('shows nothing until something is drawn', () => {
        gpu.draw.mockReturnValue(false);
        mount();
        frame(0);
        expect(canvas()).toBeNull();
        gpu.draw.mockReturnValue(true);
        frame(40);
        expect(canvas()).not.toBeNull();
    });
    it('draws a frame that arrives mid-seek, when the video says it has none', () => {
        mount();
        frame(0);
        gpu.draw.mockClear();
        ready = 1;
        frame(40);
        expect(gpu.draw).toHaveBeenCalledTimes(1);
    });
    it('goes away in a small window without calling it a failure, and comes back', () => {
        mount();
        frame(0);
        room = 400;
        act(() => resize());
        expect(canvas()).toBeNull();
        expect(gpu.dispose).toHaveBeenCalledTimes(1);
        room = 1000;
        act(() => resize());
        expect(canvas()).not.toBeNull();
        expect(onFailed).not.toHaveBeenCalled();
    });
    it('says when the enlarged picture is up, and when it is not', () => {
        gpu.draw.mockReturnValue(false);
        const { unmount } = mount();
        frame(0);
        expect(onShown).not.toHaveBeenCalled();
        gpu.draw.mockReturnValue(true);
        frame(40);
        frame(80);
        expect(onShown.mock.calls).toEqual([['/a.mp4']]);
        room = 400;
        act(() => resize());
        expect(onGone.mock.calls).toEqual([['/a.mp4']]);
        room = 1000;
        act(() => resize());
        act(() => { canvas()!.dispatchEvent(new Event('webglcontextlost')); });
        expect(onShown).toHaveBeenCalledTimes(2);
        expect(onGone).toHaveBeenCalledTimes(2);
        unmount(); // nothing was up any more
        expect(onGone).toHaveBeenCalledTimes(2);
    });
    it('gives up once, leaving the video, when the GPU is taken away', () => {
        mount();
        frame(0);
        act(() => { canvas()!.dispatchEvent(new Event('webglcontextlost')); });
        frame(40);
        expect(canvas()).toBeNull();
        expect(document.querySelector('video')).not.toBeNull();
        expect(onFailed).toHaveBeenCalledTimes(1);
    });
    it('gives up when there is no GPU, and when it falls behind', () => {
        gpu.isThere = false;
        mount();
        expect(onFailed).toHaveBeenCalledTimes(1);
        cleanup();
        gpu.isThere = true;
        mount();
        let total = 0;
        HTMLVideoElement.prototype.getVideoPlaybackQuality = () => ({ totalVideoFrames: total += 6 }) as VideoPlaybackQuality;
        for (let i = 0; i < 40; i++) frame(i * 200); // five a second of a thirty
        expect(onFailed).toHaveBeenCalledTimes(2);
        expect(onKeptUp).not.toHaveBeenCalled();
    });
    it('says so when it has kept up, and lets go of the GPU at the end', () => {
        const { unmount } = mount();
        for (let i = 0; i < 200; i++) frame(i * 33);
        expect(onKeptUp).toHaveBeenCalledTimes(1);
        unmount();
        expect(gpu.dispose).toHaveBeenCalledTimes(1);
        expect(onFailed).not.toHaveBeenCalled();
    });
});

describe('useVideoUpscaling', () => {
    const onUnavailable = vi.fn();
    const mountHook = () => renderHook(({ enabled }) => useVideoUpscaling(enabled, onUnavailable), { initialProps: { enabled: true } });
    beforeEach(() => onUnavailable.mockReset());

    it('stops after two failures in a row, says so once, and tries again when switched back on', () => {
        const { result, rerender } = mountHook();
        act(() => result.current.onFailed());
        expect(result.current.isOn).toBe(true);
        act(() => result.current.onFailed());
        expect(result.current.isOn).toBe(false);
        expect(onUnavailable).toHaveBeenCalledTimes(1);
        rerender({ enabled: false });
        rerender({ enabled: true });
        expect(result.current.isOn).toBe(true);
        act(() => result.current.onFailed());
        expect(result.current.isOn).toBe(true);
    });
    it('forgives one that a good clip followed', () => {
        const { result } = mountHook();
        act(() => result.current.onFailed());
        act(() => result.current.onKeptUp());
        act(() => result.current.onFailed());
        expect(result.current.isOn).toBe(true);
    });
    it('keeps the callbacks it hands out', () => {
        const { result, rerender } = mountHook();
        const before = result.current;
        rerender({ enabled: true });
        expect(result.current.onFailed).toBe(before.onFailed);
        expect(result.current.onKeptUp).toBe(before.onKeptUp);
    });
});
