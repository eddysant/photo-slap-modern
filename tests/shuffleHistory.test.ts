import { describe, expect, it } from 'vitest';
import {
    createProgressTracker,
    getShuffleProgress, hasSeenEverything, makeShuffleHistoryKey, newShuffleSeed,
    orderForNoRepeatShuffle, recordViewed, reconcileShuffleOrder, retainShuffleOrder,
} from '../src/shuffleHistory';

const lib = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `/lib/photo-${i}.jpg` }));
const SEED = 123456789;

describe('makeShuffleHistoryKey', () => {
    it('is stable regardless of the order the roots arrive in', () => {
        expect(makeShuffleHistoryKey(['/b', '/a'], 'both')).toBe(makeShuffleHistoryKey(['/a', '/b'], 'both'));
    });

    it('separates media filters', () => {
        expect(makeShuffleHistoryKey(['/a'], 'photos')).not.toBe(makeShuffleHistoryKey(['/a'], 'videos'));
    });
});

describe('orderForNoRepeatShuffle', () => {
    it('puts unseen items before seen ones', () => {
        const items = lib(6);
        const viewed = ['/lib/photo-0.jpg', '/lib/photo-1.jpg'];
        const { items: ordered } = orderForNoRepeatShuffle(items, viewed, SEED);
        const seenPositions = ordered.map((f, i) => viewed.includes(f.path) ? i : -1).filter(i => i >= 0);
        expect(Math.min(...seenPositions)).toBe(4);
    });

    it('keeps every item exactly once', () => {
        const { items: ordered } = orderForNoRepeatShuffle(lib(20), ['/lib/photo-3.jpg'], SEED);
        expect(new Set(ordered.map(f => f.path)).size).toBe(20);
    });

    it('starts a fresh cycle once everything has been viewed', () => {
        const items = lib(4);
        const result = orderForNoRepeatShuffle(items, items.map(f => f.path), SEED);
        expect(result.cycleReset).toBe(true);
        expect(result.viewedPaths).toEqual([]);
    });

    it('ignores viewed paths that are no longer in the library', () => {
        const { viewedPaths } = orderForNoRepeatShuffle(lib(3), ['/lib/photo-0.jpg', '/gone/old.jpg'], SEED);
        expect(viewedPaths).toEqual(['/lib/photo-0.jpg']);
    });

    it('gives the same order for the same seed', () => {
        const a = orderForNoRepeatShuffle(lib(30), [], SEED).items.map(f => f.path);
        const b = orderForNoRepeatShuffle(lib(30), [], SEED).items.map(f => f.path);
        expect(a).toEqual(b);
    });

    it('gives a different order for a different seed', () => {
        const a = orderForNoRepeatShuffle(lib(30), [], 1).items.map(f => f.path);
        const b = orderForNoRepeatShuffle(lib(30), [], 2).items.map(f => f.path);
        expect(a).not.toEqual(b);
    });

    it('actually shuffles rather than returning input order', () => {
        const items = lib(30);
        const ordered = orderForNoRepeatShuffle(items, [], SEED).items.map(f => f.path);
        expect(ordered).not.toEqual(items.map(f => f.path));
    });

    // The reported bug: deleting a photo re-randomised everything still queued.
    it('keeps the surviving order intact when an item is removed', () => {
        const items = lib(25);
        const before = orderForNoRepeatShuffle(items, [], SEED).items.map(f => f.path);
        const removed = before[7];
        const after = orderForNoRepeatShuffle(
            items.filter(f => f.path !== removed), [], SEED,
        ).items.map(f => f.path);
        expect(after).toEqual(before.filter(p => p !== removed));
    });

    it('keeps the surviving order intact across many removals', () => {
        const items = lib(40);
        const before = orderForNoRepeatShuffle(items, [], SEED).items.map(f => f.path);
        const gone = new Set([before[0], before[5], before[11], before[39]]);
        const after = orderForNoRepeatShuffle(
            items.filter(f => !gone.has(f.path)), [], SEED,
        ).items.map(f => f.path);
        expect(after).toEqual(before.filter(p => !gone.has(p)));
    });

    it('keeps the order stable when a viewed set grows, within each half', () => {
        const items = lib(20);
        const viewed = ['/lib/photo-2.jpg', '/lib/photo-9.jpg'];
        const first = orderForNoRepeatShuffle(items, viewed, SEED).items
            .filter(f => !viewed.includes(f.path)).map(f => f.path);
        const second = orderForNoRepeatShuffle(items, [...viewed, '/lib/photo-4.jpg'], SEED).items
            .filter(f => !viewed.includes(f.path) && f.path !== '/lib/photo-4.jpg').map(f => f.path);
        expect(second).toEqual(first.filter(p => p !== '/lib/photo-4.jpg'));
    });

    it('slots a newly added file in without disturbing the rest', () => {
        const items = lib(15);
        const before = orderForNoRepeatShuffle(items, [], SEED).items.map(f => f.path);
        const withGuest = [...items, { path: '/lib/guests/new.jpg' }];
        const after = orderForNoRepeatShuffle(withGuest, [], SEED).items.map(f => f.path);
        expect(after.filter(p => p !== '/lib/guests/new.jpg')).toEqual(before);
    });

    it('handles an empty library', () => {
        const result = orderForNoRepeatShuffle([], [], SEED);
        expect(result.items).toEqual([]);
        expect(result.cycleReset).toBe(false);
    });
});

