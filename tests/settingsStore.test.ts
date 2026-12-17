import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCoalescedStore } from '../electron/settingsStore';

let data: Record<string, unknown>;
let writes: number;
const backing = () => ({
    get: (key: string) => data[key],
    set: (values: Record<string, unknown>) => { writes++; Object.assign(data, values); },
    delete: (key: string) => { writes++; delete data[key]; },
});

beforeEach(() => { vi.useFakeTimers(); data = { a: 1 }; writes = 0; });
afterEach(() => { vi.useRealTimers(); });

describe('createCoalescedStore', () => {
    /** A preset sets seventeen settings; each was a rewrite of the whole file. */
    it('writes a run of settings once', () => {
        const store = createCoalescedStore(backing(), 250);
        for (let i = 0; i < 17; i++) store.set(`k${i}`, i);
        expect(writes).toBe(0);
        vi.advanceTimersByTime(250);
        expect(writes).toBe(1);
        expect(data.k16).toBe(16);
    });

    it('answers a read with what was set, before it is written', () => {
        const store = createCoalescedStore(backing(), 250);
        store.set('a', 2);
        expect(store.get('a')).toBe(2);
        expect(data.a).toBe(1);
        expect(store.get('missing')).toBeUndefined();
    });

    it('keeps the last of several values for one key', () => {
        const store = createCoalescedStore(backing(), 250);
        for (let v = 0; v <= 1; v += 0.01) store.set('volume', v);
        store.set('volume', 0.5);
        vi.advanceTimersByTime(250);
        expect(writes).toBe(1);
        expect(data.volume).toBe(0.5);
    });

    it('writes at once from the moment the app is quitting', () => {
        const store = createCoalescedStore(backing(), 250);
        store.set('a', 2);
        store.close();
        expect(data.a).toBe(2);
        store.set('history', ['x']); // a renderer flush arriving on the way out
        expect(data.history).toEqual(['x']);
    });

    it('clears a key set to undefined rather than refusing the batch', () => {
        const store = createCoalescedStore(backing(), 250);
        store.set('a', undefined);
        store.set('b', 3);
        vi.advanceTimersByTime(250);
        expect('a' in data).toBe(false);
        expect(data.b).toBe(3);
    });
});
