/**
 * A small log file the app keeps for itself, in its own settings folder.
 *
 * Main's console goes nowhere in a packaged app, so the reasons behind
 * failures that reach the user as a one-line toast — the Trash refusing a
 * file, the window's renderer dying — were simply lost. This keeps them: one
 * JSON object per line, so a line can be read by eye or by a script.
 *
 * What goes in is chosen to be safe to share. File names and folder paths are
 * the user's business and are left out; what is logged is what explains a
 * failure — error codes, a drive's format, permissions, a file's extension.
 * Capped at about a megabyte with one older file kept, because a photo frame
 * can run for weeks.
 */
import fs from 'node:fs';
import path from 'node:path';

export const LOG_MAX_BYTES = 1_000_000;

export interface AppLog {
    readonly file: string;
    write: (event: string, data?: Record<string, unknown>) => void;
}

export function createAppLog(dir: string, maxBytes = LOG_MAX_BYTES, now: () => Date = () => new Date()): AppLog {
    const file = path.join(dir, 'photo-slap.log');
    const older = `${file}.1`;
    return {
        file,
        write(event, data = {}) {
            try {
                fs.mkdirSync(dir, { recursive: true });
                const line = JSON.stringify({ t: now().toISOString(), event, ...data }) + '\n';
                let size = 0;
                try { size = fs.statSync(file).size; } catch { /* no log yet */ }
                if (size + line.length > maxBytes) fs.renameSync(file, older);
                fs.appendFileSync(file, line);
            } catch {
                // A log that cannot be written must never take the app down with it.
            }
        },
    };
}
