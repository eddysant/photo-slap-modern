/**
 * Taking back a quick-move.
 *
 * `1`–`3` file a photo away at once, and a photo sent to the wrong folder
 * used to need Finder to come back. A move, unlike a trash, can be reversed
 * by the app itself: the file is moved back into the folder it came from,
 * under the name it had, and its favorite, tags, rating and culling decision
 * follow it back the way they followed it out. It gets the same window as a
 * delete — an Undo on the toast and ⌘Z for `UNDO_WINDOW_MS` — so the two
 * behave alike; after that the photo is simply where it was filed.
 *
 * Moving back goes through the same `file:move` as the move itself, so it
 * refuses to overwrite: if something has taken the old name in the meantime,
 * that file stays where it is and the toast says why.
 */
import type { MetadataMove } from './hooks/useLibraryMeta';
import { folderLabel } from './quickMove';

export interface HeldMove {
    /** What moved where, in the order it moved. */
    moves: MetadataMove[];
    /** The files as the slideshow knew them, to put back on undo. */
    files: MediaFile[];
    destDir: string;
    /** When it moved, for the undo window. */
    at: number;
}

type MoveFile = (path: string, destDir: string) => Promise<{ ok: boolean; dest?: string; error?: string }>;

/** The folder a path sits in, on either separator. */
export function parentDir(p: string): string {
    const cut = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
    return cut <= 0 ? p.slice(0, cut + 1) : p.slice(0, cut);
}

export interface UndoOutcome {
    /** Files back where they were: `from` is where they had been filed, `to` their old path. */
    back: MetadataMove[];
    failed: { path: string; error: string }[];
}

/**
 * Move each file back to the folder it came from. A file that comes back
 * under any other path than the one it left — which `file:move` should never
 * produce, since it keeps the name — is reported as failed rather than
 * trusted, so metadata is never pinned to a path the photo is not at.
 */
export async function undoMoves(moves: MetadataMove[], moveFile: MoveFile): Promise<UndoOutcome> {
    const back: MetadataMove[] = [];
    const failed: UndoOutcome['failed'] = [];
    for (const { from, to } of moves) {
        const result = await moveFile(to, parentDir(from)).catch((e: Error) => ({ ok: false, error: e.message, dest: undefined }));
        if (result.ok && result.dest === from) back.push({ from: to, to: from });
        else if (result.ok) failed.push({ path: from, error: 'it came back under a different name' });
        else failed.push({ path: from, error: result.error ?? 'it could not be moved' });
    }
    return { back, failed };
}

/** One sentence for an undone move, however it went. */
export function undoMoveReport(outcome: UndoOutcome, destDir: string): string {
    const where = folderLabel(destDir);
    const { back, failed } = outcome;
    const why = failed.length > 0 && /already exists/i.test(failed[0].error)
        ? 'a file with that name is already in its old folder'
        : '';
    if (back.length === 0) {
        const what = failed.length === 1 ? 'it' : `${failed.length} files`;
        return `Couldn't move ${what} back from ${where}${why ? ` — ${why}` : ''}`;
    }
    const done = back.length === 1 ? `Moved back from ${where}` : `Moved ${back.length} back from ${where}`;
    if (failed.length === 0) return done;
    return `${done} — ${failed.length} couldn't be moved back${why ? `: ${why}` : ''}`;
}

/**
 * Whether ⌘Z can still take this move back. The same window as a delete, so
 * the two undo alike; a move is not the less reversible of the two, but an
 * undo that reaches back further than its toast was on screen surprises.
 */
export const canUndoMove = (held: HeldMove, now: number, windowMs: number): boolean =>
    now - held.at <= windowMs;
