import { describe, it, expect } from 'vitest';
import { createHold } from '../src/heldAction';

/** A clock the test turns by hand. */
function fakeClock() {
    let now = 0;
    const timers = new Map<number, { at: number; fn: () => void }>();
    let next = 1;
    return {
        set: (fn: () => void, ms: number) => { const id = next++; timers.set(id, { at: now + ms, fn }); return id; },
        clear: (id: unknown) => { timers.delete(id as number); },
        advance: async (ms: number) => {
            now += ms;
            for (const [id, t] of [...timers]) {
                if (t.at <= now) { timers.delete(id); t.fn(); }
            }
            await Promise.resolve();
            await Promise.resolve();
        },
    };
}

const recorder = () => {
    const log: string[] = [];
    const action = (name: string) => ({
        commit: () => { log.push(`commit ${name}`); },
        undo: () => { log.push(`undo ${name}`); },
    });
    return { log, action };
};

describe('a held action', () => {
    it('does nothing until its window closes, then commits once', async () => {
        const clock = fakeClock();
        const { log, action } = recorder();
        const hold = createHold(7000, clock.set, clock.clear);
        await hold.hold(action('a'));
        await clock.advance(6999);
        expect(log).toEqual([]);
        expect(hold.pending).toBe(true);
        await clock.advance(1);
        expect(log).toEqual(['commit a']);
        expect(hold.pending).toBe(false);
        await clock.advance(10_000);
        expect(log).toEqual(['commit a']);
    });

    it('is cancelled by undo, and never committed afterwards', async () => {
        const clock = fakeClock();
        const { log, action } = recorder();
        const hold = createHold(7000, clock.set, clock.clear);
        await hold.hold(action('a'));
        expect(hold.undo()).toBe(true);
        await clock.advance(10_000);
        expect(log).toEqual(['undo a']);
    });

    it('has nothing to undo once committed', async () => {
        const clock = fakeClock();
        const { log, action } = recorder();
        const hold = createHold(7000, clock.set, clock.clear);
        await hold.hold(action('a'));
        await clock.advance(7000);
        expect(hold.undo()).toBe(false);
        expect(log).toEqual(['commit a']);
    });

    it('commits the previous action when a second is held, rather than dropping it', async () => {
        const clock = fakeClock();
        const { log, action } = recorder();
        const hold = createHold(7000, clock.set, clock.clear);
        await hold.hold(action('a'));
        await clock.advance(3000);
        await hold.hold(action('b'));
        expect(log).toEqual(['commit a']);
        // b gets a full window of its own, and a's old timer is gone
        await clock.advance(6999);
        expect(log).toEqual(['commit a']);
        await clock.advance(1);
        expect(log).toEqual(['commit a', 'commit b']);
    });

    it('commits at once when flushed — closing the finder does not cancel a decision', async () => {
        const clock = fakeClock();
        const { log, action } = recorder();
        const hold = createHold(7000, clock.set, clock.clear);
        await hold.hold(action('a'));
        await hold.flush();
        expect(log).toEqual(['commit a']);
        await clock.advance(10_000);
        expect(log).toEqual(['commit a']);
    });

    it('waits for a slow commit to finish before resolving a flush', async () => {
        const clock = fakeClock();
        const log: string[] = [];
        let release!: () => void;
        const hold = createHold(7000, clock.set, clock.clear);
        await hold.hold({ commit: () => new Promise<void>(r => { release = () => { log.push('done'); r(); }; }), undo: () => {} });
        const flushed = hold.flush().then(() => log.push('flushed'));
        await Promise.resolve();
        expect(log).toEqual([]);
        release();
        await flushed;
        expect(log).toEqual(['done', 'flushed']);
    });
});
