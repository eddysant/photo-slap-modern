import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { blockFromFlags, checkTrashable, readFlags, unlockFile, UF_IMMUTABLE, SF_IMMUTABLE } from '../electron/trashCheck';

describe('reading a lock from file flags', () => {
    it('tells Finder’s Locked from the system lock, and ignores the rest', () => {
        expect(blockFromFlags(0)).toBeNull();
        expect(blockFromFlags(0x8000)).toBeNull();               // hidden
        expect(blockFromFlags(UF_IMMUTABLE)).toBe('locked');
        expect(blockFromFlags(UF_IMMUTABLE | 0x8000)).toBe('locked');
        expect(blockFromFlags(SF_IMMUTABLE)).toBe('locked-system');
        expect(blockFromFlags(SF_IMMUTABLE | UF_IMMUTABLE)).toBe('locked-system');
    });
});

describe('checkTrashable', () => {
    let dir: string;
    beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-slap-trashcheck-')); });
    afterEach(() => {
        spawnSync('chflags', ['-R', 'nouchg', dir]);
        fs.chmodSync(dir, 0o700);
        for (const d of fs.readdirSync(dir)) { try { fs.chmodSync(path.join(dir, d), 0o700); } catch { /* a file */ } }
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('finds a read-only folder, once per folder, whatever the flags say', async () => {
        const ro = path.join(dir, 'ro');
        fs.mkdirSync(ro);
        fs.writeFileSync(path.join(ro, 'a.jpg'), 'x');
        fs.writeFileSync(path.join(dir, 'b.jpg'), 'x');
        fs.chmodSync(ro, 0o500);
        const checks = await checkTrashable([path.join(ro, 'a.jpg'), path.join(dir, 'b.jpg')], async () => new Map());
        expect(checks.map(c => c.block)).toEqual(['folder-read-only', null]);
    });

    it('takes a lock from the flags it is given, ahead of the folder', async () => {
        const p = path.join(dir, 'a.jpg');
        fs.writeFileSync(p, 'x');
        const checks = await checkTrashable([p], async () => new Map([[p, UF_IMMUTABLE]]));
        expect(checks).toEqual([{ path: p, block: 'locked' }]);
    });

    it.runIf(process.platform === 'darwin')('sees a real Finder lock, and unlocks it', async () => {
        const locked = path.join(dir, 'locked.jpg');
        const free = path.join(dir, 'free.jpg');
        fs.writeFileSync(locked, 'x');
        fs.writeFileSync(free, 'x');
        expect(spawnSync('chflags', ['uchg', locked]).status).toBe(0);

        const flags = await readFlags([free, locked]);
        expect(flags.get(locked)! & UF_IMMUTABLE).toBeTruthy();
        expect((await checkTrashable([free, locked])).map(c => c.block)).toEqual([null, 'locked']);

        expect(await unlockFile(locked)).toEqual({ ok: true });
        expect((await checkTrashable([locked]))[0].block).toBeNull();
    });

    it.runIf(process.platform === 'darwin')('reads flags for a batch, one file vanishing mid-way', async () => {
        const paths = Array.from({ length: 250 }, (_, i) => path.join(dir, `f${i}.jpg`));
        paths.forEach(p => fs.writeFileSync(p, 'x'));
        spawnSync('chflags', ['uchg', paths[7], paths[220]]);
        fs.rmSync(paths[3]);
        const flags = await readFlags(paths);
        expect(flags.has(paths[3])).toBe(false);
        expect(flags.size).toBe(249);
        expect(blockFromFlags(flags.get(paths[7])!)).toBe('locked');
        expect(blockFromFlags(flags.get(paths[220])!)).toBe('locked');
        expect(blockFromFlags(flags.get(paths[8])!)).toBeNull();
    });
});
