import { fingerprintOf, SIDE } from '../photoMatch';
import { getDisplayUrl } from '../utils';

// Fingerprinting off the main thread: fetch a 256px variant of each image
// over media:// (32x32 is all that is kept — decoding full-resolution
// originals made big-library scans ~30x slower), decode, and downscale on an
// OffscreenCanvas.

export interface PHashRequest {
    paths: string[];
}

export type PHashMessage =
    | { type: 'progress'; done: number; total: number }
    // A batch as it is made, so a scan that is cancelled keeps what it
    // hashed: the caller stores these while `done` still carries everything.
    | { type: 'hashes'; hashes: { path: string; hash: string }[] }
    | { type: 'done'; hashes: { path: string; hash: string }[] };

const BATCH = 25;
/** Matches `DERIVE_CONCURRENCY` in `electron/main.ts`. */
const IN_FLIGHT = 3;

const post = (msg: PHashMessage) =>
    (self as unknown as { postMessage(m: PHashMessage): void }).postMessage(msg);

self.onmessage = async (e: MessageEvent<PHashRequest>) => {
    const { paths } = e.data;
    const hashes: { path: string; hash: string }[] = [];

    const canvas = new OffscreenCanvas(SIDE, SIDE);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
        post({ type: 'done', hashes });
        return;
    }

    ctx.imageSmoothingQuality = 'high';

    let done = 0;
    let handedOver = 0;
    const handOver = () => {
        if (hashes.length === handedOver) return;
        post({ type: 'hashes', hashes: hashes.slice(handedOver) });
        handedOver = hashes.length;
    };
    const hashOne = async (filePath: string) => {
        try {
            const res = await fetch(getDisplayUrl(filePath, 256));
            if (res.ok) {
                const bitmap = await createImageBitmap(await res.blob());
                // Drawn and read back with no await in between, so the
                // requests in flight can share the one canvas.
                ctx.clearRect(0, 0, SIDE, SIDE);
                ctx.drawImage(bitmap, 0, 0, SIDE, SIDE);
                const ratio = bitmap.width / bitmap.height;
                bitmap.close();
                hashes.push({ path: filePath, hash: fingerprintOf(ctx.getImageData(0, 0, SIDE, SIDE).data, ratio) });
            }
        } catch {
            // Unreadable or undecodable image — skip it.
        }
        done++;
        if (done % 10 === 0 || done === paths.length) {
            post({ type: 'progress', done, total: paths.length });
        }
        if (done % BATCH === 0) handOver();
    };
    // Several requests in flight, as many as main derives at once: nearly
    // all the time per photo is main shrinking it to 256px, and one request
    // at a time left two of its three derive slots idle — 45ms a camera
    // photo, over half an hour for 50,000. Order does not matter here; the
    // grouping puts the hashes back in scan order.
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, paths.length) }, async () => {
        while (next < paths.length) await hashOne(paths[next++]);
    }));
    handOver();

    post({ type: 'done', hashes });
};
