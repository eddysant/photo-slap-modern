/**
 * Arrow keys in the thumbnail grid: where the highlight goes next.
 *
 * Pure, because the grid is virtualised and its column count changes with
 * the window and the thumbnail size — the movement has to be right for any
 * of them, and that is a table of cases, not something to eyeball.
 *
 * Left and Right run through the library in order, wrapping across rows the
 * way reading does. Up and Down keep the column, and stop at the edge rather
 * than wrapping: Down from the last row is "there is nothing below", and
 * jumping to the top would lose the user's place. Home and End go to the ends
 * of the library; PageUp and PageDown move by a screenful of rows.
 */
export function moveSelection(
    index: number,
    key: string,
    cols: number,
    count: number,
    rowsPerPage = 4,
): number | null {
    if (count === 0 || cols < 1) return null;
    const clamp = (i: number) => Math.max(0, Math.min(count - 1, i));
    const at = clamp(index);
    switch (key) {
        case 'ArrowRight': return clamp(at + 1);
        case 'ArrowLeft': return clamp(at - 1);
        case 'ArrowDown': return at + cols < count ? at + cols : at;
        case 'ArrowUp': return at - cols >= 0 ? at - cols : at;
        case 'PageDown': return clamp(at + cols * rowsPerPage);
        case 'PageUp': return clamp(at - cols * rowsPerPage);
        case 'Home': return 0;
        case 'End': return count - 1;
        default: return null;
    }
}

/** The thumbnail sizes on offer, as the smallest a cell may be. */
export const GRID_SIZES = { small: 110, medium: 150, large: 230 } as const;
export type GridSize = keyof typeof GRID_SIZES;
