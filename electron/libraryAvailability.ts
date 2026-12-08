import fs from 'node:fs/promises';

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

type Stat = (p: string) => Promise<{ isDirectory(): boolean }>;

export async function availabilityOf(
    filePath: string,
    root: string | null,
    stat: Stat = p => fs.stat(p),
): Promise<Availability> {
    try {
        await stat(filePath);
        return 'present';
    } catch (error) {
        if (VOLUME_ERRORS.has((error as NodeJS.ErrnoException).code ?? '')) return 'unavailable';
    }
    // No root to consult: the file was never under an opened folder, so there
    // is no library to wait for.
    if (!root) return 'missing';
    try {
        return (await stat(root)).isDirectory() ? 'missing' : 'unavailable';
    } catch {
        return 'unavailable';
    }
}
