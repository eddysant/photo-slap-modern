/**
 * Where a library's space goes.
 *
 * A full drive is rarely full of what it looks full of. Duplicates are the
 * visible problem; a few hundred long videos are usually the larger one, and
 * nothing in the app could show that. This adds up every file under the open
 * roots — media or not, because a backup folder of zips fills a drive just
 * as well — and reports it by kind, by top-level folder, by extension, and as
 * a list of the largest files.
 *
 * The walk is headers-free: one `stat` per file, which fast-glob already does.
 * Two rules it shares with the exact-duplicate scan (`dedupe.ts`), for the
 * same reason — one physical file must be counted once:
 * - symlinks are not followed, or a folder linked into the library counts
 *   twice, or forever if it links to an ancestor;
 * - hard links collapse onto the first name found for their inode.
 */
import glob from 'fast-glob';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SUPPORTED_EXTENSIONS, VIDEO_EXTENSIONS } from './fileScanner';
import { UNSUPPORTED_MEDIA_EXTENSIONS } from './libraryHealth';

export type SpaceKind = 'photo' | 'video' | 'other';

/** Video formats the slideshow does not play but which are still somebody's videos. */
const OTHER_VIDEO_EXTENSIONS = new Set(['.3gp', '.avi', '.m2ts', '.m4v', '.mts', '.wmv', '.mpg', '.mpeg', '.flv']);

/**
 * Photo or video by extension, playable or not: a RAW file or an `.avi` is
 * still a photo or a video when the question is what fills the drive.
 */
export function kindOf(filePath: string): SpaceKind {
    const ext = path.extname(filePath).toLowerCase();
    if (VIDEO_EXTENSIONS.has(ext) || OTHER_VIDEO_EXTENSIONS.has(ext)) return 'video';
    if (SUPPORTED_EXTENSIONS.has(ext) || UNSUPPORTED_MEDIA_EXTENSIONS.has(ext)) return 'photo';
    return 'other';
}

export interface SpaceEntry {
    path: string;
    size: number;
}

export interface Tally { files: number; bytes: number }

export interface SpaceReport {
    roots: string[];
    total: Tally;
    kinds: Record<SpaceKind, Tally>;
    /**
     * Files under a dot-folder or named with a leading dot: the slideshow never
     * shows them, so they are counted apart. The health scan's quarantine lives
     * here, and so does whatever a sync client keeps.
     */
    hidden: Tally;
    /** The first level under each root, largest first; files directly in a root count as the root. */
    folders: { folder: string; files: number; bytes: number; photoBytes: number; videoBytes: number }[];
    /** Largest first, capped. */
    extensions: { ext: string; kind: SpaceKind; files: number; bytes: number }[];
    /** The largest visible files, largest first, capped. */
    largest: { path: string; size: number; kind: SpaceKind }[];
    /**
     * Each distinct volume the roots live on, and what is sitting in that
     * drive's Trash. `trash` is null when the Trash cannot be read (macOS
     * guards the startup disk's `~/.Trash` behind Full Disk Access).
     */
    volumes: { root: string; total: number; free: number; trash: Tally | null }[];
    /** Directories the walk could not read; their contents are missing from the totals. */
    unreadable: number;
}

export const LARGEST_LIMIT = 100;
export const EXTENSION_LIMIT = 12;

const isHiddenPath = (rel: string) => rel.split(/[/\\]/).some(part => part.startsWith('.'));

const rootOf = (filePath: string, roots: string[]) =>
    roots
        .filter(r => filePath === r || filePath.startsWith(r.endsWith(path.sep) ? r : r + path.sep))
        .sort((a, b) => b.length - a.length)[0];

/**
 * The pure half: entries in, report out. `entries` must already be one per
 * physical file — `scanSpace` does that — and absolute.
 */
export function summarizeSpace(entries: SpaceEntry[], roots: string[]): Omit<SpaceReport, 'volumes' | 'unreadable'> {
    const tally = (): Tally => ({ files: 0, bytes: 0 });
    const add = (t: Tally, size: number) => { t.files++; t.bytes += size; };

    const total = tally();
    const kinds: Record<SpaceKind, Tally> = { photo: tally(), video: tally(), other: tally() };
    const hidden = tally();
    const folders = new Map<string, SpaceReport['folders'][number]>();
    const extensions = new Map<string, SpaceReport['extensions'][number]>();
    const visible: SpaceReport['largest'] = [];

    for (const { path: filePath, size } of entries) {
        const root = rootOf(filePath, roots);
        if (!root) continue;
        add(total, size);
        const rel = path.relative(root, filePath);
        if (isHiddenPath(rel)) {
            add(hidden, size);
            continue;
        }
        const kind = kindOf(filePath);
        add(kinds[kind], size);

        const parts = rel.split(/[/\\]/);
        const folder = parts.length > 1 ? path.join(root, parts[0]) : root;
        const f = folders.get(folder) ?? { folder, files: 0, bytes: 0, photoBytes: 0, videoBytes: 0 };
        f.files++;
        f.bytes += size;
        if (kind === 'photo') f.photoBytes += size;
        if (kind === 'video') f.videoBytes += size;
        folders.set(folder, f);

        const ext = path.extname(filePath).toLowerCase() || '(none)';
        const e = extensions.get(ext) ?? { ext, kind, files: 0, bytes: 0 };
        e.files++;
        e.bytes += size;
        extensions.set(ext, e);

        visible.push({ path: filePath, size, kind });
    }

    const bySize = <T extends { bytes: number }>(a: T, b: T) => b.bytes - a.bytes;
    return {
        roots,
        total,
        kinds,
        hidden,
        folders: [...folders.values()].sort((a, b) => bySize(a, b) || a.folder.localeCompare(b.folder)),
        extensions: [...extensions.values()].sort((a, b) => bySize(a, b) || a.ext.localeCompare(b.ext)).slice(0, EXTENSION_LIMIT),
        largest: visible.sort((a, b) => b.size - a.size || a.path.localeCompare(b.path)).slice(0, LARGEST_LIMIT),
    };
}

