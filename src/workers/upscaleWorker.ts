import * as ort from 'onnxruntime-web/jspi';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.jspi.wasm?url';
import modelUrl from '../assets/upscale_x4.onnx?url';
import { fromPlanes, isSeeThrough, MODEL_SCALE, MODEL_SHARE, planTiles, toPlanes } from '../upscale';
import { getDisplayUrl } from '../utils';

// Enlarges small photos on the GPU, a tile at a time. On the processor it
// would be half a minute a photo, so without a GPU it says so and stops.

/**
 * `dim` is the longest side wanted; `key` is main's, and is handed back.
 * `photo` is the page's, and names the photo as it was when it was asked for.
 */
export interface UpscaleJob { path: string; photo: string; key: string; dim: number }
export type UpscaleMessage =
    | { type: 'no-gpu' }
    /** The GPU stopped answering: this worker is no more use. */
    | { type: 'lost' }
    /** `jpeg` is null when this photo cannot be enlarged. */
    | { type: 'done'; job: UpscaleJob; jpeg: ArrayBuffer | null };

const post = (m: UpscaleMessage, transfer: Transferable[] = []) =>
    (self as unknown as { postMessage(m: UpscaleMessage, t: Transferable[]): void }).postMessage(m, transfer);
const bytes = async (url: string) => (await fetch(url)).arrayBuffer();

const session = (async () => {
    if (!await navigator.gpu?.requestAdapter()) return null;
    const [wasm, model] = await Promise.all([bytes(wasmUrl), bytes(modelUrl)]);
    ort.env.wasm.numThreads = 1; // as in subjectWorker
    ort.env.wasm.wasmBinary = wasm;
    return ort.InferenceSession.create(model, {
        executionProviders: ['webgpu'],
        // Handed to the GPU a few steps at a time, so the show's own frames get
        // in between.
        extra: { ep: { webgpuexecutionprovider: { maxNumPendingDispatches: '4' } } },
    });
})();
// Thrown where the page hears of it (`onerror`).
session.then(model => { if (!model) post({ type: 'no-gpu' }); }, e => { setTimeout(() => { throw e; }); });

class GpuLost extends Error { }

const context = (canvas: OffscreenCanvas) => canvas.getContext('2d', { willReadFrequently: true })!;

async function enlarge(path: string, dim: number): Promise<ArrayBuffer | null> {
    const model = await session;
    if (!model) return null;
    // Through main for its orientation, and for a HEIC; it is small enough
    // that no size asked for would shrink it.
    const res = await fetch(getDisplayUrl(path));
    if (!res.ok) return null;
    const photo = await createImageBitmap(await res.blob());
    const { width, height } = photo;
    const small = context(new OffscreenCanvas(width, height));
    small.drawImage(photo, 0, 0);
    photo.close();
    if (isSeeThrough(small.getImageData(0, 0, width, height).data)) return null;

    const scale = dim / Math.max(width, height);
    const keep = scale <= 2 ? 2 : MODEL_SCALE;
    const large = context(new OffscreenCanvas(width * keep, height * keep));
    for (const tile of planTiles(width, height)) {
        const { seen } = tile;
        const input = new ort.Tensor('float32', toPlanes(small.getImageData(seen.x, seen.y, seen.w, seen.h).data), [1, 3, seen.h, seen.w]);
        const planes = await model.run({ [model.inputNames[0]]: input })
            .then(result => result[model.outputNames[0]].getData(true) as Promise<Float32Array>)
            .catch(e => { throw new GpuLost(String(e)); });
        const pixels = fromPlanes(planes, tile, keep);
        large.putImageData(new ImageData(pixels, tile.w * keep, tile.h * keep), tile.x * keep, tile.y * keep);
    }

    const out = new OffscreenCanvas(Math.round(width * scale), Math.round(height * scale));
    const ctx = out.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(small.canvas, 0, 0, out.width, out.height);
    ctx.globalAlpha = MODEL_SHARE;
    ctx.drawImage(large.canvas, 0, 0, out.width, out.height);
    return (await out.convertToBlob({ type: 'image/jpeg', quality: 0.92 })).arrayBuffer();
}

let waiting: UpscaleJob[] = [];
let busy = false;
/** Under way, or the last one finished: the page may ask for it again before it has heard. */
let latest: UpscaleJob | null = null;

/**
 * Each message is everything still wanted, nearest first, and replaces the
 * last: a photo the show has passed is not started. One that has been started
 * is finished, or a show faster than the GPU would start every photo and
 * finish none; its copy is there the next time round.
 */
self.onmessage = async (e: MessageEvent<UpscaleJob[]>) => {
    waiting = e.data.filter(job => job.key !== latest?.key || job.dim !== latest.dim);
    if (busy) return;
    busy = true;
    for (let job = waiting.shift(); job; job = waiting.shift()) {
        latest = job;
        try {
            const jpeg = await enlarge(job.path, job.dim);
            post({ type: 'done', job, jpeg }, jpeg ? [jpeg] : []);
        } catch (err) {
            console.warn('A photo could not be enlarged:', err);
            post(err instanceof GpuLost ? { type: 'lost' } : { type: 'done', job, jpeg: null });
        }
    }
    busy = false;
};
