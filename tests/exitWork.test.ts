import { describe, expect, it, vi } from 'vitest';
import { createExitWork, createSerialQueue } from '../electron/exitWork';

const deferred = <T = void>() => {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
    return { promise, resolve, reject };
};

describe('work a quit must wait for', () => {
    it('waits until what is running has settled, failures included', async () => {
        const work = createExitWork();
        const save = deferred();
        const trash = deferred();
        void work.track(save.promise);
        work.track(trash.promise).catch(() => { });
        const done = vi.fn();
        const waiting = work.settled(10_000).then(done);
        save.resolve();
        await Promise.resolve();
        expect(work.pending).toBe(2 - 1);
        expect(done).not.toHaveBeenCalled();
        trash.reject(new Error('refused'));
        await waiting;
        expect(work.pending).toBe(0);
    });

    it('does not hold a quit for ever', async () => {
        const work = createExitWork();
        void work.track(new Promise(() => { }));
        await work.settled(10);
        expect(work.pending).toBe(1);
    });

    it('returns at once with nothing running', async () => {
        await createExitWork().settled(10_000);
    });
});

describe('the serial queue', () => {
    it('runs jobs one at a time, in the order asked, past a failure', async () => {
        const run = createSerialQueue();
        const first = deferred();
        const log: string[] = [];
        const a = run(async () => { log.push('a starts'); await first.promise; log.push('a ends'); });
        const b = run(async () => { log.push('b'); throw new Error('b failed'); });
        const c = run(async () => { log.push('c'); return 3; });
        await Promise.resolve();
        await Promise.resolve();
        expect(log).toEqual(['a starts']);
        first.resolve();
        await a;
        await expect(b).rejects.toThrow('b failed');
        await expect(c).resolves.toBe(3);
        expect(log).toEqual(['a starts', 'a ends', 'b', 'c']);
    });
});
