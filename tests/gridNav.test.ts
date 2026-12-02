import { describe, it, expect } from 'vitest';
import { moveSelection, GRID_SIZES } from '../src/gridNav';

// 10 files in 4 columns:
//  0  1  2  3
//  4  5  6  7
//  8  9
describe('moveSelection', () => {
    const move = (i: number, key: string) => moveSelection(i, key, 4, 10);

    it('reads left to right, wrapping across rows', () => {
        expect(move(3, 'ArrowRight')).toBe(4);
        expect(move(4, 'ArrowLeft')).toBe(3);
    });

    it('stops at the ends of the library', () => {
        expect(move(9, 'ArrowRight')).toBe(9);
        expect(move(0, 'ArrowLeft')).toBe(0);
    });

    it('keeps the column going up and down', () => {
        expect(move(1, 'ArrowDown')).toBe(5);
        expect(move(5, 'ArrowUp')).toBe(1);
    });

    it('stays put rather than wrapping off the top or bottom', () => {
        expect(move(2, 'ArrowUp')).toBe(2);
        expect(move(8, 'ArrowDown')).toBe(8);
        // nothing below 6 in a short last row: stay, do not jump to 9
        expect(move(6, 'ArrowDown')).toBe(6);
    });

    it('goes to the ends with Home and End', () => {
        expect(move(5, 'Home')).toBe(0);
        expect(move(5, 'End')).toBe(9);
    });

    it('moves a screenful with Page Up and Page Down, clamped', () => {
        expect(moveSelection(1, 'PageDown', 4, 100, 3)).toBe(13);
        expect(moveSelection(1, 'PageUp', 4, 100, 3)).toBe(0);
        expect(moveSelection(98, 'PageDown', 4, 100, 3)).toBe(99);
    });

    it('starts from a sane place if the highlight is past a list that shrank', () => {
        expect(move(50, 'ArrowLeft')).toBe(8);
    });

    it('ignores other keys, and an empty grid', () => {
        expect(move(1, 'x')).toBeNull();
        expect(moveSelection(0, 'ArrowRight', 4, 0)).toBeNull();
    });
});

describe('GRID_SIZES', () => {
    it('grows from small to large', () => {
        expect(GRID_SIZES.small).toBeLessThan(GRID_SIZES.medium);
        expect(GRID_SIZES.medium).toBeLessThan(GRID_SIZES.large);
    });

    it('keeps medium at the size the grid has always used', () => {
        expect(GRID_SIZES.medium).toBe(150);
    });
});
