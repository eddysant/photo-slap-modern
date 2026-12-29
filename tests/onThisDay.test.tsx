// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { anniversary, anniversaryLabel, dayKey, fromThisDay } from '../src/onThisDay';
import { useToday } from '../src/hooks/useToday';
import { makeShuffleHistoryKey } from '../src/shuffleHistory';

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h);
const taken = (y: number, m: number, d: number, h = 12) => at(y, m, d, h).getTime();

describe('which photos are from this day', () => {
    const now = at(2026, 12, 28, 9);

    it('takes three days either side, in any earlier year, at any hour', () => {
        expect(anniversary(taken(2025, 12, 28, 23), now)).toEqual({ years: 1, daysOff: 0 });
        expect(anniversary(taken(2010, 12, 25, 0), now)).toEqual({ years: 16, daysOff: 3 });
        expect(anniversary(taken(2010, 12, 31, 23), now)).toEqual({ years: 16, daysOff: 3 });
        expect(anniversary(taken(2010, 12, 24, 23), now)).toBeNull();
        expect(anniversary(taken(2011, 1, 1, 0), now)).toBeNull();
    });

    it('leaves out this year, the future, and what has no date', () => {
        for (const ms of [now.getTime(), taken(2026, 12, 26), taken(2027, 12, 28), 0, undefined]) {
            expect(anniversary(ms, now)).toBeNull();
        }
    });

    it('goes over the new year both ways', () => {
        expect(anniversary(taken(2020, 12, 31), at(2027, 1, 1))).toEqual({ years: 6, daysOff: 1 });
        expect(anniversary(taken(2021, 1, 2), at(2026, 12, 31))).toEqual({ years: 6, daysOff: 2 });
        // Last week is not last year.
        expect(anniversary(taken(2026, 12, 30), at(2027, 1, 1))).toBeNull();
    });

    it('has a leap day in years without one, over many years', () => {
        expect(anniversary(taken(2024, 2, 29), at(2026, 3, 1))).toEqual({ years: 2, daysOff: 1 });
        expect(anniversary(taken(2023, 3, 1), at(2028, 2, 29))).toEqual({ years: 5, daysOff: 0 });
        for (let y = 1971; y < 2026; y++) expect(anniversary(taken(y, 12, 28, 0), at(2026, 12, 28, 23))).toEqual({ years: 2026 - y, daysOff: 0 });
    });

    it('says how long ago', () => {
        expect(anniversaryLabel(taken(2025, 12, 28), now)).toBe('1 year ago today');
        expect(anniversaryLabel(taken(2015, 12, 27), now)).toBe('11 years ago this week');
        expect(anniversaryLabel(taken(2015, 6, 27), now)).toBeNull();
    });

    it('narrows a list', () => {
        const files = [{ path: 'a' }, { path: 'b' }, { path: 'c' }];
        expect(fromThisDay(files, { a: taken(2024, 12, 28), b: taken(2024, 7, 1) }, now)).toEqual([{ path: 'a' }]);
    });
});

describe('the day', () => {
    afterEach(() => { vi.useRealTimers(); });

    it('changes at midnight, and is null when nobody wants it', () => {
        vi.useFakeTimers({ now: at(2026, 12, 28, 23) });
        const hook = renderHook(({ on }) => useToday(on), { initialProps: { on: true } });
        expect(hook.result.current).toBe(dayKey(at(2026, 12, 28)));
        act(() => { vi.advanceTimersByTime(61 * 60_000); });
        expect(hook.result.current).toBe(dayKey(at(2026, 12, 29)));
        hook.rerender({ on: false });
        expect(hook.result.current).toBeNull();
    });

    it('keeps its shuffle history apart from the library\'s', () => {
        expect(makeShuffleHistoryKey(['/a'], 'both', true)).not.toBe(makeShuffleHistoryKey(['/a'], 'both'));
    });
});
