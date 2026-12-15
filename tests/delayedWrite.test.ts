import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDelayedWrite } from '../src/delayedWrite';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('createDelayedWrite', () => {
    /** The shape that matters: a stream of requests must not hold the write off forever. */
    it('lands a fixed time after the first request, however many follow', () => {
        const write = vi.fn();
        const w = createDelayedWrite(write, 1000);
        for (let t = 0; t < 1000; t += 100) { w.request(); vi.advanceTimersByTime(100); }
        expect(write).toHaveBeenCalledTimes(1);
    });

    it('writes nothing until asked, and once per batch', () => {
        const write = vi.fn();
        const w = createDelayedWrite(write, 1000);
        vi.advanceTimersByTime(5000);
        expect(write).not.toHaveBeenCalled();
        w.request(); w.request();
        vi.advanceTimersByTime(1000);
        w.request();
        vi.advanceTimersByTime(1000);
        expect(write).toHaveBeenCalledTimes(2);
    });

    it('flushes only what is waiting', () => {
        const write = vi.fn();
        const w = createDelayedWrite(write, 1000);
        w.flush();
        expect(write).not.toHaveBeenCalled();
        w.request();
        expect(w.pending).toBe(true);
        w.flush();
        expect(write).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(5000);
        expect(write).toHaveBeenCalledTimes(1);
    });

    it('drops what is waiting on cancel', () => {
        const write = vi.fn();
        const w = createDelayedWrite(write, 1000);
        w.request();
        w.cancel();
        vi.advanceTimersByTime(5000);
        expect(write).not.toHaveBeenCalled();
    });
});