describe('hasSeenEverything', () => {
    it('is false until every eligible item is viewed', () => {
        const items = lib(3);
        expect(hasSeenEverything(items, [])).toBe(false);
        expect(hasSeenEverything(items, ['/lib/photo-0.jpg', '/lib/photo-1.jpg'])).toBe(false);
        expect(hasSeenEverything(items, items.map(f => f.path))).toBe(true);
    });

    it('ignores viewed paths outside the library', () => {
        // Walking backwards onto the last slide must not look like a finished
        // cycle just because stale history mentions other files.
        expect(hasSeenEverything(lib(3), ['/gone/a.jpg', '/gone/b.jpg', '/gone/c.jpg'])).toBe(false);
    });

    it('is false for an empty library', () => {
        expect(hasSeenEverything([], [])).toBe(false);
    });
});

describe('recordViewed', () => {
    it('appends a new path and returns the same object when already present', () => {
        const history = recordViewed({}, 'k', '/a.jpg');
        expect(history.k).toEqual(['/a.jpg']);
        expect(recordViewed(history, 'k', '/a.jpg')).toBe(history);
    });
});

describe('getShuffleProgress', () => {
    it('counts only viewed items still in the library', () => {
        expect(getShuffleProgress(lib(4), ['/lib/photo-0.jpg', '/gone.jpg'])).toEqual({ viewed: 1, total: 4 });
    });
});

describe('newShuffleSeed', () => {
    it('produces a 32-bit unsigned integer', () => {
        const seed = newShuffleSeed();
        expect(Number.isInteger(seed)).toBe(true);
        expect(seed).toBeGreaterThanOrEqual(0);
        expect(seed).toBeLessThanOrEqual(0xffffffff);
    });

    it('varies between calls', () => {
        expect(new Set(Array.from({ length: 50 }, () => newShuffleSeed())).size).toBeGreaterThan(40);
    });
});

