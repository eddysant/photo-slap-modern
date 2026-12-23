import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Why a file the slideshow could not show is not showing.
 *
 * A slide that fails to load is taken out of the show (`handleImageError` in
 * App), which is right for a corrupt photo and for one deleted from disk —
 * and was badly wrong for a library on an external drive that went away. A
 * cable, a hub or an eject unmounts the volume, every slide then fails, and
 * each failure removed its photo and moved to the next one, which failed in
 * turn: measured at 21 photos in 15 seconds of a 50,000-photo exFAT library
 * being unmounted, at a rate set by how fast the errors come back rather than
 * by the slide duration. Nothing re-added them when the drive came back — the
 * folder watcher still counted them as known — so an overnight outage would
 * have emptied the show until the next launch.
 *
 * So a failure is asked about before it is acted on:
 *
 * - `present` — the file is there, so the failure is about its contents
 *   (a codec, a corrupt file). Skip it, as before.
 * - `missing` — the file is gone but its library folder is not. Deleted or
 *   moved: skip it, as before.
 * - `unavailable` — the library folder itself is gone, or the volume answers
 *   with an I/O-class error. Nothing can be concluded about the file, so the
 *   show waits rather than dropping it.
 *
 * Only an error that says the *volume* is unwell makes a file unavailable on
 * its own; "permission denied" is a fact about the file and still skips, or
 * a single unreadable photo would park the show forever.
 */
export type Availability = 'present' | 'missing' | 'unavailable';

/** Errors that mean "the storage did not answer", not "the file is not there". */
const VOLUME_ERRORS = new Set([
    'EIO', 'ENXIO', 'ENODEV', 'ETIMEDOUT', 'ESTALE',
    'EHOSTDOWN', 'EHOSTUNREACH', 'ENETDOWN', 'ENETUNREACH', 'ENOTCONN',
]);

type Stat = (p: string) => Promise<{ isDirectory(): boolean; dev?: number }>;
type List = (p: string) => Promise<string[]>;
const listDir: List = p => fs.readdir(p);

export async function availabilityOf(
    filePath: string,
    root: string | null,
    stat: Stat = p => fs.stat(p),
    platform: NodeJS.Platform = process.platform,
    list: List = listDir,
): Promise<Availability> {
    try {
        await stat(filePath);
        if (filePath === root && await isBareMountPoint(root, stat, list, platform)) return 'unavailable';
        return 'present';
    } catch (error) {
        if (VOLUME_ERRORS.has((error as NodeJS.ErrnoException).code ?? '')) return 'unavailable';
    }
    // No root to consult: the file was never under an opened folder, so there
    // is no library to wait for.
    if (!root) return 'missing';
    try {
        if (!(await stat(root)).isDirectory()) return 'unavailable';
        return await isBareMountPoint(root, stat, list, platform) ? 'unavailable' : 'missing';
    } catch {
        return 'unavailable';
    }
}

/**
 * Whether a folder about to be opened is there — and when it is not, whether
 * that is because it was deleted or because the drive it lives on is not
 * connected.
 *
 * A photo frame starts at login, and an external drive often mounts a few
 * seconds after login items have started. The folder is simply absent then,
 * exactly as a deleted one is, and the app used to treat it as deleted: the
 * launch fell back to the start screen and stayed there. The difference is
 * in where the absence starts. macOS mounts a drive at `/Volumes/<name>` and
 * removes that folder on unmount, so a folder whose nearest surviving
 * ancestor is `/Volumes` itself is on a drive that is not connected; one
 * whose drive is there but whose folder is gone was deleted or moved. The
 * folder at `/Volumes/<name>` is made a moment before the drive is mounted on
 * it, so finding one is not yet finding the drive (`isBareMountPoint`).
 *
 * - `present` — open it.
 * - `unavailable` — its drive is not connected, or answered with an
 *   I/O-class error. Wait for it.
 * - `missing` — gone from a drive that is there. Say so; waiting would be
 *   forever.
 *
 * A drive mounted somewhere other than a mount container (a custom mount
 * point, which leaves its empty folder behind) reads as `missing` — the same
 * limit `availabilityOf` has, and documented with it.
 */
export async function folderState(
    dir: string,
    stat: Stat = p => fs.stat(p),
    platform: NodeJS.Platform = process.platform,
    list: List = listDir,
): Promise<Availability> {
    const p = platform === 'win32' ? path.win32 : path.posix;
    try {
        if (!(await stat(dir)).isDirectory()) return 'missing';
        return await isBareMountPoint(p.resolve(dir), stat, list, platform) ? 'unavailable' : 'present';
    } catch (error) {
        if (VOLUME_ERRORS.has((error as NodeJS.ErrnoException).code ?? '')) return 'unavailable';
    }
    let child = p.resolve(dir);
    for (let parent = p.dirname(child); parent !== child; child = parent, parent = p.dirname(parent)) {
        try {
            await stat(parent);
        } catch (error) {
            if (VOLUME_ERRORS.has((error as NodeJS.ErrnoException).code ?? '')) return 'unavailable';
            continue;
        }
        return isMountContainer(parent, platform) || await isBareMountPoint(parent, stat, list, platform)
            ? 'unavailable' : 'missing';
    }
    // Nothing above it exists, down to the root: on Windows that is a drive
    // letter with no drive behind it.
    return 'unavailable';
}

/**
 * A drive's folder with no drive on it: made, and not mounted yet, or left
 * behind by one that went. It is on the same device as the folder it sits in,
 * where a mounted drive is a device of its own, and shows nothing: macOS makes
 * it with mode 0111, so it cannot be listed at all, and may keep a hidden
 * marker in it.
 *
 * The app asks every two seconds while it waits, so an answer can land in
 * the moment between the two — and read as a drive whose library had been
 * deleted, it ended the wait for good just as the drive arrived.
 */
async function isBareMountPoint(dir: string, stat: Stat, list: List, platform: NodeJS.Platform): Promise<boolean> {
    const parent = path.posix.dirname(dir);
    if (!isMountContainer(parent, platform)) return false;
    try {
        const [here, above] = [await stat(dir), await stat(parent)];
        if (here.dev === undefined || here.dev !== above.dev) return false;
    } catch {
        return false;
    }
    try {
        return (await list(dir)).every(name => name.startsWith('.'));
    } catch (error) {
        return ['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '');
    }
}

/** Folders whose children are mounted drives, by platform. */
function isMountContainer(dir: string, platform: NodeJS.Platform): boolean {
    if (platform === 'darwin') return dir === '/Volumes';
    if (platform === 'linux') {
        return dir === '/media' || dir === '/mnt'
            || path.posix.dirname(dir) === '/media' || path.posix.dirname(dir) === '/run/media';
    }
    return false;
}
