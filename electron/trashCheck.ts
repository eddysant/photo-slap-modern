/**
 * Whether a file can go to the Trash, asked before the app says it has gone.
 *
 * A delete leaves the slideshow at once and reaches the Trash seven seconds
 * later, after the undo window. When the Trash then refused it, the user saw
 * "Deleted" and, seven seconds on, "Couldn't move it to the Trash" with the
 * photo back in the show — which reads as the app contradicting itself. The
 * two causes behind nearly every refusal can be seen up front, so a delete
 * that cannot succeed is refused when it is asked for:
 *
 *  - **A locked file** (Finder's Get Info › Locked, `uchg`). On an exFAT
 *    drive the Windows read-only attribute shows up as exactly this, so files
 *    from a camera or a PC can arrive locked. Measured on an exFAT image:
 *    this, and only this, reproduced the user's refusal. A file held open by
 *    another program is trashed regardless, so that is not checked.
 *  - **A folder that cannot be written to.** Moving a file out of a folder
 *    is a change to the folder, so a read-only folder (or volume) refuses it.
 *
 * Anything else that refuses a trash still goes through the old path: the
 * file comes back into the show with the OS's reason.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';

/** BSD file flags (sys/stat.h). */
export const UF_IMMUTABLE = 0x2;     // uchg — Finder's "Locked"; the owner can clear it
export const UF_APPEND = 0x4;        // uappnd
export const SF_IMMUTABLE = 0x20000; // schg — only an administrator can clear it
export const SF_APPEND = 0x40000;    // sappnd

export type TrashBlock = 'locked' | 'locked-system' | 'folder-read-only';

export interface TrashCheck {
    path: string;
    /** Why the Trash would refuse it, or null when nothing stands in the way. */
    block: TrashBlock | null;
}

/** What a file's flags say about trashing it. */
export function blockFromFlags(flags: number): TrashBlock | null {
    if (flags & (SF_IMMUTABLE | SF_APPEND)) return 'locked-system';
    if (flags & (UF_IMMUTABLE | UF_APPEND)) return 'locked';
    return null;
}

const CHUNK = 200;

const run = (cmd: string, args: string[]) =>
    new Promise<{ ok: boolean; stdout: string; stderr: string }>(resolve => {
        execFile(cmd, args, { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) =>
            resolve({ ok: !err, stdout: String(stdout), stderr: String(stderr) }));
    });

/**
 * Each file's BSD flags, from `stat -f %f`. Node's `fs.Stats` has no flags,
 * so this is the one way to see a lock. One process per 200 files, and a
 * chunk whose output does not line up (a file that vanished mid-call) is
 * asked again one file at a time rather than mis-attributed. Not macOS: no
 * flags, so nothing is reported locked.
 */
export async function readFlags(paths: string[]): Promise<Map<string, number>> {
    const flags = new Map<string, number>();
    if (process.platform !== 'darwin' || paths.length === 0) return flags;
    for (let i = 0; i < paths.length; i += CHUNK) {
        const chunk = paths.slice(i, i + CHUNK);
        const r = await run('/usr/bin/stat', ['-f', '%f', '--', ...chunk]);
        const lines = r.stdout.split('\n').filter(Boolean);
        if (r.ok && lines.length === chunk.length) {
            chunk.forEach((p, k) => flags.set(p, Number(lines[k])));
            continue;
        }
        for (const p of chunk) {
            const one = await run('/usr/bin/stat', ['-f', '%f', '--', p]);
            if (one.ok) flags.set(p, Number(one.stdout.trim()));
        }
    }
    return flags;
}

export async function checkTrashable(
    paths: string[],
    flagsOf: (paths: string[]) => Promise<Map<string, number>> = readFlags,
): Promise<TrashCheck[]> {
    // One access check per folder, not per file: a batch is usually a few
    // folders' worth of photos.
    const folders = new Map<string, Promise<boolean>>();
    const writable = (dir: string) => {
        if (!folders.has(dir)) {
            folders.set(dir, fs.access(dir, fs.constants.W_OK).then(() => true, () => false));
        }
        return folders.get(dir)!;
    };
    const flags = await flagsOf(paths);
    return Promise.all(paths.map(async p => {
        const fromFlags = blockFromFlags(flags.get(p) ?? 0);
        if (fromFlags) return { path: p, block: fromFlags };
        return { path: p, block: (await writable(path.dirname(p))) ? null : 'folder-read-only' as const };
    }));
}

/**
 * Clear Finder's Locked flag, which the owner of a file may always do. The
 * system flag (`schg`) needs an administrator and is left alone.
 */
export async function unlockFile(filePath: string): Promise<{ ok: boolean; reason?: string }> {
    // chflags takes no `--`; the path is always absolute (it has been through
    // the allowlist), so it cannot be read as an option.
    if (!filePath.startsWith('/')) return { ok: false, reason: 'it could not be unlocked' };
    const before = (await readFlags([filePath])).get(filePath) ?? 0;
    if (before & (SF_IMMUTABLE | SF_APPEND)) {
        return { ok: false, reason: 'it is locked by the system, and only an administrator can unlock it' };
    }
    const r = await run('/usr/bin/chflags', ['nouchg,nouappnd', filePath]);
    if (!r.ok) return { ok: false, reason: r.stderr.includes('Operation not permitted') ? 'you are not allowed to change it' : 'it could not be unlocked' };
    return { ok: true };
}
