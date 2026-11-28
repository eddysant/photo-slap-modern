/**
 * What the duplicate review's grid pre-selects, and what applying it does.
 *
 * The pairwise review asked one question per file: a burst of twelve was
 * eleven decisions, and a library of 50,000 photos is thousands of them.
 * The grid asks one question per group — here is the whole group, and the
 * file most worth keeping is already picked — so pressing Enter is the
 * common case and clicking is the exception.
 */

export interface Dims { w: number; h: number }
export interface Stat { size: number; mtimeMs: number }

/**
 * Most pixels first, then the largest file, then whichever came first.
 *
 * Pixels lead because the common near-duplicates differ there — a resized
 * copy, a messaging-app re-save, a screenshot of a photo — and a smaller copy
 * is never the one worth keeping. At equal pixels the larger file is the less
 * compressed one. The last tie goes to scan order, which is the order an exact
 * group's identical copies arrive in, so exact groups keep the file the
 * pairwise review would have offered as the keeper.
 *
 * An unknown dimension counts as zero rather than disqualifying a file, so a
 * group where nothing could be measured (videos, or headers the reader does
 * not understand) still falls through to size. A file the reader could not
 * measure in a group where the others were measured loses — a pre-pick, never
 * a decision, which is why it is shown and not applied.
 */
export function pickBest(
    files: string[],
    stats: Record<string, Stat | undefined>,
    dims: Record<string, Dims | undefined>,
): string | null {
    let best: string | null = null;
    let bestPixels = -1;
    let bestSize = -1;
    for (const file of files) {
        const d = dims[file];
        const pixels = d ? d.w * d.h : 0;
        const size = stats[file]?.size ?? 0;
        if (pixels > bestPixels || (pixels === bestPixels && size > bestSize)) {
            best = file;
            bestPixels = pixels;
            bestSize = size;
        }
    }
    return best;
}

/**
 * Splits a group by the user's selection. Order is kept, so the trash runs
 * and the history records in the order the grid shows them.
 */
export function splitGroup(files: string[], keep: ReadonlySet<string>): { kept: string[]; trash: string[] } {
    return {
        kept: files.filter(f => keep.has(f)),
        trash: files.filter(f => !keep.has(f)),
    };
}

/** Bytes a set of files takes up, counting a file that could not be stat'd as zero. */
export function bytesOf(files: string[], stats: Record<string, Stat | undefined>): number {
    return files.reduce((sum, f) => sum + (stats[f]?.size ?? 0), 0);
}

/**
 * The value in a group worth highlighting: the most pixels and the largest
 * size, so the user can see *why* the pre-pick was made. `null` when every
 * file ties — highlighting all of them says nothing.
 */
export function groupMaxima(
    files: string[],
    stats: Record<string, Stat | undefined>,
    dims: Record<string, Dims | undefined>,
): { pixels: number | null; size: number | null } {
    const pixels = files.map(f => (dims[f] ? dims[f]!.w * dims[f]!.h : 0));
    const sizes = files.map(f => stats[f]?.size ?? 0);
    const top = (xs: number[]) => {
        const max = Math.max(...xs);
        return max > 0 && xs.some(x => x !== max) ? max : null;
    };
    return { pixels: top(pixels), size: top(sizes) };
}

/**
 * Key → action while the grid is up. A pure table so the shortcut list and
 * the handler cannot disagree, and so it is testable without a DOM.
 * Digits toggle the tile with that number; 0 is the tenth.
 */
export type GridKeyAction =
    | { kind: 'apply' }
    | { kind: 'keepAll' }
    | { kind: 'skip' }
    | { kind: 'toggle'; index: number }
    | { kind: 'preview' }
    | null;

export function gridKeyAction(key: string): GridKeyAction {
    if (key === 'Enter') return { kind: 'apply' };
    if (key === 'k' || key === 'K') return { kind: 'keepAll' };
    if (key === 's' || key === 'S') return { kind: 'skip' };
    if (key === ' ') return { kind: 'preview' };
    if (/^[0-9]$/.test(key)) return { kind: 'toggle', index: key === '0' ? 9 : Number(key) - 1 };
    return null;
}
