/**
 * Clearing exact duplicates in one step.
 *
 * Byte-identical copies are the one kind of duplicate that needs no looking
 * at: every copy is the same photo, pixel for pixel, so the review's grid can
 * only ever say "keep one". On a library that has been copied around that is
 * thousands of identical questions. This plans the answer to all of them —
 * one keeper per group, the rest to the Trash — and checks the plan against
 * the disk again before anything is moved.
 *
 * Which copy stays is the only real choice, and it is about *where* the copy
 * sits, not what it is: the default keeps the name without a "copy" marker,
 * and the user can name a folder whose copies win.
 */

export interface Stat { size: number; mtimeMs: number }

export interface ExactPlan {
    keep: string;
    trash: string[];
}

const sepOf = (p: string) => (p.includes('\\') && !p.includes('/') ? '\\' : '/');

function baseStem(path: string): string {
    const name = path.split(/[/\\]/).pop() ?? path;
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * What Finder, Windows Explorer and most download managers append to a copy:
 * "IMG_1234 copy", "IMG_1234 copy 2", "IMG_1234 (1)", "Copy of IMG_1234".
 * Deliberately not "-1" or "_2": cameras and phones number their own files
 * that way, and an original must never read as a copy.
 */
export function looksLikeCopy(path: string): boolean {
    const stem = baseStem(path);
    return /(?:[ _]copy(?: \d+)?| \(\d+\))$/i.test(stem) || /^copy of /i.test(stem);
}

/** True when `path` is inside `folder` (or is it), on either separator. */
export function isInside(path: string, folder: string): boolean {
    const sep = sepOf(folder);
    const prefix = folder.endsWith(sep) ? folder : folder + sep;
    return path.startsWith(prefix);
}

/**
 * The copy that stays. In the preferred folder if the group has one there,
 * then a name with no copy marker, then the first in the group's order (the
 * scanner sorts each group by path, so this is stable between scans).
 */
export function pickExactKeeper(files: string[], preferFolder: string | null = null): string {
    let pool = files;
    if (preferFolder) {
        const inside = files.filter(f => isInside(f, preferFolder));
        if (inside.length > 0) pool = inside;
    }
    return pool.find(f => !looksLikeCopy(f)) ?? pool[0];
}

export function planExactClear(groups: string[][], preferFolder: string | null = null): ExactPlan[] {
    return groups
        .filter(files => files.length >= 2)
        .map(files => {
            const keep = pickExactKeeper(files, preferFolder);
            return { keep, trash: files.filter(f => f !== keep) };
        });
}

/**
 * The plan as it still stands against the disk now. The bytes were compared
 * when the scan ran; anything since then voids that comparison for the file
 * it touched:
 *
 * - **The keeper must still be there, unchanged.** Trashing the other copies
 *   of a file that has since been edited, moved or deleted could leave the
 *   user with no copy of the photo at all. The whole group is dropped.
 * - **A copy is trashed only if it is the file that was compared.** One whose
 *   size or mtime has moved may no longer be a copy of anything.
 *
 * A file the stat could not answer for counts as changed: the default for
 * not knowing is to leave it alone.
 */
export function confirmPlan(
    plan: ExactPlan[],
    atScan: Record<string, Stat | undefined>,
    now: Record<string, Stat | undefined>,
): ExactPlan[] {
    const same = (p: string) => {
        const a = atScan[p];
        const b = now[p];
        return !!a && !!b && a.size === b.size && a.mtimeMs === b.mtimeMs;
    };
    const out: ExactPlan[] = [];
    for (const { keep, trash } of plan) {
        if (!same(keep)) continue;
        const confirmed = trash.filter(same);
        if (confirmed.length > 0) out.push({ keep, trash: confirmed });
    }
    return out;
}

/** Where a path sits for display: relative to the root that holds it. */
export function displayPath(path: string, roots: string[]): string {
    const root = roots
        .filter(r => isInside(path, r))
        .sort((a, b) => b.length - a.length)[0];
    if (!root) return path;
    const rel = path.slice(root.length).replace(/^[/\\]/, '');
    return roots.length > 1 ? `${root.split(/[/\\]/).pop()}/${rel}` : rel;
}

/**
 * The folders worth offering as "keep the copies in here": the first level
 * under each root that holds a file of some group whose copies are spread
 * over more than one such folder. A group living in one folder has nothing
 * to choose between, so it does not make its folder an option. Ordered by
 * how many duplicates each holds, which is roughly how much the choice
 * matters there.
 */
export function duplicateFolders(groups: string[][], roots: string[]): { folder: string; files: number }[] {
    const topOf = (path: string): string | null => {
        const root = roots.filter(r => isInside(path, r)).sort((a, b) => b.length - a.length)[0];
        if (!root) return null;
        const rest = path.slice(root.length).replace(/^[/\\]/, '').split(/[/\\]/);
        return rest.length > 1 ? `${root.replace(/[/\\]$/, '')}${sepOf(root)}${rest[0]}` : root;
    };
    const counts = new Map<string, number>();
    for (const files of groups) {
        const tops = files.map(topOf);
        if (new Set(tops).size < 2) continue;
        for (const t of tops) if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts.entries()]
        .map(([folder, files]) => ({ folder, files }))
        .sort((a, b) => b.files - a.files || a.folder.localeCompare(b.folder));
}