/** The walk. Roots must already be allowlisted. */
export async function scanSpace(roots: string[]): Promise<SpaceReport> {
    const resolved = [...new Set(roots.map(r => path.resolve(r)))];
    let unreadable = 0;
    const seenPaths = new Set<string>();
    const inodes = new Set<string>();
    const entries: SpaceEntry[] = [];

    for (const root of resolved) {
        const found = await glob('**/*', {
            cwd: root.replace(/\\/g, '/'),
            absolute: true,
            onlyFiles: true,
            dot: true,
            followSymbolicLinks: false,
            stats: true,
            objectMode: true,
            // A folder the OS will not let us into (Photos Library, a share's
            // system folder) is counted and skipped, not fatal.
            suppressErrors: true,
        });
        for (const e of found) {
            const p = path.normalize(e.path);
            if (seenPaths.has(p)) continue;
            seenPaths.add(p);
            const st = e.stats;
            if (!st) continue;
            if (st.ino) {
                const id = `${st.dev}:${st.ino}`;
                if (inodes.has(id)) continue;
                inodes.add(id);
            }
            entries.push({ path: p, size: st.size });
        }
        unreadable += await countUnreadable(root);
    }

    const volumes: SpaceReport['volumes'] = [];
    const seenVolumes = new Set<string>();
    for (const root of resolved) {
        try {
            const s = await fs.statfs(root);
            const total = s.blocks * s.bsize;
            const free = s.bavail * s.bsize;
            const key = `${(await fs.stat(root)).dev}`;
            if (seenVolumes.has(key)) continue;
            seenVolumes.add(key);
            volumes.push({ root, total, free, trash: await measureTrash(await trashFolderFor(root)) });
        } catch {
            // No volume figures for this root; the library figures stand alone.
        }
    }

    return { ...summarizeSpace(entries, resolved), volumes, unreadable };
}

/**
 * The Trash a file on this root goes to. On the startup disk that is the
 * user's `~/.Trash`; on any other drive it is `<drive>/.Trashes/<uid>`, and a
 * file moved there still takes space on that drive until the Trash is
 * emptied — which is exactly what someone clearing duplicates off a full
 * external drive needs to be told. The drive's mount point is found by
 * walking up until the device changes, so no mount table is parsed.
 */
export async function trashFolderFor(root: string, home = os.homedir()): Promise<string> {
    const real = await fs.realpath(root);
    const dev = (await fs.stat(real)).dev;
    const homeDev = await fs.stat(home).then(s => s.dev, () => -1);
    if (dev === homeDev) return path.join(home, '.Trash');
    let mount = real;
    for (let parent = path.dirname(mount); parent !== mount; parent = path.dirname(mount)) {
        const parentDev = await fs.stat(parent).then(s => s.dev, () => -1);
        if (parentDev !== dev) break;
        mount = parent;
    }
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    return path.join(mount, '.Trashes', String(uid));
}

/**
 * Everything in a Trash folder, counted the way the rest of the report is:
 * one entry per physical file, symlinks not followed. A Trash that does not
 * exist yet is empty; one the OS will not let us read is unknown (null).
 */
export async function measureTrash(folder: string): Promise<Tally | null> {
    try {
        await fs.readdir(folder);
    } catch (e) {
        return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { files: 0, bytes: 0 } : null;
    }
    const tally = { files: 0, bytes: 0 };
    const inodes = new Set<string>();
    const walk = async (dir: string): Promise<void> => {
        let list;
        try { list = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
        for (const d of list) {
            const p = path.join(dir, d.name);
            if (d.isDirectory()) { await walk(p); continue; }
            // macOS keeps each file's Put Back location in the Trash's own
            // .DS_Store; it is bookkeeping, not something the user deleted.
            if (!d.isFile() || d.name === '.DS_Store') continue;
            const st = await fs.lstat(p).catch(() => null);
            if (!st) continue;
            const id = `${st.dev}:${st.ino}`;
            if (inodes.has(id)) continue;
            inodes.add(id);
            tally.files++;
            tally.bytes += st.size;
        }
    };
    await walk(folder);
    return tally;
}

/**
 * fast-glob's `suppressErrors` swallows unreadable directories without
 * saying which, and the report has to admit that its totals are short. A
 * second, directory-only walk is cheap next to the stat of every file, and
 * any directory it cannot list is counted.
 */
async function countUnreadable(root: string): Promise<number> {
    let count = 0;
    const walk = async (dir: string): Promise<void> => {
        let list;
        try {
            list = await fs.readdir(dir, { withFileTypes: true });
        } catch {
            count++;
            return;
        }
        // One directory at a time. All at once runs out of file handles on a
        // large library, and EMFILE would then be counted as unreadable.
        for (const d of list) {
            if (d.isDirectory()) await walk(path.join(dir, d.name));
        }
    };
    await walk(root);
    return count;
}
