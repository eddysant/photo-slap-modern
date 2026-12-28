import type { PathHash } from './hashReuse';
import { type Link, type Matches, matchesFrom, workersFor } from './similarity';
import type { GroupMessage, GroupRequest } from './workers/groupWorker';

export interface SimilarSearch {
    matches: Promise<Matches>;
    /** Stops it; `matches` then never settles, as with a worker ended any other way. */
    terminate(): void;
}

/** Finds the photos that are the same picture, in workers. `hashes` in scan order. */
export function findSimilar(hashes: PathHash[], loosest: number, onProgress: (done: number) => void): SimilarSearch {
    const count = workersFor(hashes.length, navigator.hardwareConcurrency || 1);
    const prints = hashes.map(h => h.hash);
    const done = new Array<number>(count).fill(0);
    const workers = Array.from({ length: count }, () =>
        new Worker(new URL('./workers/groupWorker.ts', import.meta.url), { type: 'module' }));
    const terminate = () => workers.forEach(w => w.terminate());

    const shares = workers.map((worker, mine) => new Promise<Link[]>((resolve, reject) => {
        worker.onmessage = (e: MessageEvent<GroupMessage>) => {
            if (e.data.type === 'links') return resolve(e.data.links);
            done[mine] = e.data.done;
            onProgress(done.reduce((sum, d) => sum + d, 0) / count);
        };
        worker.onerror = e => reject(new Error(e.message));
        worker.postMessage({ prints, loosest, share: { of: count, mine } } satisfies GroupRequest);
    }));
    return { matches: Promise.all(shares).then(found => matchesFrom(hashes, found.flat(), loosest)).finally(terminate), terminate };
}
