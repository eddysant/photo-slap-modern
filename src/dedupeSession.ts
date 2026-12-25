/**
 * A similar or exact review put down half-way, to be picked up again without
 * another scan: the groups still to go through, and the picks made on the page
 * that was open.
 *
 * Only what is *left* is kept, so the file shrinks as the review goes on, and
 * coming back starts at its first group. Everything already answered is in the
 * Trash or in the review's history (`dedupeHistory.ts`).
 */
import type { BulkRow } from './bulkReview';
import { type DedupeHistory, type FileStat, undecidedFrom } from './dedupeHistory';

export const SESSION_VERSION = 1;

export type SessionStep = 'exactSummary' | 'bulk' | 'review';

/** One row of the page that was open, with nothing kept as a set. */
export interface SavedRow { files: string[]; keep: string[]; mode: BulkRow['mode'] }

export interface DedupeSession {
    version: typeof SESSION_VERSION;
    /** Epoch ms. */
    savedAt: number;
    roots: string[];
    /** Where the strictness slider was. */
    strictness: number;
    step: SessionStep;
    type: 'exact' | 'similar';
    /** How many groups the scan found to review, and which of them these start from. */
    total: number;
    groups: string[][];
    /** Every file in `groups` as the scan saw it. A photo changed since is not the one that was compared. */
    stats: Record<string, FileStat>;
    /** The open page's rows, in the order of `groups`; the one group's when they are taken one at a time. */
    rows: SavedRow[];
    preferFolder: string | null;
    freedBytes: number;
    trashedCount: number;
}

export const saveRow = (row: BulkRow): SavedRow => ({ files: row.files, keep: [...row.keep], mode: row.mode });

const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every(v => typeof v === 'string');
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** The session in a file read back from disk, or null if it is not one. */
export function loadSession(raw: unknown): DedupeSession | null {
    if (!raw || typeof raw !== 'object') return null;
    const s = raw as Partial<DedupeSession>;
    if (s.version !== SESSION_VERSION || !isStrings(s.roots) || s.roots.length === 0) return null;
    if (!['exactSummary', 'bulk', 'review'].includes(s.step as string) || !['exact', 'similar'].includes(s.type as string)) return null;
    if (!Array.isArray(s.groups) || s.groups.length === 0 || !s.groups.every(isStrings)) return null;
    if (!s.stats || typeof s.stats !== 'object' || !Array.isArray(s.rows)) return null;
    if (![s.savedAt, s.strictness, s.total, s.freedBytes, s.trashedCount].every(isCount)) return null;
    if (!s.rows.every(r => r && isStrings(r.files) && isStrings(r.keep) && ['pick', 'keepAll', 'skip'].includes(r.mode))) return null;
    return { ...s, preferFolder: typeof s.preferFolder === 'string' ? s.preferFolder : null } as DedupeSession;
}

export interface Resumed {
    groups: string[][];
    /** The first page's rows as they were left; undefined for one that has to be picked afresh. */
    rows: (BulkRow | undefined)[];
}

/**
 * What of a session still stands. A file that has gone, or is not the one the
 * scan compared, is left out of its group; a group with nothing left to choose
 * between goes, and so does one a later scan has had an answer for. Picks are
 * put back only on a group that is just as it was.
 */
export function resumeSession(session: DedupeSession, now: Record<string, FileStat>, history: DedupeHistory): Resumed {
    const same = (path: string) => {
        const [then, is] = [session.stats[path], now[path]];
        return !!then && !!is && then.size === is.size && then.mtimeMs === is.mtimeMs;
    };
    const groups: string[][] = [];
    const rows: (BulkRow | undefined)[] = [];
    session.groups.forEach((files, i) => {
        const still = files.filter(same);
        const open = still.length > 1 ? undecidedFrom(still, history, now) : null;
        if (!open) return;
        const saved = session.rows[i];
        const untouched = !!saved && open.length === saved.files.length && open.every((f, k) => f === saved.files[k]);
        groups.push(open);
        rows.push(untouched ? { files: open, keep: new Set(saved.keep.filter(f => open.includes(f))), mode: saved.mode } : undefined);
    });
    return { groups, rows };
}

/** "312 of 4,200 groups left" — what the finder offers to carry on with. */
export function describeSession(session: DedupeSession): string {
    const left = session.groups.length;
    const groups = `group${session.total === 1 ? '' : 's'}`;
    return left < session.total
        ? `${left.toLocaleString()} of ${session.total.toLocaleString()} ${groups} left`
        : `${session.total.toLocaleString()} ${groups} to go through`;
}
