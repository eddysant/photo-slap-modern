import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
    MIN_MEDIATE_VERSION, appBundle, cleanupScript, isAtLeast, mediateFlags, mediateStatus, openCleanup,
    searchDirs, unplayableFormat, withoutNested, type CleanupScript,
} from '../electron/mediateCleanup';

let tmp: string;
beforeEach(async () => { tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "photo-slap it's-"))); });
afterEach(async () => { await fs.rm(tmp, { recursive: true, force: true }); });

const executable = (file: string, body: string) => fs.writeFile(file, `#!/bin/bash\n${body}\n`, { mode: 0o755 });

/** A pid nothing has: a process that has already been and gone. */
const gonePid = () => spawnSync('true').pid;

const all = { convert: true, rename: true, skipRejected: true };

describe('what mediate is asked to do', () => {
    it('turns the choices into flags', () => {
        expect(mediateFlags(all)).toEqual(['--rename', '--skip-rejected']);
        expect(mediateFlags({ ...all, rename: false })).toEqual(['--skip-rejected']);
        expect(mediateFlags({ convert: true, rename: false, skipRejected: false })).toEqual([]);
        // Rejects are only left out of converting, so there is nothing to skip.
        expect(mediateFlags({ ...all, convert: false })).toEqual(['--rename-only']);
    });

    it('does a folder once when it is open beside its own subfolder', () => {
        expect(withoutNested(['/a/b', '/a', '/ab', '/a'])).toEqual(['/a', '/ab']);
    });
});

describe('finding mediate', () => {
    it('looks where Homebrew and pipx put it, since Finder gives an app no PATH', () => {
        expect(searchDirs('/usr/bin:/opt/homebrew/bin:.', '/Users/me'))
            .toEqual(['/usr/bin', '/opt/homebrew/bin', '/usr/local/bin', '/Users/me/.local/bin']);
        expect(searchDirs(undefined, '/Users/me')[0]).toBe('/opt/homebrew/bin');
    });

    it('compares versions as numbers', () => {
        expect(isAtLeast('0.29.0', '0.29.0')).toBe(true);
        expect(isAtLeast('0.30', '0.29.0')).toBe(true);
        expect(isAtLeast('1.0.0', '0.29.0')).toBe(true);
        expect(isAtLeast('0.9.0', '0.29.0')).toBe(false);
        expect(isAtLeast('0.28.9', '0.29.0')).toBe(false);
        expect(isAtLeast('unknown', '0.29.0')).toBe(false);
    });

    it('says when there is none, when it is too old, and when it is ready', async () => {
        const config = path.join(tmp, 'config');
        const status = () => mediateStatus([path.join(tmp, 'nowhere'), tmp], config);
        expect(await status()).toEqual({ state: 'missing' });
        await fs.mkdir(path.join(tmp, 'mediate'));
        expect(await status()).toEqual({ state: 'missing' }); // a folder of that name
        await fs.rmdir(path.join(tmp, 'mediate'));

        const command = path.join(tmp, 'mediate');
        await executable(command, 'echo "mediate 0.26.0"');
        expect(await status()).toEqual({ state: 'old', version: '0.26.0' });
        await executable(command, 'echo broken >&2; exit 1');
        expect(await status()).toEqual({ state: 'old', version: 'unknown' });
        await executable(command, `echo "mediate ${MIN_MEDIATE_VERSION}"`);
        const ready = { state: 'ready', command, version: MIN_MEDIATE_VERSION };
        expect(await status()).toEqual({ ...ready, unplayable: null });
        await fs.writeFile(config, '--jpeg-xl\n');
        expect(await status()).toEqual({ ...ready, unplayable: 'JPEG XL' });
    });

    it('notices a config that saves photos as something this app cannot show', () => {
        expect(unplayableFormat('# --jpeg-xl\n--workers 4')).toBeNull();
        expect(unplayableFormat('--output-format webp')).toBeNull();
        expect(unplayableFormat('--output-format avif')).toBe('AVIF');
        expect(unplayableFormat(' --output-format=avif ')).toBe('AVIF');
    });
});