describe('reconcileShuffleOrder', () => {
    const order = ['/a.jpg', '/b.jpg', '/c.jpg', '/d.jpg'];
    const filesFor = (paths: string[]) => paths.map(path => ({ path }));

    it('keeps surviving files exactly where they were', () => {
        // The reported bug: re-deriving after a delete re-partitioned the list
        // so everything already watched jumped to the back.
        const result = reconcileShuffleOrder(filesFor(['/a.jpg', '/c.jpg', '/d.jpg']), order, 7);
        expect(result.map(f => f.path)).toEqual(['/a.jpg', '/c.jpg', '/d.jpg']);
    });

    it('does not reorder when nothing changed', () => {
        expect(reconcileShuffleOrder(filesFor(order), order, 7).map(f => f.path)).toEqual(order);
    });

    it('is independent of the incoming array order', () => {
        const scrambled = filesFor(['/d.jpg', '/a.jpg', '/c.jpg', '/b.jpg']);
        expect(reconcileShuffleOrder(scrambled, order, 7).map(f => f.path)).toEqual(order);
    });

    it('puts newly appeared files first, since they cannot have been seen', () => {
        const result = reconcileShuffleOrder(filesFor([...order, '/guests/new.jpg']), order, 7);
        expect(result[0].path).toBe('/guests/new.jpg');
        expect(result.slice(1).map(f => f.path)).toEqual(order);
    });

    it('orders several new files deterministically by seed', () => {
        const withNew = filesFor([...order, '/n1.jpg', '/n2.jpg', '/n3.jpg']);
        const a = reconcileShuffleOrder(withNew, order, 7).map(f => f.path);
        const b = reconcileShuffleOrder(withNew, order, 7).map(f => f.path);
        expect(a).toEqual(b);
        expect(a.slice(3)).toEqual(order);
    });

    it('falls back to a seeded order when there is no previous one', () => {
        const result = reconcileShuffleOrder(filesFor(order), [], 7).map(f => f.path);
        expect([...result].sort()).toEqual([...order].sort());
    });

    it('handles an empty library', () => {
        expect(reconcileShuffleOrder([], order, 7)).toEqual([]);
    });
});

/**
 * The running order must not forget a path just because it left the list.
 * It did, and `reconcileShuffleOrder` then treated a photo that came back —
 * an undone delete, or one the Trash refused — as new media, putting it at
 * the front; the slideshow's pin followed it there and the viewer was thrown
 * to slide 1 on every such restore.
 */
describe('retainShuffleOrder', () => {
    const file = (p: string) => ({ path: p });

    it('keeps a path that dropped out of the list, where it was', () => {
        const previous = ['/a', '/b', '/c', '/d'];
        const current = ['/a', '/b', '/d']; // /c deleted
        expect(retainShuffleOrder(previous, current)).toEqual(previous);
    });

    it('keeps genuinely new paths at the front, ahead of the old order', () => {
        expect(retainShuffleOrder(['/a', '/b'], ['/new', '/a', '/b']))
            .toEqual(['/new', '/a', '/b']);
    });

    it('is the current order when there is no previous one', () => {
        expect(retainShuffleOrder([], ['/a', '/b'])).toEqual(['/a', '/b']);
    });

    it('returns the previous array unchanged when nothing is new', () => {
        const previous = ['/a', '/b'];
        // Same reference, so a ref holding it does not churn.
        expect(retainShuffleOrder(previous, ['/a'])).toBe(previous);
    });

    it('does not accumulate duplicates over repeated deletes', () => {
        let order = ['/a', '/b', '/c'];
        order = retainShuffleOrder(order, ['/a', '/c']);
        order = retainShuffleOrder(order, ['/a']);
        expect(order).toEqual(['/a', '/b', '/c']);
    });

    // The whole point: delete, then restore, and end up where you started.
    it('puts a restored file back at its own position, not the front', () => {
        const seed = 99;
        const all = ['/a', '/b', '/c', '/d', '/e'].map(file);
        const cycle = orderForNoRepeatShuffle(all, [], seed).items.map(f => f.path);
        const victim = cycle[3];

        const afterDelete = reconcileShuffleOrder(all.filter(f => f.path !== victim), cycle, seed);
        const retained = retainShuffleOrder(cycle, afterDelete.map(f => f.path));

        const afterRestore = reconcileShuffleOrder(all, retained, seed).map(f => f.path);
        expect(afterRestore.indexOf(victim)).toBe(3);
        expect(afterRestore).toEqual(cycle);
    });
});

/**
 * Ranks are precomputed per path instead of being hashed inside the
 * comparator, which is ~4x faster on a real library and must not change a
 * single position. The expected order here is built from an independent
 * implementation of the hash, so this would catch the optimisation quietly
 * reordering someone's shuffle.
 */
