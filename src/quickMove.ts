/** The last segment of a path, for naming a quick-move target in a toast. */
export function folderLabel(destDir: string): string {
    const parts = destDir.split(/[/\\]/).filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : destDir;
}

/**
 * One file that would not move, with the reason main gave. The reason used to
 * be shown on its own — the OS's message, with both full paths in it.
 */
export function moveFailure(name: string, destDir: string, reason?: string): string {
    return `Couldn't move ${name} to ${folderLabel(destDir)}${reason ? ` — ${reason}` : ''}`;
}

/**
 * The files a batch could not move, as a clause to end its report with:
 * "2 couldn't be moved because it is locked (…)". The reason given is the
 * first one; when they differ, it says so rather than implying one cause.
 */
export function notMovedClause(failed: { reason: string }[]): string {
    if (failed.length === 0) return '';
    const mixed = new Set(failed.map(f => f.reason)).size > 1;
    return `${failed.length} couldn't be moved because ${failed[0].reason}${mixed ? ', among other reasons' : ''}`;
}

export interface MoveOutcome {
    moved: string[];
    failed: string[];
}

/**
 * One sentence for a batch move, however it went.
 *
 * It is one sentence because it has to be. A partial move used to show two
 * toasts back to back, and a plain toast replaces the one before it — so
 * "Moved 7 to Keep" was wiped out by "1 file(s) could not be moved" within a
 * frame, and a batch where most files moved reported only the failure.
 */
export function moveReport(outcome: MoveOutcome, destDir: string): string {
    const where = folderLabel(destDir);
    const { moved, failed } = outcome;

    if (moved.length === 0) {
        return failed.length === 1
            ? `Couldn't move that file to ${where}`
            : `Couldn't move ${failed.length} files to ${where}`;
    }

    const sent = moved.length === 1 ? `Moved to ${where}` : `Moved ${moved.length} to ${where}`;
    if (failed.length === 0) return sent;
    return failed.length === 1
        ? `${sent} — 1 couldn't be moved`
        : `${sent} — ${failed.length} couldn't be moved`;
}
