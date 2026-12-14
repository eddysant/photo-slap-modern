// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { folderWaitMessage, planOpen, useFolderWait } from '../src/hooks/useFolderWait';

type State = 'present' | 'missing' | 'unavailable';
let states: Record<string, State>;
let asks: number;

beforeEach(() => {
    vi.useFakeTimers();
    states = {};
    asks = 0;
    (globalThis as any).window.api = {
        folderStates: vi.fn(async (dirs: string[]) => {
            asks++;
            return Object.fromEntries(dirs.map(d => [d, states[d] ?? 'missing']));
        }),
    };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('planOpen', () => {
    it('opens what is there, drops what was deleted, and waits for any drive not connected', () => {
        expect(planOpen(['/a'], { '/a': 'present' })).toEqual({ kind: 'open', dirs: ['/a'] });
        expect(planOpen(['/a', '/b'], { '/a': 'present', '/b': 'missing' })).toEqual({ kind: 'open', dirs: ['/a'] });
        expect(planOpen(['/a', '/b'], { '/a': 'present', '/b': 'unavailable' })).toEqual({ kind: 'wait', waitingFor: ['/b'] });
        expect(planOpen(['/a'], { '/a': 'missing' })).toEqual({ kind: 'gone' });
        expect(planOpen(['/a'], {})).toEqual({ kind: 'gone' });
    });
});

describe('folderWaitMessage', () => {
    it('names the folder and its drive, without repeating a drive opened at its root', () => {
        expect(folderWaitMessage(['/Volumes/Drive/Photos'])).toMatch(/^“Photos” is on the drive “Drive”, which isn't connected\. It will open by itself/);
        expect(folderWaitMessage(['/Volumes/Drive'])).toMatch(/^The drive “Drive” isn't connected\./);
        expect(folderWaitMessage(['/mnt/x/Photos'])).toMatch(/^“Photos” is on a drive that isn't connected\./);
        expect(folderWaitMessage(['/Volumes/A/x', '/Volumes/B/y'])).toMatch(/^2 of the folders/);
    });
});

describe('useFolderWait', () => {
    const start = (hook: { result: { current: ReturnType<typeof useFolderWait> } }, dirs: string[]) => {
        const opened = vi.fn();
        const gone = vi.fn();
        act(() => hook.result.current.openWhenReady(dirs, opened, gone));
        return { opened, gone };
    };

    it('a folder that is there opens at once, with nothing waited for', async () => {
        states['/Volumes/D/P'] = 'present';
        const hook = renderHook(() => useFolderWait(2000));
        const { opened, gone } = start(hook, ['/Volumes/D/P']);
        await flush();
        expect(opened).toHaveBeenCalledWith(['/Volumes/D/P']);
        expect(gone).not.toHaveBeenCalled();
        expect(hook.result.current.waitingFor).toBeNull();
    });

    it('a folder whose drive is not connected is waited for, and opens when the drive mounts', async () => {
        states['/Volumes/D/P'] = 'unavailable';
        const hook = renderHook(() => useFolderWait(2000));
        const { opened, gone } = start(hook, ['/Volumes/D/P']);
        await flush();
        expect(hook.result.current.waitingFor).toEqual(['/Volumes/D/P']);
        await tick(6000);
        expect(opened).not.toHaveBeenCalled();
        expect(asks).toBe(4);
        states['/Volumes/D/P'] = 'present';
        await tick(2000);
        expect(opened).toHaveBeenCalledWith(['/Volumes/D/P']);
        expect(hook.result.current.waitingFor).toBeNull();
        await tick(10000);
        expect(asks).toBe(5); // and stops asking
        expect(gone).not.toHaveBeenCalled();
    });

    it('a deleted folder is reported gone, not waited for', async () => {
        const hook = renderHook(() => useFolderWait(2000));
        const { opened, gone } = start(hook, ['/Users/me/gone']);
        await flush();
        expect(gone).toHaveBeenCalled();
        expect(opened).not.toHaveBeenCalled();
        expect(hook.result.current.waitingFor).toBeNull();
    });

    it('cancel stops the wait for good', async () => {
        states['/Volumes/D/P'] = 'unavailable';
        const hook = renderHook(() => useFolderWait(2000));
        const { opened } = start(hook, ['/Volumes/D/P']);
        await flush();
        act(() => hook.result.current.cancel());
        expect(hook.result.current.waitingFor).toBeNull();
        states['/Volumes/D/P'] = 'present';
        await tick(10000);
        expect(opened).not.toHaveBeenCalled();
        expect(asks).toBe(1);
    });

    it('a second open replaces the first wait rather than running beside it', async () => {
        states['/Volumes/D/P'] = 'unavailable';
        states['/Users/me/Other'] = 'present';
        const hook = renderHook(() => useFolderWait(2000));
        const first = start(hook, ['/Volumes/D/P']);
        await flush();
        const second = start(hook, ['/Users/me/Other']);
        await flush();
        expect(second.opened).toHaveBeenCalledWith(['/Users/me/Other']);
        states['/Volumes/D/P'] = 'present';
        await tick(10000);
        expect(first.opened).not.toHaveBeenCalled();
    });

    it('an answer arriving after a cancel is discarded', async () => {
        states['/Volumes/D/P'] = 'present';
        let release!: () => void;
        (window.api.folderStates as any).mockImplementationOnce((dirs: string[]) =>
            new Promise(r => { release = () => r(Object.fromEntries(dirs.map(d => [d, 'present']))); }));
        const hook = renderHook(() => useFolderWait(2000));
        const { opened } = start(hook, ['/Volumes/D/P']);
        act(() => hook.result.current.cancel());
        release();
        await flush();
        expect(opened).not.toHaveBeenCalled();
    });

    it('unmounting stops the polling', async () => {
        states['/Volumes/D/P'] = 'unavailable';
        const hook = renderHook(() => useFolderWait(2000));
        start(hook, ['/Volumes/D/P']);
        await flush();
        hook.unmount();
        await tick(10000);
        expect(asks).toBe(1);
    });

    it('keeps its identity while waiting, so callers do not churn', async () => {
        states['/Volumes/D/P'] = 'unavailable';
        const hook = renderHook(() => useFolderWait(2000));
        start(hook, ['/Volumes/D/P']);
        await flush();
        const before = hook.result.current;
        await tick(6000);
        expect(hook.result.current).toBe(before);
    });
});
