import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findFreeUploadPath, receiveUpload, sanitizeUploadName, UPLOAD_EXTENSIONS } from '../electron/guestUpload';
import { SUPPORTED_EXTENSIONS } from '../electron/fileScanner';

describe('sanitizeUploadName', () => {
    it('keeps an ordinary photo name intact', () => {
        const result = sanitizeUploadName('IMG_4021.jpg');
        expect(result).toMatchObject({ ok: true, safeName: 'IMG_4021.jpg', stem: 'IMG_4021', ext: '.jpg', type: 'image' });
    });

    it('classifies videos by extension', () => {
        expect(sanitizeUploadName('clip.MP4')).toMatchObject({ ok: true, type: 'video', ext: '.mp4' });
        expect(sanitizeUploadName('clip.webm')).toMatchObject({ ok: true, type: 'video' });
    });

    it('refuses formats the slideshow cannot scan back', () => {
        // The rule, not the example: an accepted upload that a re-scan does
        // not recognise joins the running show and then disappears with
        // nothing to explain it. (.mov was once the case in point; it is
        // supported now, which is why the pair below are both still refused.)
        expect(sanitizeUploadName('clip.avi').ok).toBe(false);
        expect(sanitizeUploadName('clip.m4v').ok).toBe(false);
    });

    it('accepts the phone video formats the slideshow now plays', () => {
        // An iPhone shares .mov. Refusing it was the drift running the other
        // way: the show could have played it all along.
        expect(sanitizeUploadName('IMG_0001.mov').ok).toBe(true);
        expect(sanitizeUploadName('clip.mkv').ok).toBe(true);
    });

    it('strips any directory component from a traversal attempt', () => {
        const result = sanitizeUploadName('../../../../etc/cron.d/pwned.jpg');
        expect(result.ok).toBe(true);
        expect(result.ok && result.safeName).toBe('pwned.jpg');
        expect(result.ok && result.safeName).not.toContain('/');
        expect(result.ok && result.safeName).not.toContain('..');
    });

    it('strips a Windows-style directory component', () => {
        const result = sanitizeUploadName('C:\\Windows\\System32\\evil.png');
        expect(result.ok).toBe(true);
        expect(result.ok && result.safeName).not.toContain('\\');
        expect(result.ok && result.safeName).not.toContain(':');
    });

    it('replaces shell-significant and control characters', () => {
        const result = sanitizeUploadName('a;rm -rf $HOME`whoami`.jpg');
        expect(result.ok).toBe(true);
        expect(result.ok && result.safeName).toMatch(/^[\w.\- ]+$/);
    });

    it('refuses an extension that is not whitelisted media', () => {
        for (const name of ['payload.sh', 'photo.jpg.exe', 'index.html', 'notes.txt', 'archive.zip']) {
            expect(sanitizeUploadName(name).ok).toBe(false);
        }
    });

    it('refuses a name with no extension at all', () => {
        expect(sanitizeUploadName('photo').ok).toBe(false);
    });

    it('refuses a dotfile whose whole name is the extension', () => {
        // ".jpg" has no stem — it would create a hidden file the scanner skips
        expect(sanitizeUploadName('.jpg').ok).toBe(false);
    });

    it('refuses names that are only dots', () => {
        expect(sanitizeUploadName('..').ok).toBe(false);
        expect(sanitizeUploadName('.').ok).toBe(false);
    });

    it('refuses empty and non-string input', () => {
        expect(sanitizeUploadName('').ok).toBe(false);
        expect(sanitizeUploadName('   ').ok).toBe(false);
        expect(sanitizeUploadName(undefined as unknown as string).ok).toBe(false);
    });

    it('accepts every whitelisted extension', () => {
        for (const ext of UPLOAD_EXTENSIONS) {
            expect(sanitizeUploadName(`photo${ext}`).ok).toBe(true);
        }
    });

    it('accepts exactly what the library scanner supports', () => {
        // Guests must not be able to add a file that a re-scan would drop.
        expect([...UPLOAD_EXTENSIONS].sort()).toEqual([...SUPPORTED_EXTENSIONS].sort());
    });
});

describe('findFreeUploadPath', () => {
    const dir = '/library/guests';

    it('uses the plain name when nothing is there', async () => {
        const result = await findFreeUploadPath(dir, 'pic', '.jpg', async () => false);
        expect(result).toBe(path.join(dir, 'pic.jpg'));
    });

    it('never overwrites an existing file', async () => {
        const taken = new Set([path.join(dir, 'pic.jpg'), path.join(dir, 'pic-1.jpg')]);
        const result = await findFreeUploadPath(dir, 'pic', '.jpg', async c => taken.has(c));
        expect(result).toBe(path.join(dir, 'pic-2.jpg'));
    });
});

describe('receiveUpload', () => {
    let dir: string;
    beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-upload-')); });
    afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

    const exists = (p: string) => fs.access(p).then(() => true, () => false);
    async function* chunks(parts: Buffer[], failAfter?: number) {
        for (let i = 0; i < parts.length; i++) {
            if (failAfter === i) throw new Error('ECONNRESET');
            yield parts[i];
        }
    }
    const part = (n: number, fill: number) => Buffer.alloc(n, fill);

    it('writes the file as it arrives and publishes it under a free name', async () => {
        await fs.writeFile(path.join(dir, 'party.jpg'), 'already here');
        const result = await receiveUpload(chunks([part(1000, 1), part(500, 2)]), dir, 'party', '.jpg', 10_000, exists);
        expect(result).toEqual({ ok: true, dest: path.join(dir, 'party-1.jpg'), bytes: 1500 });
        expect((await fs.readFile(path.join(dir, 'party-1.jpg'))).length).toBe(1500);
        expect(await fs.readFile(path.join(dir, 'party.jpg'), 'utf8')).toBe('already here');
        expect((await fs.readdir(dir)).sort()).toEqual(['party-1.jpg', 'party.jpg']);
    });

    it('stops at the cap and leaves nothing behind', async () => {
        let pulled = 0;
        async function* endless() { for (; ;) { pulled++; yield part(1000, 3); } }
        const result = await receiveUpload(endless(), dir, 'big', '.mp4', 2500, exists);
        expect(result).toMatchObject({ ok: false, status: 413 });
        expect(pulled).toBe(3); // stopped reading, not merely discarded
        expect(await fs.readdir(dir)).toEqual([]);
    });

    it('never leaves a half-received file under a real name', async () => {
        const result = await receiveUpload(chunks([part(1000, 4), part(1000, 5)], 1), dir, 'cut', '.jpg', 10_000, exists);
        expect(result).toMatchObject({ ok: false, status: 500 });
        expect(await fs.readdir(dir)).toEqual([]);
    });

    it('refuses an empty upload', async () => {
        expect(await receiveUpload(chunks([]), dir, 'empty', '.jpg', 10_000, exists)).toMatchObject({ ok: false, status: 413 });
        expect(await fs.readdir(dir)).toEqual([]);
    });
});
