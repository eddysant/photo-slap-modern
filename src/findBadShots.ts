import { isPng, isScreenshot, suggest, type Suggestions } from './badShots';
import { scanPhotos } from './photoScan';
import { QUALITY_SIZE, type Quality } from './quality';
import { getPassingUrl } from './utils';
import type { QualityMessage, QualityRequest } from './workers/qualityWorker';

/** Matches `DERIVE_CONCURRENCY` in `electron/main.ts`. */
const LANES = 3;
const PNGS_AT_ONCE = 200;
const ASK_AT_ONCE = 500;

export interface BadShots {
    found: Suggestions;
    /** What each suggested file was when it was looked at. */
    stamps: Map<string, string>;
    /** Suggested before, and kept. */
    kept: string[];
    looked: number;
}

function createLook() {
    const worker = new Worker(new URL('./workers/qualityWorker.ts', import.meta.url), { type: 'module' });
    const waiting = new Map<number, (quality: Quality | null) => void>();
    let failed: Error | null = null;
    let next = 0;
    const answerAll = () => { for (const answer of waiting.values()) answer(null); waiting.clear(); };
    worker.onmessage = (e: MessageEvent<QualityMessage>) => {
        waiting.get(e.data.id)?.(e.data.quality);
        waiting.delete(e.data.id);
    };
    worker.onerror = e => { failed = new Error(e.message || 'The worker stopped'); answerAll(); };
    return {
        look: (path: string) => new Promise<Quality | null>(resolve => {
            if (failed) return resolve(null);
            const id = next++;
            waiting.set(id, resolve);
            worker.postMessage({ id, url: getPassingUrl(path, QUALITY_SIZE) } satisfies QualityRequest);
        }),
        get failed() { return failed; },
        stop: () => { worker.terminate(); answerAll(); },
    };
}

/**
 * Looks at every photo under the folders that has not been looked at before.
 * Stopped, it still answers with what it has: everything looked at so far.
 */
export async function findBadShots(
    roots: string[],
    { onProgress, isStopped }: { onProgress: (done: number, total: number, atOnce: number) => void; isStopped: () => boolean },
): Promise<BadShots> {
    const photos = (await window.api.scanDedupeFiles(roots, 'images')).filter(path => !/\.gif$/i.test(path));

    const sizes: Record<string, { w: number; h: number }> = {};
    const pngs = photos.filter(isPng);
    for (let i = 0; i < pngs.length && !isStopped(); i += PNGS_AT_ONCE) {
        Object.assign(sizes, await window.api.getFileDimensions(pngs.slice(i, i + PNGS_AT_ONCE)));
    }
    const screenshots = new Set(photos.filter(path => isScreenshot(path, sizes[path])));

    const looked = new Map<string, Quality>();
    const looker = createLook();
    let remembered: number | null = null;
    try {
        await scanPhotos<{ quality: Quality }>(photos.filter(path => !screenshots.has(path)), {
            kinds: ['quality'],
            look: async path => {
                const quality = await looker.look(path);
                return quality && { quality };
            },
            onFound: more => { for (const [path, { quality }] of more) if (quality) looked.set(path, quality); },
            onProgress: (done, total) => { remembered ??= done; onProgress(done, total, remembered); },
            isStopped: () => isStopped() || looker.failed !== null,
            lanes: LANES,
        });
        if (looker.failed) throw looker.failed;
    } finally {
        looker.stop();
    }

    const all = suggest(screenshots, looked, () => false);
    const paths = Object.values(all).flat();
    const stamps = new Map<string, string>();
    const kept: string[] = [];
    for (let i = 0; i < paths.length; i += ASK_AT_ONCE) {
        const notes = await window.api.getPhotoNotes('kept', paths.slice(i, i + ASK_AT_ONCE));
        for (const [path, stamp] of Object.entries(notes.stamps)) stamps.set(path, stamp);
        for (const [path, isKept] of Object.entries(notes.known)) if (isKept) kept.push(path);
    }
    const isKept = new Set(kept);
    return {
        found: suggest(screenshots, looked, path => isKept.has(path) || !stamps.has(path)),
        stamps, kept, looked: looked.size + screenshots.size,
    };
}
