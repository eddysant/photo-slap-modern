import type { Closeness } from './photoMatch';
import type { PathHash } from './hashReuse';
import { groupsFrom, workersFor } from './similarity';
import type { GroupMessage, GroupRequest } from './workers/groupWorker';

export interface SimilarSearch {
    groups: Promise<string[][]>;
    /** Stops it; `groups` then never settles, as with a worker ended any other way. */
    terminate(): void;
}

/** Groups photos that are the same picture, in workers. `hashes` in scan order. */
export function findSimilar(hashes: PathHash[], closeness: Closeness, onProgress: (done: number) => void): SimilarSearch {
    const count = workersFor(hashes.length, navigator.hardwareConcurrency || 1);
    const prints = hashes.map(h => h.hash);
    const done = new Array<number>(count).fill(0);
    const workers = Array.from({ length: count }, () =>
        new Worker(new URL('./workers/groupWorker.ts', import.meta.url), { type: 'module' }));
    const terminate = () => workers.forEach(w => w.terminate());

    const shares = workers.map((worker, mine) => new Promise<[number, number][]>((resolve, reject) => {
        worker.onmessage = (e: MessageEvent<GroupMessage>) => {
            if (e.data.type === 'pairs') return resolve(e.data.pairs);
            done[mine] = e.data.done;
            onProgress(done.reduce((sum, d) => sum + d, 0) / count);
        };
        worker.onerror = e => reject(new Error(e.message));
        worker.postMessage({ prints, closeness, share: { of: count, mine } } satisfies GroupRequest);
    }));
    return { groups: Promise.all(shares).then(found => groupsFrom(hashes, found.flat())).finally(terminate), terminate };
}
