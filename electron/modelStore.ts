import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { writeCacheEntry } from './imageCache'

/**
 * Models too large to put in an app that may never use them: fetched when the
 * feature that needs one is turned on, then kept in the app's own folder.
 *
 * Each is known here by its size and SHA-256, so what is used is exactly what
 * was tested, wherever it came from. A file is never changed once it has been
 * published: a new model gets a new name, and the old one stays for the
 * versions that ask for it.
 */
export interface ModelSpec { file: string; bytes: number; sha256: string }

export const MODELS = {
    /** What is in a photo: YOLOX-Tiny. */
    things: { file: 'things-1.onnx', bytes: 10_131_657, sha256: '9ceab8cdd7fdc4362879c2a2d84ae2647b2502335ef1c81d1840dc1a08b1139e' },
    /** And what it looks like, and what words mean: the two halves of TinyCLIP. */
    looks: { file: 'looks-1.onnx', bytes: 9_293_071, sha256: '7b065e71405aac908f565cf0d7b0f217a11f666fb33256ee3cd35fe0267473a8' },
    words: { file: 'words-1.onnx', bytes: 15_337_233, sha256: '74425fd1698bb49d6752d3255b04936d4074ba70386cfdc5e560dac425acea73' },
    /** Whose face it is: SFace. */
    faces: { file: 'faces-1.onnx', bytes: 19_367_791, sha256: '8e30f230d06354edb2f79dafe5697698cd533b13ead8d369a93698fe935aa237' },
} as const satisfies Record<string, ModelSpec>;

export type ModelName = keyof typeof MODELS;
export const isModelName = (name: unknown): name is ModelName => typeof name === 'string' && Object.keys(MODELS).includes(name);

export const MODELS_URL = 'https://raw.githubusercontent.com/eddysant/photo-slap-modern/main/models/';

interface ModelStoreOptions {
    dir: () => string;
    /** Where the files are, ending in a slash. */
    from: string;
    fetch: (url: string) => Promise<Response>;
    models?: Record<string, ModelSpec>;
}

export function createModelStore({ dir, from, fetch, models = MODELS }: ModelStoreOptions) {
    const underWay = new Map<string, { job: Promise<void>; listeners: Set<(share: number) => void> }>();
    /** Files whose contents have been checked since the app started. */
    const checked = new Set<string>();
    const pathOf = (name: string) => path.join(dir(), models[name].file);

    const isRight = (name: string, bytes: Uint8Array) =>
        bytes.length === models[name].bytes && crypto.createHash('sha256').update(bytes).digest('hex') === models[name].sha256;

    /** Null when it is not here, or is not what it should be. */
    async function read(name: string): Promise<Buffer | null> {
        const bytes = await fs.readFile(pathOf(name)).catch(() => null);
        if (!bytes || (!checked.has(name) && !isRight(name, bytes))) return null;
        checked.add(name);
        return bytes;
    }

    async function download(name: string, onProgress: (share: number) => void): Promise<void> {
        const { file, bytes } = models[name];
        const res = await fetch(from + file);
        if (!res.ok || !res.body) throw new Error(`the server answered ${res.status}`);
        const got = new Uint8Array(bytes);
        let at = 0;
        const reader = res.body.getReader();
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (at + value.length > bytes) {
                void reader.cancel().catch(() => { });
                throw new Error('the file is not the one expected');
            }
            got.set(value, at);
            at += value.length;
            onProgress(at / bytes);
        }
        if (at < bytes) throw new Error('the download was cut short');
        if (!isRight(name, got)) throw new Error('the file is not the one expected');
        await fs.mkdir(dir(), { recursive: true });
        await writeCacheEntry(pathOf(name), Buffer.from(got.buffer));
        checked.add(name);
    }

    return {
        read,
        /** Resolves when the model is here, whether it was already or not. Asked for twice, it is fetched once. */
        async ensure(name: string, onProgress: (share: number) => void = () => { }): Promise<void> {
            if (!underWay.has(name)) {
                const listeners = new Set<(share: number) => void>();
                const job = (async () => {
                    if (await read(name)) return;
                    await download(name, share => listeners.forEach(tell => tell(share)));
                })().finally(() => underWay.delete(name));
                underWay.set(name, { job, listeners });
            }
            const { job, listeners } = underWay.get(name)!;
            listeners.add(onProgress);
            await job;
        },
        async remove(name: string): Promise<void> {
            await underWay.get(name)?.job.catch(() => { });
            checked.delete(name);
            await fs.rm(pathOf(name), { force: true });
        },
    };
}
