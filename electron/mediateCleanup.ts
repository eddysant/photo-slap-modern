/**
 * "Clean up with mediate": hand the open folders to mediate, a command-line
 * tool that converts photos and videos to lossless WebP and MP4 and tidies
 * their names.
 *
 * mediate updates `.photo-slap.json` as it goes, so favorites, tags, ratings
 * and decisions follow every file. It refuses to while this app is running,
 * and rightly: the marks are held in memory here and written back whole, so
 * the next heart press would undo all of it. So the app does not run mediate.
 * It writes a small script, opens it in Terminal and quits; the script waits
 * for this process to be gone, shows what mediate would do, asks, does it, and
 * offers to open photo-slap again. Terminal is also where mediate's progress
 * is drawn, and where a run that takes hours can be stopped.
 */
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { isWithin } from './pathAccess';

/**
 * The first version with `--skip-rejected`. Before 0.27.0 mediate did not
 * know about the marks at all and left them on names that were gone, so an old
 * one is refused whatever was asked for.
 */
export const MIN_MEDIATE_VERSION = '0.29.0';

export interface CleanupOptions {
    convert: boolean;
    rename: boolean;
    skipRejected: boolean;
}

export type MediateStatus =
    | { state: 'missing' }
    | { state: 'old'; version: string }
    | {
        state: 'ready'; command: string; version: string;
        /** A format mediate's config file asks for that this app cannot show. */
        unplayable: string | null;
    };

/**
 * Where mediate may be. An app opened from Finder is given only the system's
 * PATH, so Homebrew's folders (Apple silicon, then Intel) and pipx's are
 * looked in by name.
 */
export function searchDirs(envPath: string | undefined, home: string): string[] {
    return [...new Set([
        ...(envPath ?? '').split(path.delimiter).filter(dir => path.isAbsolute(dir)),
        '/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local/bin'),
    ])];
}

async function findMediate(dirs: string[]): Promise<string | null> {
    for (const dir of dirs) {
        const candidate = path.join(dir, 'mediate');
        try {
            await fs.access(candidate, constants.X_OK);
            if ((await fs.stat(candidate)).isFile()) return candidate;
        } catch { /* not in this one */ }
    }
    return null;
}

/** Whether `version` is at least `wanted`; false for anything unreadable. */
export function isAtLeast(version: string, wanted: string): boolean {
    const parts = version.split('.').map(Number);
    if (parts.length < 2 || parts.some(n => !Number.isInteger(n))) return false;
    for (const [i, want] of wanted.split('.').map(Number).entries()) {
        const have = parts[i] ?? 0;
        if (have !== want) return have > want;
    }
    return true;
}

/** The format a mediate config file asks for that photo-slap has no decoder for. */
export function unplayableFormat(config: string): string | null {
    const flags = config.split('\n').map(line => line.trim());
    if (flags.includes('--jpeg-xl')) return 'JPEG XL';
    if (flags.some(flag => /^--output-format[\s=]+avif$/.test(flag))) return 'AVIF';
    return null;
}

export async function mediateStatus(
    dirs = searchDirs(process.env.PATH, os.homedir()),
    configFile = path.join(os.homedir(), '.config/mediate/config'),
): Promise<MediateStatus> {
    const command = await findMediate(dirs);
    if (!command) return { state: 'missing' };
    const stdout = await new Promise<string>(resolve => {
        execFile(command, ['--no-config', '--version'], { timeout: 15_000 }, (_err, out) => resolve(String(out)));
    });
    const version = /^mediate (\S+)/.exec(stdout)?.[1] ?? 'unknown';
    if (!isAtLeast(version, MIN_MEDIATE_VERSION)) return { state: 'old', version };
    const config = await fs.readFile(configFile, 'utf8').catch(() => '');
    return { state: 'ready', command, version, unplayable: unplayableFormat(config) };
}

/** A folder opened beside its own subfolder would be cleaned up twice. */
export function withoutNested(folders: string[]): string[] {
    const unique = [...new Set(folders)];
    return unique.filter(folder => !unique.some(other => other !== folder && isWithin(other, folder)));
}

