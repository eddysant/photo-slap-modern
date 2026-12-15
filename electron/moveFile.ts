/**
 * A quick-move: one file into a folder, never overwriting, never leaving it
 * in two places.
 *
 * Within one drive this is a rename and nothing can go half-wrong. Across
 * drives — a library on an external disk filed into a folder on the Mac, or
 * back again on undo — there is no rename, and the move used to be a plain
 * `copyFile` followed by `unlink`. Measured on an exFAT disk image, both
 * halves of that were wrong:
 *
 *  - **The copy was dated today.** `copyFile` does not carry the modified
 *    time across, and the mtime is what a video's date *is* (nothing reads
 *    EXIF out of a video), and what a photo without EXIF sorts by. Filing a
 *    clip from 2020 made it a clip from today, permanently.
 *  - **A file that could not be removed was left in both places.** A locked
 *    file (on exFAT, the Windows read-only attribute shows up as Finder's
 *    Locked) copies perfectly well and then refuses the `unlink`. The user saw
 *    an error carrying two full paths, the photo stayed in the show, and a
 *    duplicate sat in the target folder — where it then blocked every retry
 *    with "a file with that name already exists".
 *
 * So the copy goes to a hidden name in the target folder first (dot-prefixed,
 * so neither the scanner nor the folder watcher ever sees it), gets the
 * original's times, and only then takes the real name. If the original then
 * cannot be removed, the copy is removed instead and the move is reported as
 * not having happened, which it has not. A copy cut short — a full drive, a
 * drive pulled — leaves nothing behind either.
 */
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { blockFromFlags, readFlags } from './trashCheck';

export interface MoveResult {
    ok: boolean;
    /** Where the file landed, when it moved. */
    dest?: string;
    /** Why it did not, as a clause: "Couldn't move it: <error>". */
    error?: string;
    /** The OS error code behind `error`, for the log. */
    code?: string;
    /** Whether the move had to copy across drives. */
    crossVolume?: boolean;
}

/** The filesystem calls a move makes, so a test can fail any one of them. */
export interface MoveIo {
    rename: typeof fs.rename;
    copyFile: typeof fs.copyFile;
    utimes: typeof fs.utimes;
    unlink: typeof fs.unlink;
    stat: typeof fs.stat;
    access: typeof fs.access;
    flags: (p: string) => Promise<number | undefined>;
}

export const realIo: MoveIo = {
    rename: fs.rename,
    copyFile: fs.copyFile,
    utimes: fs.utimes,
    unlink: fs.unlink,
    stat: fs.stat,
    access: fs.access,
    flags: async p => (await readFlags([p])).get(p),
};

export const ALREADY_THERE = 'a file with that name already exists there';

const exists = (io: MoveIo, p: string) => io.access(p).then(() => true, () => false);

/**
 * Move `source` into `targetDir`, keeping its name unless `name` says
 * otherwise (the quarantine keeps a library's folder structure and suffixes a
 * name that is taken).
 */
export async function moveFileInto(source: string, targetDir: string, io: MoveIo = realIo, name = path.basename(source)): Promise<MoveResult> {
    const dest = path.join(targetDir, name);
    if (await exists(io, dest)) return { ok: false, error: ALREADY_THERE, code: 'EEXIST' };
    try {
        await io.rename(source, dest);
        return { ok: true, dest };
    } catch (e) {
        if (errCode(e) !== 'EXDEV') return failure(e, source, io, false);
    }
    try {
        await copyAcross(source, dest, targetDir, io);
        return { ok: true, dest, crossVolume: true };
    } catch (e) {
        return failure(e, source, io, true);
    }
}

async function copyAcross(source: string, dest: string, targetDir: string, io: MoveIo) {
    const before = await io.stat(source);
    // Unique per call: two moves of same-named files from different folders
    // into one target must not share a temp file.
    const temp = path.join(targetDir, `.photo-slap-moving-${crypto.randomBytes(6).toString('hex')}-${path.basename(source)}`);
    // Counted as placed before the copy starts: a copy cut short has already
    // put part of the file there.
    let placed: string | null = temp;
    try {
        await io.copyFile(source, temp, fsConstants.COPYFILE_EXCL);
        await io.utimes(temp, before.atime, before.mtime);
        // Checked again: the target folder may have gained the name while
        // the copy ran, and a rename onto it would replace that file.
        if (await exists(io, dest)) throw Object.assign(new Error(ALREADY_THERE), { code: 'EEXIST' });
        await io.rename(temp, dest);
        placed = dest;
        await io.unlink(source);
        placed = null;
    } finally {
        // Anything still placed is a copy of a file that did not move.
        if (placed) await io.unlink(placed).catch(() => { });
    }
}

async function failure(e: unknown, source: string, io: MoveIo, crossVolume: boolean): Promise<MoveResult> {
    const code = errCode(e);
    let locked = false;
    if (code === 'EPERM' || code === 'EACCES') {
        const flags = await io.flags(source).catch(() => undefined);
        locked = flags !== undefined && blockFromFlags(flags)?.startsWith('locked') === true;
    }
    return { ok: false, error: moveFailureReason(code, locked), code: code ?? 'unknown', crossVolume };
}

/**
 * The OS's message names both full paths, which in a toast that already
 * names the file says nothing the user can act on; the cause is what they
 * need. macOS answers a locked file with "operation not permitted", which
 * sends people looking at folder permissions, so a lock is named as one.
 */
export function moveFailureReason(code: string | undefined, locked: boolean): string {
    if (locked) return 'it is locked (Get Info › Locked in Finder)';
    switch (code) {
        case 'EEXIST': return ALREADY_THERE;
        case 'ENOSPC': return 'there is not enough space on that drive';
        case 'EROFS': return 'the drive is read-only';
        case 'EPERM':
        case 'EACCES': return 'permission was denied';
        case 'ENOENT': return 'it is no longer there';
        default: return code ? `the move failed (${code})` : 'the move failed';
    }
}

function errCode(e: unknown): string | undefined {
    return (e as NodeJS.ErrnoException)?.code;
}