describe('the script Terminal runs', () => {
    let folder: string, script: CleanupScript;

    beforeEach(async () => {
        folder = path.join(tmp, `it's "$HOME" & \`co\``);
        await fs.mkdir(folder);
        const bin = path.join(tmp, 'bin');
        await fs.mkdir(bin);
        // Each call is a line of the log; exit codes are read from a file, one a call.
        await executable(path.join(bin, 'mediate'),
            'printf "%s|" "$@" >> "$LOG"; echo >> "$LOG"\n' +
            'code=$(head -n 1 "$CODES" 2>/dev/null); sed 1d "$CODES" > "$CODES.next" 2>/dev/null; mv "$CODES.next" "$CODES"\n' +
            'exit ${code:-0}');
        await executable(path.join(bin, 'open'), 'printf "open|" >> "$LOG"; printf "%s|" "$@" >> "$LOG"; echo >> "$LOG"');
        script = {
            command: path.join(bin, 'mediate'), folders: [folder], options: all, pid: gonePid(),
            app: "/Applications/it's photo-slap.app",
        };
    });

    const start = async (change: Partial<CleanupScript>, codes: number[] = []) => {
        const file = path.join(tmp, 'run.command');
        await fs.writeFile(file, cleanupScript({ ...script, ...change }), { mode: 0o700 });
        await fs.writeFile(path.join(tmp, 'codes'), codes.map(c => `${c}\n`).join(''));
        await fs.rm(path.join(tmp, 'log'), { force: true });
        const child = spawn(file, [], {
            env: {
                ...process.env, PATH: `${path.join(tmp, 'bin')}:/usr/bin:/bin`, HOME: '/nonexistent',
                LOG: path.join(tmp, 'log'), CODES: path.join(tmp, 'codes'),
            },
        });
        let out = '';
        child.stdout.on('data', d => { out += d; });
        child.stderr.on('data', d => { out += d; });
        const done = new Promise<void>(resolve => child.on('close', () => resolve()));
        return { file, child, done, out: () => out };
    };
    const log = async () => (await fs.readFile(path.join(tmp, 'log'), 'utf8').catch(() => '')).split('\n').filter(Boolean);
    const run = async (answers: string, change: Partial<CleanupScript> = {}, codes: number[] = []) => {
        const started = await start(change, codes);
        started.child.stdin.end(answers);
        await started.done;
        await expect(fs.access(started.file)).rejects.toThrow(); // it cleans up after itself
        return { calls: await log(), out: started.out() };
    };

    it('shows a dry run, asks, does it, and opens the app on the same folder', async () => {
        const { calls, out } = await run('y\ny\n');
        expect(calls).toEqual([
            `${folder}|--rename|--skip-rejected|--dry-run|`,
            `${folder}|--rename|--skip-rejected|`,
            `open|-a|/Applications/it's photo-slap.app|--args|${folder}|`,
        ]);
        expect(out).toContain('Finished.');
        expect(out).not.toContain('Waiting');
    });

    it('changes nothing for any other answer, or for none', async () => {
        for (const answer of ['\n', 'n\n', 'maybe\n', '']) {
            const { calls, out } = await run(answer);
            expect(calls[0]).toContain('--dry-run');
            expect(calls.filter(c => !c.includes('--dry-run') && !c.startsWith('open'))).toEqual([]);
            expect(out).toContain('Nothing has been changed.');
        }
    });

    it('leaves the app closed when told to, and does not offer it in development', async () => {
        expect((await run('n\nn\n')).calls).toHaveLength(1);
        const development = await run('n\n', { app: null });
        expect(development.calls).toHaveLength(1);
        expect(development.out).not.toContain('Open photo-slap');
    });

    it('goes through every folder, and opens the app without choosing one', async () => {
        const other = path.join(tmp, 'other');
        const { calls } = await run('YES\n\n', { folders: [folder, other], options: { ...all, convert: false } });
        expect(calls).toEqual([
            `${folder}|--rename-only|--dry-run|`, `${other}|--rename-only|--dry-run|`,
            `${folder}|--rename-only|`, `${other}|--rename-only|`,
            "open|-a|/Applications/it's photo-slap.app|",
        ]);
    });

    it('does not ask when mediate could not look', async () => {
        const { calls, out } = await run('n\n', { folders: [folder, tmp] }, [2]);
        expect(calls).toHaveLength(1);
        expect(out).not.toContain('Go ahead?');
        expect(out).toContain('Nothing has been changed.');
    });

    it('carries on past files that failed, and stops when mediate does', async () => {
        const folders = [folder, tmp];
        const failedFiles = await run('y\nn\n', { folders }, [1, 1, 1, 1]);
        expect(failedFiles.calls).toHaveLength(4);
        expect(failedFiles.out).toContain('Finished.');
        const interrupted = await run('y\nn\n', { folders }, [0, 0, 130]);
        expect(interrupted.calls).toHaveLength(3);
        expect(interrupted.out).toContain('stopped early');
    });

    it('waits for photo-slap to be gone before mediate starts', async () => {
        const app = spawn('sleep', ['60']);
        const started = await start({ pid: app.pid! });
        await new Promise(r => setTimeout(r, 700));
        expect(await log()).toEqual([]);
        expect(started.out()).toContain('Waiting for photo-slap to close');
        app.kill();
        started.child.stdin.end('n\nn\n');
        await started.done;
        expect(await log()).toHaveLength(1);
    });
});

describe('handing over', () => {
    const script = (change: Partial<CleanupScript> = {}): CleanupScript =>
        ({ command: '/bin/mediate', folders: [tmp], options: all, pid: 1, app: null, ...change });

    it('opens a script only this user can read, replacing one left behind', async () => {
        const file = path.join(tmp, 'clean-up-with-mediate.command');
        await fs.writeFile(file, 'old', { mode: 0o666 });
        const opened: string[] = [];
        expect(await openCleanup(script(), tmp, async f => { opened.push(f); return ''; })).toBeNull();
        expect(opened).toEqual([file]);
        expect((await fs.stat(file)).mode & 0o777).toBe(0o700);
        expect(await fs.readFile(file, 'utf8')).toContain('--skip-rejected');
    });

    it('says why it could not, and leaves nothing behind', async () => {
        const refuse = async () => 'no Terminal';
        expect(await openCleanup(script(), tmp, refuse)).toBe('no Terminal');
        expect(await fs.readdir(tmp)).toEqual([]);
    });

    it('does not start on a folder that is not there, or with nothing to do', async () => {
        const open = async () => { throw new Error('opened'); };
        expect(await openCleanup(script({ folders: [path.join(tmp, 'gone')] }), tmp, open)).toMatch(/^gone can't be reached/);
        expect(await openCleanup(script({ folders: [] }), tmp, open)).toBeTruthy();
        expect(await openCleanup(script({ options: { convert: false, rename: false, skipRejected: true } }), tmp, open)).toBeTruthy();
    });

    it('finds the app to open again', () => {
        expect(appBundle('/Applications/photo-slap.app/Contents/MacOS/photo-slap')).toBe('/Applications/photo-slap.app');
        expect(appBundle('/usr/lib/electron/electron')).toBeNull();
    });
});