export function mediateFlags(options: CleanupOptions): string[] {
    if (!options.convert) return ['--rename-only'];
    return [...(options.rename ? ['--rename'] : []), ...(options.skipRejected ? ['--skip-rejected'] : [])];
}

/** One word to the shell, whatever is in it. */
const quoted = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

export interface CleanupScript {
    command: string;
    folders: string[];
    options: CleanupOptions;
    /** This process: mediate must not start before it has gone. */
    pid: number;
    /** The `.app` to offer to open again; null in development. */
    app: string | null;
}

/**
 * The script Terminal runs. Bash 3.2, which is what macOS has.
 *
 * It is one function, read whole before any of it runs, because it deletes
 * itself first. mediate exits with 1 when some files failed and the rest went
 * through, which is a finished run; anything above that means it stopped
 * (toolchain missing, photo-slap opened again, Ctrl-C), and then the
 * remaining folders are left alone.
 */
export function cleanupScript({ command, folders, options, pid, app }: CleanupScript): string {
    // More than one folder: opened plainly, for its Resume button to bring back.
    const reopen = app && ['open', '-a', quoted(app), ...(folders.length === 1 ? ['--args', quoted(folders[0])] : [])].join(' ');
    return `#!/bin/bash
# Written by photo-slap for "Clean up with mediate". It deletes itself.

mediate=${quoted(command)}
folders=(${folders.map(quoted).join(' ')})
flags=(${mediateFlags(options).join(' ')})

run() {
    local folder code
    for folder in "\${folders[@]}"; do
        printf '\\n\\033[1m%s\\033[0m\\n' "$folder"
        "$mediate" "$folder" "\${flags[@]}" "$@"
        code=$?
        if [ "$code" -gt 1 ]; then return "$code"; fi
    done
    return 0
}

main() {
    local answer
    rm -f -- "$0"
    PATH="$PATH:$(dirname "$mediate")"
    clear 2>/dev/null
    if kill -0 ${pid} 2>/dev/null; then
        echo 'Waiting for photo-slap to close...'
        while kill -0 ${pid} 2>/dev/null; do sleep 0.2; done
    fi
    echo 'This is what mediate would do. Nothing has been changed yet.'
    if ! run --dry-run; then
        printf '\\nmediate stopped before it could say. Nothing has been changed.\\n'
    else
        printf '\\nGo ahead? [y/N] '
        read -r answer
        case "$answer" in
            [yY]|[yY][eE][sS])
                if run; then
                    printf '\\nFinished.\\n'
                else
                    printf '\\nmediate stopped early. What it had finished is kept.\\n'
                fi ;;
            *) echo 'Nothing has been changed.' ;;
        esac
    fi
${reopen ? `    printf '\\nOpen photo-slap again? [Y/n] '
    read -r answer
    case "$answer" in
        [nN]|[nN][oO]) ;;
        *) ${reopen} ;;
    esac
` : ''}}

main; exit
`;
}

/** The `.app` around a packaged executable, or null when there is none. */
export function appBundle(execPath: string): string | null {
    const bundle = path.resolve(execPath, '../../..');
    return bundle.endsWith('.app') ? bundle : null;
}

/**
 * Write the script and have it opened. Resolves to why it could not be, or
 * null, after which the caller quits.
 */
export async function openCleanup(
    script: CleanupScript, dir: string, open: (file: string) => Promise<string>,
): Promise<string | null> {
    if (script.folders.length === 0) return 'No folder is open.';
    if (!script.options.convert && !script.options.rename) return 'Nothing was chosen.';
    for (const folder of script.folders) {
        const stat = await fs.stat(folder).catch(() => null);
        if (!stat?.isDirectory()) return `${path.basename(folder)} can't be reached. Is its drive connected?`;
    }
    const file = path.join(dir, 'clean-up-with-mediate.command');
    // Removed first: an existing file would keep its own permissions.
    await fs.rm(file, { force: true });
    await fs.writeFile(file, cleanupScript(script), { mode: 0o700, flag: 'wx' });
    const failure = await open(file);
    if (!failure) return null;
    await fs.rm(file, { force: true });
    return failure;
}
