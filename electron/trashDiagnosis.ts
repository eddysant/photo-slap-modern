/**
 * Why the Trash refused a file, in enough detail to act on.
 *
 * macOS answers a refused trash with one sentence, and the same sentence
 * covers very different causes: a drive formatted without room for a Trash,
 * a hidden `.Trashes` folder with the wrong owner, files copied from another
 * Mac and owned by a user who does not exist here, a drive mounted
 * read-only, a locked file. Each has a different fix. This gathers what tells
 * them apart, for the app's log.
 *
 * Nothing personal goes in: the file's name and folders are left out (and
 * redacted from the OS's message, which quotes the name), and what is kept is
 * the file's extension, the drive it is on, and permissions and ownership.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

export interface MountInfo {
    device: string;
    mountPoint: string;
    fsType: string;
    readOnly: boolean;
    options: string[];
}

/**
 * The output of `mount`, one line per volume. macOS puts the type first among
 * the options in parentheses:
 *   /dev/disk4s1 on /Volumes/Extreme SSD (exfat, local, nodev, nosuid, noowners)
 * Linux names it in a " type " field of its own, and the app builds for Linux
 * too, where the macOS reading left every mount point as "/ type ext4":
 *   /dev/sda1 on / type ext4 (rw,relatime,errors=remount-ro)
 * A mount point can contain spaces, so the line is split on " on ", " type "
 * and the last " (" rather than on whitespace.
 */
export function parseMountTable(output: string): MountInfo[] {
    const mounts: MountInfo[] = [];
    for (const line of output.split('\n')) {
        const on = line.indexOf(' on ');
        const paren = line.lastIndexOf(' (');
        if (on < 0 || paren < on || !line.endsWith(')')) continue;
        const options = line.slice(paren + 2, -1).split(',').map(o => o.trim()).filter(Boolean);
        const rest = line.slice(on + 4, paren);
        const type = rest.lastIndexOf(' type ');
        const linux = type > 0;
        mounts.push({
            device: line.slice(0, on),
            mountPoint: linux ? rest.slice(0, type) : rest,
            fsType: (linux ? rest.slice(type + 6) : options[0]) || 'unknown',
            readOnly: options.includes('read-only') || options.includes('rdonly') || options.includes('ro'),
            options: linux ? options : options.slice(1),
        });
    }
    return mounts;
}

/** The volume a path is on: the longest mount point that contains it. */
export function mountFor(filePath: string, mounts: MountInfo[]): MountInfo | null {
    return mounts
        .filter(m => m.mountPoint === '/' || filePath === m.mountPoint || filePath.startsWith(m.mountPoint + '/'))
        .sort((a, b) => b.mountPoint.length - a.mountPoint.length)[0] ?? null;
}

/** The OS's message with the file's name and any path taken out. */
export function redactMessage(message: string, filePath: string): string {
    const name = path.basename(filePath);
    let out = message.replace(/[“"][^”"]*[”"]/g, '“…”');
    if (filePath) out = out.split(filePath).join('…');
    if (name) out = out.split(name).join('…');
    return out.replace(/(\/[^\s'"”]+)+/g, '…');
}

/** `ls -lOd` on macOS prints the file flags (uchg, schg, hidden…) in its fifth column. */
export function parseLsFlags(line: string): string | null {
    const cols = line.trim().split(/\s+/);
    return cols.length >= 5 ? cols[4] : null;
}

const run = (cmd: string, args: string[]) =>
    new Promise<string>(resolve => {
        execFile(cmd, args, { timeout: 4000 }, (err, stdout) => resolve(err ? '' : String(stdout)));
    });

const octal = (mode: number) => (mode & 0o7777).toString(8);

async function describe(p: string) {
    try {
        const st = await fs.stat(p);
        return { exists: true, uid: st.uid, mode: octal(st.mode) };
    } catch (e) {
        return { exists: false, code: (e as NodeJS.ErrnoException).code ?? null };
    }
}

export interface TrashDiagnosis {
    error: { message: string; code: string | null; errno: number | null };
    ext: string;
    processUid: number;
    volume: (Omit<MountInfo, 'device'> & { freeBytes: number | null }) | null;
    trash: { folder: string; root: unknown; mine: unknown };
    file: unknown;
    fileFlags: string | null;
    parent: unknown;
    parentWritable: boolean;
}

export async function diagnoseTrashFailure(filePath: string, error: unknown): Promise<TrashDiagnosis> {
    const e = error as NodeJS.ErrnoException | undefined;
    const uid = typeof process.getuid === 'function' ? process.getuid() : -1;
    const mounts = parseMountTable(await run('mount', []));
    const mount = mountFor(filePath, mounts);

    let freeBytes: number | null = null;
    if (mount) {
        try {
            const s = await fs.statfs(mount.mountPoint);
            freeBytes = s.bavail * s.bsize;
        } catch { /* left unknown */ }
    }

    // On the startup disk the Trash is the user's own ~/.Trash; on any other
    // volume it is <volume>/.Trashes/<uid>, which macOS creates on first use.
    const onStartupDisk = !mount || mount.mountPoint === '/' || mount.mountPoint === '/System/Volumes/Data';
    const trashRoot = onStartupDisk ? path.join(os.homedir(), '.Trash') : path.join(mount.mountPoint, '.Trashes');
    const trashMine = onStartupDisk ? trashRoot : path.join(trashRoot, String(uid));

    let parentWritable = false;
    try {
        await fs.access(path.dirname(filePath), fs.constants.W_OK);
        parentWritable = true;
    } catch { /* not writable */ }

    const ls = process.platform === 'darwin' ? await run('ls', ['-lOd', filePath]) : '';

    return {
        error: {
            message: redactMessage(e?.message ?? String(error), filePath),
            code: e?.code ?? null,
            errno: typeof e?.errno === 'number' ? e.errno : null,
        },
        ext: path.extname(filePath).toLowerCase(),
        processUid: uid,
        volume: mount ? {
            mountPoint: mount.mountPoint, fsType: mount.fsType, readOnly: mount.readOnly, options: mount.options, freeBytes,
        } : null,
        trash: {
            folder: onStartupDisk ? '~/.Trash' : `${mount!.mountPoint}/.Trashes/${uid}`,
            root: await describe(trashRoot),
            mine: await describe(trashMine),
        },
        file: await describe(filePath),
        fileFlags: ls ? parseLsFlags(ls) : null,
        parent: await describe(path.dirname(filePath)),
        parentWritable,
    };
}
