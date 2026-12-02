/**
 * Reviewing similar photos a page of groups at a time.
 *
 * The grid review asks one question per group, which is the right size for a
 * hard call and the wrong size for a library: a Normal scan of 50,000 photos
 * finds thousands of groups, nearly all of them a burst or a resave where the
 * pre-pick (dedupeBest.ts) is already the answer. Here a page of groups is on
 * screen at once, each with its best photo already kept, and one Apply acts
 * on the whole page; the user only touches the rows they disagree with.
 *
 * Everything here is pure, so the rules — a row can never end up with nothing
 * kept, a file that changed since the scan is never trashed — are tested
 * without a DOM.
 */

export interface Stat { size: number; mtimeMs: number }

/** What the user wants done with one group. */
export interface BulkRow {
    files: string[];
    /** Files to keep when the row is applied. Never empty. */
    keep: ReadonlySet<string>;
    /** `pick` trashes everything not kept; `keepAll` and `skip` trash nothing. */
    mode: 'pick' | 'keepAll' | 'skip';
}

export const BULK_PAGE_SIZE = 8;

export const pageCount = (total: number, size = BULK_PAGE_SIZE) => Math.max(1, Math.ceil(total / size));

export function pageSlice<T>(items: readonly T[], page: number, size = BULK_PAGE_SIZE): T[] {
    return items.slice(page * size, page * size + size);
}

/** A row as the scan leaves it: the pre-pick kept, everything else marked for the Trash. */
export function initialRow(files: string[], best: string | null): BulkRow {
    return { files, keep: new Set([best ?? files[0]]), mode: 'pick' };
}

/**
 * Click a photo: keep it if it was going, send it if it was kept.
 *
 * The last kept photo of a row cannot be sent — a duplicate review that
 * trashes a whole group has removed the photo, not a duplicate of it — so
 * that click does nothing. Clicking a row that was set to keep all or skip
 * puts it back into picking, starting from just the photo clicked: someone
 * who clicks one photo of a kept-all row means "actually, this one".
 */
export function toggleInRow(row: BulkRow, path: string): BulkRow {
    if (!row.files.includes(path)) return row;
    if (row.mode !== 'pick') return { ...row, mode: 'pick', keep: new Set([path]) };
    const keep = new Set(row.keep);
    if (keep.has(path)) {
        if (keep.size === 1) return row;
        keep.delete(path);
    } else {
        keep.add(path);
    }
    return { ...row, keep };
}

export const setRowMode = (row: BulkRow, mode: BulkRow['mode']): BulkRow =>
    (row.mode === mode ? { ...row, mode: 'pick' } : { ...row, mode });

/** What applying a row does. */
export type RowDecision =
    | { kind: 'trash'; keep: string[]; trash: string[] }
    | { kind: 'keepAll'; files: string[] }
    | { kind: 'skip'; files: string[] };

export function rowDecision(row: BulkRow): RowDecision {
    if (row.mode === 'keepAll') return { kind: 'keepAll', files: row.files };
    if (row.mode === 'skip') return { kind: 'skip', files: row.files };
    const keep = row.files.filter(f => row.keep.has(f));
    const trash = row.files.filter(f => !row.keep.has(f));
    // A pick that keeps everything is a keep-all, and is remembered as one.
    if (trash.length === 0) return { kind: 'keepAll', files: row.files };
    return { kind: 'trash', keep, trash };
}

/** How much a page will send to the Trash, for the Apply button. */
export function pageTotals(rows: readonly BulkRow[], stats: Record<string, Stat | undefined>) {
    let files = 0;
    let bytes = 0;
    let groups = 0;
    for (const row of rows) {
        const d = rowDecision(row);
        if (d.kind !== 'trash') continue;
        groups++;
        files += d.trash.length;
        for (const f of d.trash) bytes += stats[f]?.size ?? 0;
    }
    return { files, bytes, groups };
}

/**
 * The trash decisions as they still stand against the disk now. The photos
 * were compared when the scan ran, and the user compared them since:
 *
 * - **At least one kept photo must still be the one that was compared.**
 *   If every keeper has changed or gone, trashing the rest could leave the
 *   user with no copy of the photo at all; the row is dropped.
 * - **A photo is trashed only if it is the file that was compared.** One
 *   whose size or mtime moved has been edited since, and may no longer be
 *   a lesser copy of anything.
 *
 * A file the stat could not answer for counts as changed: the default for
 * not knowing is to leave it alone.
 */
export function confirmTrash(
    decisions: readonly Extract<RowDecision, { kind: 'trash' }>[],
    atScan: Record<string, Stat | undefined>,
    now: Record<string, Stat | undefined>,
): { confirmed: Extract<RowDecision, { kind: 'trash' }>[]; leftAlone: number } {
    const same = (p: string) => {
        const a = atScan[p];
        const b = now[p];
        return !!a && !!b && a.size === b.size && a.mtimeMs === b.mtimeMs;
    };
    const confirmed: Extract<RowDecision, { kind: 'trash' }>[] = [];
    let leftAlone = 0;
    for (const d of decisions) {
        if (!d.keep.some(same)) {
            leftAlone += d.trash.length;
            continue;
        }
        const trash = d.trash.filter(same);
        leftAlone += d.trash.length - trash.length;
        if (trash.length > 0) confirmed.push({ ...d, trash });
    }
    return { confirmed, leftAlone };
}

/**
 * Keys in the page view. The grid review's keys, extended by a row: Up and
 * Down choose the row the other keys act on, and digits toggle photos in
 * that row by their position in it (0 is the tenth). A pure table, so the
 * hint line and the handler cannot disagree and it is testable without a DOM.
 */
export type BulkKeyAction =
    | { kind: 'apply' }
    | { kind: 'focus'; delta: number }
    | { kind: 'toggle'; index: number }
    | { kind: 'keepAll' }
    | { kind: 'skip' }
    | { kind: 'preview' }
    | null;

export function bulkKeyAction(key: string): BulkKeyAction {
    if (key === 'Enter') return { kind: 'apply' };
    if (key === 'ArrowDown') return { kind: 'focus', delta: 1 };
    if (key === 'ArrowUp') return { kind: 'focus', delta: -1 };
    if (key === 'k' || key === 'K') return { kind: 'keepAll' };
    if (key === 's' || key === 'S') return { kind: 'skip' };
    if (key === ' ') return { kind: 'preview' };
    if (/^[0-9]$/.test(key)) return { kind: 'toggle', index: key === '0' ? 9 : Number(key) - 1 };
    return null;
}
