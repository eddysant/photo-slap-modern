/**
 * A settings folder of the run's own, for every script that launches the app.
 *
 * The scripts used to borrow the user's real settings folder — seed it, run,
 * and restore it afterwards — and a run that never reached its restore left
 * the seed behind. That happened: a session ended in the middle of the e2e,
 * the run was killed, and the user's photo-slap then ran on the shuffle
 * launch's seed (shuffle on, 1.5s slides) without anyone having chosen it.
 * Moving the backup to disk only moved the hazard: a backup found days later
 * would have been restored over everything the user had done since.
 *
 * The app now takes `PHOTO_SLAP_USER_DATA` (read in electron/main.ts before
 * the settings store or the single-instance lock), so a run never touches
 * the real folder at all. That also means a run no longer needs the user's
 * own photo-slap closed: the lock lives in the settings folder too.
 *
 * @param {string} label shows up in the temp folder's name
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function isolatedUserData(label) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `photo-slap-${label}-userdata-`));
    let removed = false;
    const cleanup = () => {
        if (removed) return;
        removed = true;
        // The app may still be flushing its caches on the way out, which
        // races the removal (ENOTEMPTY, seen in CI once every check had
        // passed). A temp folder left behind is harmless; failing a green
        // run over it is not.
        try {
            fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
        } catch (e) {
            console.warn(`Left the run's settings folder behind (${e.code ?? e.message}): ${dir}`);
        }
    };
    process.on('exit', cleanup);
    return {
        dir,
        /** Where the app's settings live for this run. Seed it freely. */
        cfg: path.join(dir, 'config.json'),
        /** Spread into the launched app's environment. */
        env: {
            PHOTO_SLAP_USER_DATA: dir,
            // The models the app fetches, from this checkout: same checksums, no network.
            PHOTO_SLAP_MODELS_URL: new URL('../models/', import.meta.url).href,
        },
        cleanup,
        /** The old name, so a `finally` written for the guard still reads right. */
        restore: cleanup,
    };
}
