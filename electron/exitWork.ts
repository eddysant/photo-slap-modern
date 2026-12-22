/**
 * Work that must not be cut off by the app quitting, and one-at-a-time queues.
 *
 * The renderer's last act on the way out is to send what it was still holding
 * — the last heart press, a delete inside its undo window. Main receives it
 * and starts, and then the process ended underneath it: Electron does not wait
 * for a handler's promise.
 */
export interface ExitWork {
    /** Track a promise until it settles; returned as it was given. */
    track<T>(work: Promise<T>): Promise<T>;
    readonly pending: number;
    /** Resolves when everything tracked has settled, or after `limitMs`. */
    settled(limitMs: number): Promise<void>;
}

export function createExitWork(): ExitWork {
    const running = new Set<Promise<unknown>>();
    return {
        track(work) {
            running.add(work);
            const done = () => { running.delete(work); };
            work.then(done, done);
            return work;
        },
        get pending() { return running.size; },
        async settled(limitMs) {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const limit = new Promise<void>(resolve => { timer = setTimeout(resolve, limitMs); });
            const all = async () => { while (running.size > 0) await Promise.allSettled([...running]); };
            await Promise.race([all(), limit]);
            clearTimeout(timer);
        },
    };
}

/**
 * Run jobs strictly one after another. A failure is the caller's to handle and
 * does not stop the next.
 */
export function createSerialQueue(): <T>(job: () => Promise<T>) => Promise<T> {
    let tail: Promise<unknown> = Promise.resolve();
    return job => {
        const result = tail.then(job, job);
        tail = result.catch(() => { });
        return result;
    };
}
