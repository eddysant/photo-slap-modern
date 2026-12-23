// The build with GPU support, though this uses the processor: the upscaler
// needs that one, and it is 18MB, so the app carries it once.
import * as ort from 'onnxruntime-web/jspi';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.jspi.wasm?url';
import modelUrl from '../assets/yolox_nano.onnx?url';
import { chooseSubject, DETECT_SIZE, readDetections, toModelInput, type SubjectBox } from '../subject';
import { getDisplayUrl } from '../utils';

// Finds a photo's subject off the main thread, one photo at a time, from the
// small variant main derives for it. Everything it needs ships with the app.

export interface SubjectRequest { path: string }
/** `box` is null when there is no subject, or the photo could not be read. */
export interface SubjectMessage { path: string; box: SubjectBox | null }

const bytes = async (url: string) => (await fetch(url)).arrayBuffer();

const session = (async () => {
    const [wasm, model] = await Promise.all([bytes(wasmUrl), bytes(modelUrl)]);
    ort.env.wasm.numThreads = 1; // threads need cross-origin isolation, which media:// would not survive
    ort.env.wasm.wasmBinary = wasm;
    return ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
})();
// Thrown where the page hears of it (`onerror`), once; every photo after it is
// answered "no subject".
session.catch(e => { setTimeout(() => { throw e; }); });

const canvas = new OffscreenCanvas(DETECT_SIZE, DETECT_SIZE);
const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

async function find(path: string): Promise<SubjectBox | null> {
    const model = await session;
    const res = await fetch(getDisplayUrl(path, DETECT_SIZE));
    if (!res.ok) return null;
    const photo = await createImageBitmap(await res.blob());
    const aspect = photo.width / photo.height;
    const fit = DETECT_SIZE / Math.max(photo.width, photo.height);
    const w = Math.max(1, Math.round(photo.width * fit));
    const h = Math.max(1, Math.round(photo.height * fit));
    ctx.fillStyle = 'rgb(114, 114, 114)';
    ctx.fillRect(0, 0, DETECT_SIZE, DETECT_SIZE);
    ctx.drawImage(photo, 0, 0, w, h);
    photo.close();
    const input = new ort.Tensor('float32', toModelInput(ctx.getImageData(0, 0, DETECT_SIZE, DETECT_SIZE).data), [1, 3, DETECT_SIZE, DETECT_SIZE]);
    const output = (await model.run({ [model.inputNames[0]]: input }))[model.outputNames[0]];
    return chooseSubject(readDetections(output.data as Float32Array, w, h), aspect);
}

let queue = Promise.resolve();
self.onmessage = (e: MessageEvent<SubjectRequest>) => {
    const { path } = e.data;
    queue = queue.then(async () => {
        const box = await find(path).catch(() => null);
        (self as unknown as { postMessage(m: SubjectMessage): void }).postMessage({ path, box });
    });
};
