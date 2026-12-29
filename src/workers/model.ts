// The build with GPU support, though this uses the processor: the upscaler
// needs that one, and it is 18MB, so the app carries it once.
import * as ort from 'onnxruntime-web/jspi';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.jspi.wasm?url';

const bytes = async (url: string) => (await fetch(url)).arrayBuffer();
let runtime: Promise<void> | null = null;

/** A model with one input and one output, loaded when it is first asked. For a worker: it holds the thread for as long as it takes. */
export function openModel(modelUrl: string) {
    let session: Promise<ort.InferenceSession> | null = null;
    const load = async () => {
        runtime ??= bytes(wasmUrl).then(wasm => {
            ort.env.wasm.numThreads = 1; // threads need cross-origin isolation, which media:// would not survive
            ort.env.wasm.wasmBinary = wasm;
        });
        const [model] = await Promise.all([bytes(modelUrl), runtime]);
        return ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
    };
    return async (input: Float32Array | BigInt64Array, shape: number[]): Promise<Float32Array> => {
        if (!session) {
            session = load();
            // Thrown where the page hears of it (`onerror`), once.
            session.catch(e => { setTimeout(() => { throw e; }); });
        }
        const model = await session;
        const tensor = input instanceof Float32Array ? new ort.Tensor('float32', input, shape) : new ort.Tensor('int64', input, shape);
        return (await model.run({ [model.inputNames[0]]: tensor }))[model.outputNames[0]].data as Float32Array;
    };
}

/** Null for a photo that could not be read. Whoever asks closes it. */
export async function readPhoto(url: string): Promise<ImageBitmap | null> {
    const res = await fetch(url).catch(() => null);
    return res?.ok ? createImageBitmap(await res.blob()).catch(() => null) : null;
}

export function createPixels(size: number) {
    const ctx = new OffscreenCanvas(size, size).getContext('2d', { willReadFrequently: true })!;
    ctx.imageSmoothingQuality = 'high';
    return { ctx, read: () => ctx.getImageData(0, 0, size, size).data };
}
