import { describe, it, expect } from 'vitest';
import { monthJumps, byYear, monthLabel, monthKey } from '../src/dateJump';

const at = (y: number, m: number, d = 15) => new Date(y, m, d, 12).getTime();
const f = (name: string) => ({ file: { name, path: `/lib/${name}`, type: 'image' as const } });

describe('jumping by month', () => {
    it('lists each month once, newest first, with its count and where it starts', () => {
        const list = [f('a'), f('b'), f('c'), f('d'), f('e')];
        const dates = { '/lib/a': at(2023, 6), '/lib/b': at(2024, 0), '/lib/c': at(2023, 6, 2), '/lib/d': at(2024, 0, 3), '/lib/e': at(2022, 11) };
        expect(monthJumps(list, dates)).toEqual([
            { key: '2024-01', year: 2024, month: 0, count: 2, firstPos: 1 },
            { key: '2023-07', year: 2023, month: 6, count: 2, firstPos: 0 },
            { key: '2022-12', year: 2022, month: 11, count: 1, firstPos: 4 },
        ]);
    });

    it('lands on the first of the month in the grid’s own order, not the earliest date', () => {
        // Name order: the later July photo comes first in the list, and that is where to land.
        const list = [f('a-late'), f('b-early')];
        const dates = { '/lib/a-late': at(2023, 6, 30), '/lib/b-early': at(2023, 6, 1) };
        expect(monthJumps(list, dates)[0].firstPos).toBe(0);
    });

    it('leaves out files with no date rather than filing them under 1970', () => {
        const list = [f('a'), f('b'), f('c')];
        expect(monthJumps(list, { '/lib/a': at(2020, 1), '/lib/b': 0 }).map(j => j.key)).toEqual(['2020-02']);
    });

    it('groups by year for the menu, newest year first', () => {
        const list = [f('a'), f('b'), f('c')];
        const jumps = monthJumps(list, { '/lib/a': at(2021, 2), '/lib/b': at(2021, 9), '/lib/c': at(2019, 4) });
        expect(byYear(jumps).map(y => [y.year, y.months.map(m => m.month)])).toEqual([[2021, [9, 2]], [2019, [4]]]);
    });

    it('names months in words', () => {
        expect(monthLabel(at(2019, 6))).toBe('July 2019');
        expect(monthKey(at(2019, 6))).toBe('2019-07');
    });
});
