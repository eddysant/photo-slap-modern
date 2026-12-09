import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import { renameSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { scanLibraryHealth } from '../electron/libraryHealth';
import { createDeepVerifyCache } from '../electron/deepVerifyCache';

/*
 * A library on an external drive that goes away during a health scan — a
 * cable, a hub, an eject. To the scanner that is the library's folder
 * vanishing, which is what these tests do. Every failure in the scan used to
 * read as damage: the photos checked after the drive went were reported
 * corrupt and offered for quarantine, and a deep scan wrote "did not decode"
 * for each into deep-verify.json, so every later deep scan went on calling
 * those healthy photos corrupt without looking at them again.
 */
describe('a library that goes away during a health scan', () => {
    let base: string;
    let root: string;
    const COUNT = 24;

    beforeEach(async () => {
        base = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-health-dropout-'));
        root = path.join(base, 'Drive', 'Photos');
        await fs.mkdir(root, { recursive: true });
        const jpeg = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#4080c0' } }).jpeg().toBuffer();
        for (let i = 0; i < COUNT; i++) await fs.writeFile(path.join(root, `p${String(i).padStart(2, '0')}.jpg`), jpeg);
    });

    afterEach(async () => {
        await fs.rm(base, { recursive: true, force: true });
    });

    /**
     * The drive going away, all at once — as an unmount does. A rename, not
     * a recursive delete: `rm -rf` removes the photos one by one before the
     * folder, and in between the library is still there with some of its
     * photos gone, which is a different and genuine situation (files
     * deleted) that the scan rightly reports. A loaded CI runner landed
     * files in that window and failed the release build.
     */
    const unplug = () => renameSync(path.join(base, 'Drive'), path.join(base, 'Drive-unplugged'));

    /** Asked before each file: the drive goes once a few files are under way. */
    const unplugAfter = (n: number) => {
        let asked = 0;
        return () => {
            if (++asked === n) unplug();
            return false;
        };
    };

    for (const deep of [false, true]) {
        it(`reports no photo as damaged (${deep ? 'deep' : 'shallow'} scan)`, async () => {
            const verified = createDeepVerifyCache();
            const report = await scanLibraryHealth([root], { deep, verified, isCancelled: unplugAfter(3) });
            expect(report.issues.filter(i => i.category === 'corrupt').map(i => path.basename(i.path))).toEqual([]);
            expect(report.incomplete).toBe(true);
            expect(report.unreachable).toBeGreaterThan(0);
            expect(report.unreachable).toBeLessThanOrEqual(COUNT);
        });
    }

    /*
     * The case that poisons the cache: the file is there when the scan looks
     * at it and gone by the time its pixels are read. Timing an unplug to
     * land inside a decode is not something a test can do reliably, so the
     * decoder itself pulls the drive, as a real one would see it.
     */
    it('and remembers no failure for a photo whose drive went in the middle of decoding it', async () => {
        const verified = createDeepVerifyCache();
        let decodes = 0;
        const report = await scanLibraryHealth([root], {
            deep: true, verified,
            // Fails exactly when the bytes are no longer there to read, as a
            // real decoder does; the fifth decode is the moment the drive goes.
            decode: async filePath => {
                if (++decodes === 5) unplug();
                return fs.access(filePath).then(() => true, () => false);
            },
        });
        expect(decodes).toBeGreaterThanOrEqual(5);
        const failures = Object.entries(verified.entries()).filter(([, e]) => !e.ok);
        expect(failures.map(([p]) => path.basename(p))).toEqual([]);
        expect(report.issues.filter(i => i.category === 'corrupt')).toEqual([]);
        expect(report.incomplete).toBe(true);
    });

    it('while a photo that fails to decode in a library still there is remembered as a failure', async () => {
        const verified = createDeepVerifyCache();
        await scanLibraryHealth([root], { deep: true, verified, decode: async p => !p.endsWith('p07.jpg') });
        expect(Object.entries(verified.entries()).filter(([, e]) => !e.ok).map(([p]) => path.basename(p))).toEqual(['p07.jpg']);
    });

    it('a library already gone when the scan starts is said to be unreachable, not healthy', async () => {
        unplug();
        const report = await scanLibraryHealth([root], { deep: true, verified: createDeepVerifyCache() });
        expect(report.issues).toEqual([]);
        expect(report.incomplete).toBe(true);
    });

    it('a library that stays put is complete, and its broken photo is still corrupt', async () => {
        await fs.writeFile(path.join(root, 'broken.jpg'), 'not an image');
        const verified = createDeepVerifyCache();
        const report = await scanLibraryHealth([root], { deep: true, verified });
        expect(report.incomplete).toBe(false);
        expect(report.unreachable).toBe(0);
        expect(report.issues.filter(i => i.category === 'corrupt').map(i => path.basename(i.path))).toEqual(['broken.jpg']);
    });

    it('a deep failure in a library that is still there is still remembered', async () => {
        // The header reads; the pixel data does not.
        const good = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#808080' } }).jpeg().toBuffer();
        const cut = path.join(root, 'cut.jpg');
        await fs.writeFile(cut, good.subarray(0, Math.floor(good.length * 0.4)));
        const verified = createDeepVerifyCache();
        await scanLibraryHealth([root], { deep: true, verified });
        expect(verified.entries()[cut]?.ok).toBe(false);
    });
});
