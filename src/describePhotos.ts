import { toDescribe, type Look } from './describe';
import type { DescribeMessage, DescribeRequest } from './workers/describeWorker';

const ASK_AT_ONCE = 500;

export const startDescriber = () => new Worker(new URL('./workers/describeWorker.ts', import.meta.url), { type: 'module' });

/** Hands the worker what these photos look like, as far as they have been looked at. */
export async function sendLooks(worker: () => Worker | null, paths: readonly string[], isStale: () => boolean, onSent: (path: string) => void): Promise<void> {
    for (let i = 0; i < paths.length && !isStale(); i += ASK_AT_ONCE) {
        const { known } = await window.api.getPhotoNotes('look', paths.slice(i, i + ASK_AT_ONCE));
        const looks = Object.entries(known) as [string, Look][];
        for (const [path] of looks) onSent(path);
        worker()?.postMessage({ looks, query: null } satisfies DescribeRequest);
    }
}

/**
 * Which of these photos a description fits, asked once: the worker and its
 * model are gone again with the answer. `known` are those it could be asked of.
 */
export async function describePhotos(query: string, paths: readonly string[], isStale: () => boolean): Promise<{ known: string[]; fits: readonly string[] }> {
    const wanted = toDescribe(query);
    const known: string[] = [];
    if (wanted === null || paths.length === 0) return { known, fits: [] };
    const worker = startDescriber();
    try {
        const answer = new Promise<readonly string[]>(resolve => {
            worker.onmessage = (e: MessageEvent<DescribeMessage>) => resolve(e.data.paths);
            worker.onerror = e => {
                console.error('Photos cannot be searched by description:', e.message);
                resolve([]);
            };
        });
        await sendLooks(() => worker, paths, isStale, path => known.push(path));
        if (isStale() || known.length === 0) return { known, fits: [] };
        worker.postMessage({ looks: [], query: wanted } satisfies DescribeRequest);
        return { known, fits: await answer };
    } finally {
        worker.terminate();
    }
}
