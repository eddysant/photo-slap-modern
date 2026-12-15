// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RESUME_WRITE_DELAY_MS, useResumePositions } from '../src/hooks/useResumePositions';

let store: Record<string, unknown>;
let writes: Record<string, number>[];
let releaseLoad: () => void;

beforeEach(() => {
    vi.useFakeTimers();
    store = { resumePositions: { '/other': 7 } };
    writes = [];
    const gate = new Promise<void>(resolve => { releaseLoad = resolve; });
    (globalThis as any).window.api = {
        getStore: vi.fn(async (key: string) => { await gate; return store[key]; }),
        setStore: vi.fn((key: string, value: Record<string, number>) => {
            if (key === 'resumePositions') writes.push(value);
            store[key] = value;
        }),
    };
});

afterEach(() => { cleanup(); vi.useRealTimers(); });

const loaded = async () => { releaseLoad(); await act(async () => { await Promise.resolve(); }); };

describe('resume positions', () => {
    /**
     * Written 500ms after every slide, as it used to be, this rewrote the
     * whole settings file every three seconds for as long as the show ran.
     */
    it('writes at most once a minute while the show runs', async () => {
        const { result } = renderHook(() => useResumePositions());
        await loaded();
        for (let i = 0; i < 60; i++) { // three minutes of 3s slides
            await act(async () => { result.current.record('/lib', i); await Promise.resolve(); });
            act(() => { vi.advanceTimersByTime(3000); });
        }
        expect(writes.length).toBeGreaterThanOrEqual(2);
        expect(writes.length).toBeLessThanOrEqual(3);
    });

    it('answers with the newest position before it is written', async () => {
        const { result } = renderHook(() => useResumePositions());
        await loaded();
        await act(async () => { result.current.record('/lib', 12); });
        expect(writes).toHaveLength(0);
        await expect(result.current.positionFor('/lib')).resolves.toBe(12);
        await expect(result.current.positionFor('/other')).resolves.toBe(7);
    });

    it('does not lose another folder set to a position recorded before the load', async () => {
        const { result } = renderHook(() => useResumePositions());
        result.current.record('/lib', 3);
        await loaded();
        act(() => { vi.advanceTimersByTime(RESUME_WRITE_DELAY_MS); });
        expect(writes[writes.length - 1]).toEqual({ '/other': 7, '/lib': 3 });
    });

    it('writes what is waiting when the window goes away, and on unmount', async () => {
        const { result, unmount } = renderHook(() => useResumePositions());
        await loaded();
        await act(async () => { result.current.record('/lib', 4); await Promise.resolve(); });
        act(() => { window.dispatchEvent(new Event('beforeunload')); });
        expect(writes).toEqual([{ '/other': 7, '/lib': 4 }]);
        await act(async () => { result.current.record('/lib', 5); await Promise.resolve(); });
        unmount();
        expect(writes[writes.length - 1]).toEqual({ '/other': 7, '/lib': 5 });
    });

    it('does not write a position that has not changed', async () => {
        const { result } = renderHook(() => useResumePositions());
        await loaded();
        await act(async () => { result.current.record('/other', 7); await Promise.resolve(); });
        act(() => { vi.advanceTimersByTime(RESUME_WRITE_DELAY_MS * 2); });
        expect(writes).toHaveLength(0);
    });
});