describe('seeded order is independent of how the ranks are computed', () => {
    const referenceRank = (p: string, seed: number) => {
        let hash = (2166136261 ^ seed) >>> 0;
        for (let i = 0; i < p.length; i++) {
            hash ^= p.charCodeAt(i);
            hash = Math.imul(hash, 16777619) >>> 0;
        }
        return hash >>> 0;
    };

    const library = Array.from({ length: 200 }, (_, i) => ({
        path: `/lib/album ${i % 7}/IMG_${String(i).padStart(4, '0')}.jpg`,
    }));

    for (const seed of [0, 1, 7, 2 ** 31, 0xffffffff]) {
        it(`matches a comparator that hashes on the fly (seed ${seed})`, () => {
            const expected = [...library].sort((a, b) =>
                referenceRank(a.path, seed) - referenceRank(b.path, seed) ||
                (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map(f => f.path);

            expect(orderForNoRepeatShuffle(library, [], seed).items.map(f => f.path)).toEqual(expected);
            expect(reconcileShuffleOrder(library, [], seed).map(f => f.path)).toEqual(expected);
        });
    }

    /**
     * Two real paths that hash to the same rank under seed 7 (found by
     * search — FNV-1a is 32-bit, so a library of any size will hit this
     * eventually). Without the path tiebreaker the order of these two falls
     * back to whatever order the scan happened to produce, so the same
     * library and the same seed would shuffle differently between runs.
     */
    it('breaks a genuine rank collision by path, whichever way they arrive', () => {
        const a = { path: '/lib/549599.jpg' };
        const b = { path: '/lib/712382.jpg' };
        expect(referenceRank(a.path, 7)).toBe(referenceRank(b.path, 7));

        expect(orderForNoRepeatShuffle([a, b], [], 7).items.map(f => f.path))
            .toEqual(['/lib/549599.jpg', '/lib/712382.jpg']);
        expect(orderForNoRepeatShuffle([b, a], [], 7).items.map(f => f.path))
            .toEqual(['/lib/549599.jpg', '/lib/712382.jpg']);
    });

    it('orders duplicate paths without losing any of them', () => {
        const dupes = [{ path: '/lib/a.jpg' }, { path: '/lib/a.jpg' }, { path: '/lib/b.jpg' }];
        expect(orderForNoRepeatShuffle(dupes, [], 3).items).toHaveLength(3);
    });
});

describe('reconcileShuffleOrder against the sort it replaced', () => {
    /** The previous implementation: a stable sort of the survivors by position. */
    const reference = <T extends { path: string }>(items: T[], previous: string[], seed: number): T[] => {
        const position = new Map(previous.map((path, index) => [path, index]));
        const known = items.filter(item => position.has(item.path))
            .sort((a, b) => position.get(a.path)! - position.get(b.path)!);
        // Everything here is new to an empty order, so this is the ranking alone.
        const added = reconcileShuffleOrder(items.filter(item => !position.has(item.path)), [], seed);
        return [...added, ...known];
    };
    /** A small deterministic generator, so a failure names its case. */
    const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);

    it('gives the same list, the same objects in the same order, over a thousand random cases', () => {
        for (let c = 0; c < 1000; c++) {
            const r = rng(c + 1);
            const pool = Array.from({ length: 1 + Math.floor(r() * 30) }, (_, i) => `/lib/${i}.jpg`);
            const pick = () => pool[Math.floor(r() * pool.length)];
            // Duplicates on both sides on purpose: a folder opened beside its
            // own subfolder lists its files twice.
            const previous = Array.from({ length: Math.floor(r() * 40) }, pick);
            const items = Array.from({ length: Math.floor(r() * 40) }, (_, id) => ({ path: pick(), id }));
            const seed = Math.floor(r() * 2 ** 31);
            expect(reconcileShuffleOrder(items, previous, seed), `case ${c}`).toEqual(reference(items, previous, seed));
        }
    });

    it('a delete from a 50,000-photo library keeps every other photo where it was', () => {
        // Speed is measured in the real app (CLAUDE.md), not asserted here: a
        // wall-clock bound is a test that fails on a loaded CI runner.
        const files = lib(50_000);
        const order = orderForNoRepeatShuffle(files, [], SEED).items.map(f => f.path);
        const survivors = files.filter((_, i) => i !== 1234);
        expect(reconcileShuffleOrder(survivors, order, SEED).map(f => f.path)).toEqual(order.filter(p => p !== '/lib/photo-1234.jpg'));
    });
});

describe('a shuffle depends on which files there are, not the order they arrive in', () => {
    // Why the derive can skip the name sort under shuffle: the result is the
    // same whatever order the list comes in.
    it('for a new cycle and for a running one', () => {
        const files = lib(500);
        const reversed = [...files].reverse();
        const interleaved = [...files.filter((_, i) => i % 2), ...files.filter((_, i) => !(i % 2))];
        const viewed = files.slice(0, 120).map(f => f.path);
        const fresh = orderForNoRepeatShuffle(files, viewed, SEED).items.map(f => f.path);
        // Running order missing a few paths, so some files come in as new.
        const running = fresh.filter((_, i) => i % 50 !== 0);
        const midCycle = reconcileShuffleOrder(files, running, SEED).map(f => f.path);
        for (const input of [reversed, interleaved]) {
            expect(orderForNoRepeatShuffle(input, viewed, SEED).items.map(f => f.path)).toEqual(fresh);
            expect(reconcileShuffleOrder(input, running, SEED).map(f => f.path)).toEqual(midCycle);
        }
    });
});

describe('createProgressTracker', () => {
    /**
     * It exists to give the same answers as `getShuffleProgress` and
     * `hasSeenEverything` without building a set of the library per slide,
     * so the test is that it does, through everything that can happen to a
     * cycle: slides recorded, the list re-derived, another library, the
     * viewed list replaced outright, a slide seen twice.
     */
    it('agrees with counting from scratch, whatever happens to the cycle', () => {
        let seed = 7;
        const random = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 2 ** 32; };
        const all = Array.from({ length: 30 }, (_, i) => ({ path: `/lib/${i}.jpg` }));
        for (let run = 0; run < 200; run++) {
            const tracker = createProgressTracker();
            let items = all.slice(0, 20);
            let key = 'a';
            let history: Record<string, string[]> = {};
            for (let step = 0; step < 60; step++) {
                const roll = random();
                if (roll < 0.7) {
                    const pool = random() < 0.9 && items.length > 0 ? items : all;
                    const path = pool[Math.floor(random() * pool.length)].path;
                    const before = history[key] ?? [];
                    history = recordViewed(history, key, path);
                    const progress = tracker.record(items, key, before, history[key] ?? [], path);
                    expect(progress).toEqual(getShuffleProgress(items, history[key] ?? []));
                } else if (roll < 0.8) {
                    items = all.filter(() => random() < 0.7);
                } else if (roll < 0.88) {
                    key = key === 'a' ? 'b' : 'a';
                } else if (roll < 0.95) {
                    history = { ...history, [key]: (history[key] ?? []).filter(() => random() < 0.5) };
                } else {
                    items = [...items]; // same files, new array: a re-derive that changed nothing
                }
                if (random() < 0.3) {
                    expect(tracker.seenEverything(items, key, history[key] ?? [])).toBe(hasSeenEverything(items, history[key] ?? []));
                }
            }
        }
    });

    /** A list it did not see grow — a new cycle, a history pruned — is counted afresh. */
    it('counts again when the viewed list was replaced rather than grown', () => {
        const tracker = createProgressTracker();
        const items = [{ path: '/a' }, { path: '/b' }];
        tracker.record(items, 'k', [], ['/a'], '/a');
        tracker.record(items, 'k', ['/a'], ['/a', '/b'], '/b');
        expect(tracker.record(items, 'k', [], ['/a'], '/a')).toEqual({ viewed: 1, total: 2 });
        const seenBoth = ['/a', '/b'];
        tracker.record(items, 'k', ['/a'], seenBoth, '/b');
        expect(tracker.seenEverything(items, 'k', seenBoth)).toBe(true);
        expect(tracker.seenEverything(items, 'k', ['/a'])).toBe(false);
    });

    it('says a cycle is over only when it is', () => {
        const tracker = createProgressTracker();
        const items = [{ path: '/a' }, { path: '/b' }];
        expect(tracker.seenEverything([], 'k', [])).toBe(false);
        let history: Record<string, string[]> = {};
        for (const path of ['/a', '/a', '/b']) {
            const before = history.k ?? [];
            history = recordViewed(history, 'k', path);
            tracker.record(items, 'k', before, history.k, path);
            expect(tracker.seenEverything(items, 'k', history.k)).toBe(path === '/b');
        }
    });
});
