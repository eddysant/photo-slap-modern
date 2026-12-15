import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ALREADY_THERE, moveFailureReason, moveFileInto, realIo, type MoveIo } from '../electron/moveFile';

let root: string;
let lib: string;
let keep: string;
let source: string;
const OLD = new Date('2020-01-02T03:04:05Z');

beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-move-'));
    lib = path.join(root, 'lib');
    keep = path.join(root, 'Keep');
    await fs.mkdir(lib);
    await fs.mkdir(keep);
    source = path.join(lib, 'clip.mp4');
    await fs.writeFile(source, Buffer.alloc(64 * 1024, 7));
    await fs.utimes(source, OLD, OLD);
});
afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
});

const errno = (code: string) => Object.assign(new Error(`${code}: something, '/some/full/path'`), { code });

/**
 * Two folders on one disk, made to behave like two drives: the direct rename
 * of the source is refused with EXDEV, as it is between volumes, and every
 * other call is real.
 */
function acrossDrives(overrides: Partial<MoveIo> = {}): MoveIo {
    return {
        ...realIo,
        flags: async () => 0,
        rename: (async (from: Parameters<typeof fs.rename>[0], to: Parameters<typeof fs.rename>[1]) => {
            if (from === source) throw errno('EXDEV');
            return fs.rename(from, to);
        }) as typeof fs.rename,
        ...overrides,
    };
}

const listing = async (dir: string) => (await fs.readdir(dir)).sort();

describe('moveFileInto', () => {
    it('renames within a drive', async () => {
        const result = await moveFileInto(source, keep);
        expect(result).toMatchObject({ ok: true, dest: path.join(keep, 'clip.mp4') });
        expect(await listing(lib)).toEqual([]);
    });

    it('keeps the modified time when it has to copy across drives', async () => {
        const result = await moveFileInto(source, keep, acrossDrives());
        expect(result).toMatchObject({ ok: true, dest: path.join(keep, 'clip.mp4'), crossVolume: true });
        const moved = await fs.stat(path.join(keep, 'clip.mp4'));
        expect(moved.mtime.getTime()).toBe(OLD.getTime());
        expect(moved.size).toBe(64 * 1024);
        expect(await listing(lib)).toEqual([]);
        expect(await listing(keep)).toEqual(['clip.mp4']); // no temp file left
    });

    it('takes the copy back when the original will not go, rather than leaving it in two places', async () => {
        const result = await moveFileInto(source, keep, acrossDrives({
            unlink: (async (p: Parameters<typeof fs.unlink>[0]) => {
                if (p === source) throw errno('EPERM');
                return fs.unlink(p);
            }) as typeof fs.unlink,
            flags: async () => 0x2, // uchg: Finder's Locked
        }));
        expect(result.ok).toBe(false);
        expect(result.error).toBe('it is locked (Get Info › Locked in Finder)');
        expect(await listing(keep)).toEqual([]);
        expect(await listing(lib)).toEqual(['clip.mp4']);
    });

    it('leaves nothing behind when the copy is cut short', async () => {
        const result = await moveFileInto(source, keep, acrossDrives({
            copyFile: (async (_from: unknown, to: Parameters<typeof fs.copyFile>[1]) => {
                await fs.writeFile(to, Buffer.alloc(100)); // the part that made it
                throw errno('ENOSPC');
            }) as typeof fs.copyFile,
        }));
        expect(result).toMatchObject({ ok: false, error: 'there is not enough space on that drive', code: 'ENOSPC' });
        expect(await listing(keep)).toEqual([]);
        expect(await listing(lib)).toEqual(['clip.mp4']);
    });

    it('never overwrites, before or after the copy', async () => {
        await fs.writeFile(path.join(keep, 'clip.mp4'), 'someone else');
        expect(await moveFileInto(source, keep, acrossDrives())).toMatchObject({ ok: false, error: ALREADY_THERE });

        await fs.rm(path.join(keep, 'clip.mp4'));
        // The name is taken while the copy is under way.
        const result = await moveFileInto(source, keep, acrossDrives({
            utimes: (async (...args: Parameters<typeof fs.utimes>) => {
                await fs.writeFile(path.join(keep, 'clip.mp4'), 'arrived meanwhile');
                return fs.utimes(...args);
            }) as typeof fs.utimes,
        }));
        expect(result).toMatchObject({ ok: false, error: ALREADY_THERE });
        expect(await fs.readFile(path.join(keep, 'clip.mp4'), 'utf8')).toBe('arrived meanwhile');
        expect(await listing(keep)).toEqual(['clip.mp4']);
        expect(await listing(lib)).toEqual(['clip.mp4']);
    });

    it('names a lock as a lock within a drive too, and never repeats the paths', async () => {
        const result = await moveFileInto(source, keep, {
            ...realIo,
            rename: (async () => { throw errno('EPERM'); }) as typeof fs.rename,
            flags: async () => 0x2,
        });
        expect(result.error).toBe('it is locked (Get Info › Locked in Finder)');
        expect(moveFailureReason('EPERM', false)).toBe('permission was denied');
        expect(moveFailureReason('EIO', false)).toBe('the move failed (EIO)');
        for (const code of ['EPERM', 'EACCES', 'ENOSPC', 'EROFS', 'ENOENT', 'EIO', undefined]) {
            expect(moveFailureReason(code, false)).not.toMatch(/\//);
        }
    });
});
