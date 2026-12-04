import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppLog } from '../electron/appLog';
import { parseMountTable, mountFor, redactMessage, parseLsFlags, diagnoseTrashFailure } from '../electron/trashDiagnosis';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-slap-log-')); });
afterEach(() => {
    try { fs.chmodSync(path.join(dir, 'locked'), 0o700); } catch { /* not made */ }
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('the app log', () => {
    it('writes one JSON object per line, with a time and the event', () => {
        const log = createAppLog(dir, 1000, () => new Date('2026-12-03T10:00:00Z'));
        log.write('app-start', { version: '1.16.0' });
        log.write('trash-failed', { ext: '.jpg' });
        const lines = fs.readFileSync(log.file, 'utf8').trim().split('\n').map(l => JSON.parse(l));
        expect(lines).toEqual([
            { t: '2026-12-03T10:00:00.000Z', event: 'app-start', version: '1.16.0' },
            { t: '2026-12-03T10:00:00.000Z', event: 'trash-failed', ext: '.jpg' },
        ]);
    });

    it('rolls over to one older file instead of growing for weeks', () => {
        const log = createAppLog(dir, 200);
        for (let i = 0; i < 20; i++) log.write('tick', { i, pad: 'x'.repeat(20) });
        expect(fs.statSync(log.file).size).toBeLessThanOrEqual(200);
        expect(fs.existsSync(`${log.file}.1`)).toBe(true);
        expect(fs.readdirSync(dir).sort()).toEqual(['photo-slap.log', 'photo-slap.log.1']);
    });

    it('never throws, even where it cannot write', () => {
        // A path *under a regular file*, which cannot hold a directory: it
        // fails as ENOTDIR at once on every platform. Not a path under /proc,
        // where Node's recursive mkdirSync never returns on Linux — a sync
        // call nothing can interrupt, which hung CI for six hours a run.
        const blocked = path.join(dir, 'a-file');
        fs.writeFileSync(blocked, 'x');
        const log = createAppLog(path.join(blocked, 'nested'));
        expect(() => log.write('x')).not.toThrow();
    });
});

describe('reading the mount table', () => {
    const table = [
        '/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)',
        '/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect)',
        '/dev/disk4s1 on /Volumes/Extreme SSD (exfat, local, nodev, nosuid, noowners)',
        'map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)',
    ].join('\n');

    it('keeps a mount point with spaces in it whole', () => {
        const m = parseMountTable(table).find(x => x.device === '/dev/disk4s1');
        expect(m).toEqual({ device: '/dev/disk4s1', mountPoint: '/Volumes/Extreme SSD', fsType: 'exfat', readOnly: false, options: ['local', 'nodev', 'nosuid', 'noowners'] });
    });

    it('notices a read-only mount', () => {
        expect(parseMountTable(table)[0].readOnly).toBe(true);
    });

    it('finds the volume a file is on, the most specific one first', () => {
        const mounts = parseMountTable(table);
        expect(mountFor('/Volumes/Extreme SSD/Photos/a.jpg', mounts)?.fsType).toBe('exfat');
        expect(mountFor('/System/Volumes/Data/Users/x/a.jpg', mounts)?.mountPoint).toBe('/System/Volumes/Data');
        expect(mountFor('/Volumes/Extreme SSD2/a.jpg', mounts)?.mountPoint).toBe('/');
    });
});

describe('keeping names out of the log', () => {
    it('takes the file name out of the OS message, which quotes it', () => {
        expect(redactMessage('“Holiday 042.jpg” couldn’t be moved to the trash because you don’t have permission to access it.', '/Volumes/X/Holiday 042.jpg'))
            .toBe('“…” couldn’t be moved to the trash because you don’t have permission to access it.');
    });

    it('takes paths out wherever they appear', () => {
        expect(redactMessage("EACCES: permission denied, rename '/Volumes/X/Private/a.jpg'", '/Volumes/X/Private/a.jpg'))
            .not.toMatch(/Private|a\.jpg/);
    });
});

describe('ls flags', () => {
    it('reads the flags column of ls -lO', () => {
        expect(parseLsFlags('-rw-r--r--@ 1 eddy  staff  uchg 2048 Dec  3 10:00 /x/a.jpg')).toBe('uchg');
        expect(parseLsFlags('-rw-r--r--  1 eddy  staff  - 2048 Dec  3 10:00 /x/a.jpg')).toBe('-');
    });
});

describe('diagnoseTrashFailure', () => {
    it('says what tells the causes apart, and nothing about the file’s name or folders', async () => {
        const locked = path.join(dir, 'locked');
        fs.mkdirSync(locked);
        const file = path.join(locked, 'Secret Holiday Name.jpg');
        fs.writeFileSync(file, 'x');
        fs.chmodSync(locked, 0o500);
        const err = Object.assign(new Error(`“Secret Holiday Name.jpg” couldn’t be moved to the trash because you don’t have permission to access it.`), { code: 'EACCES', errno: -13 });

        const d = await diagnoseTrashFailure(file, err);

        expect(d.parentWritable).toBe(false);
        expect(d.ext).toBe('.jpg');
        expect(d.error.code).toBe('EACCES');
        expect(d.file).toMatchObject({ exists: true });
        expect(d.processUid).toBe(process.getuid!());
        expect(d.volume?.fsType).toBeTruthy();
        const json = JSON.stringify(d);
        expect(json).not.toMatch(/Secret|Holiday/);
        expect(json).not.toContain(dir);
    });
});
