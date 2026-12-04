import { describe, it, expect } from 'vitest';
import { groupSimilar, hammingDistance, slicePositions } from '../src/similarity';

const h = (path: string, hash: string) => ({ path, hash });

describe('hammingDistance', () => {
    it('counts differing positions', () => {
        expect(hammingDistance('0000', '0000')).toBe(0);
        expect(hammingDistance('0000', '0101')).toBe(2);
        expect(hammingDistance('1111', '0000')).toBe(4);
    });
});

describe('groupSimilar', () => {
    it('groups identical hashes', () => {
        const groups = groupSimilar([h('a', '1111'), h('b', '1111'), h('c', '0000')], 0);
        expect(groups).toEqual([['a', 'b']]);
    });

    it('is transitive: A~B and B~C put A, B, C in one group', () => {
        // threshold 1: a~b (dist 1), b~c (dist 1), but a-c dist 2
        const groups = groupSimilar([h('a', '0000'), h('b', '0001'), h('c', '0011')], 1);
        expect(groups).toHaveLength(1);
        expect(groups[0].sort()).toEqual(['a', 'b', 'c']);
    });

    it('keeps unrelated files out', () => {
        const groups = groupSimilar([h('a', '0000'), h('b', '0001'), h('x', '1111')], 1);
        expect(groups).toHaveLength(1);
        expect(groups[0]).not.toContain('x');
    });

    it('returns no groups when nothing matches', () => {
        expect(groupSimilar([h('a', '0000'), h('b', '1111')], 1)).toEqual([]);
    });

    it('handles empty input', () => {
        expect(groupSimilar([], 5)).toEqual([]);
    });
});

/** The full comparison, as it was before bucketing: the answer the fast path must give. */
function bruteForce(hashes: { path: string; hash: string }[], threshold: number): string[][] {
    const parent = hashes.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < hashes.length; i++) {
        for (let j = i + 1; j < hashes.length; j++) {
            if (hammingDistance(hashes[i].hash, hashes[j].hash, threshold) <= threshold) {
                const a = find(i), b = find(j);
                if (a !== b) parent[b] = a;
            }
        }
    }
    const groups = new Map<number, string[]>();
    hashes.forEach((h, i) => {
        const r = find(i);
        if (!groups.has(r)) groups.set(r, []);
        groups.get(r)!.push(h.path);
    });
    return [...groups.values()].filter(g => g.length > 1);
}

describe('groupSimilar compares only plausible pairs, and finds every one', () => {
    let seed = 99;
    const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
    const HEX = '0123456789abcdef';
    const randHash = () => Array.from({ length: 64 }, () => HEX[(rnd() * 16) | 0]).join('');
    /** `k` positions rewritten — each may land on the same character, so the distance is at most k. */
    const perturb = (hash: string, k: number) => {
        const a = hash.split('');
        for (let i = 0; i < k; i++) a[(rnd() * 64) | 0] = HEX[(rnd() * 16) | 0];
        return a.join('');
    };
    /**
     * Scenes photographed many times over, near-copies of the photo before,
     * and a block of near-identical "dark frames" that all share buckets —
     * every distance from 0 to well past the loosest threshold is common.
     */
    const library = (n: number) => {
        const scenes = Array.from({ length: Math.ceil(n / 12) }, randHash);
        const dark = randHash();
        const out: { path: string; hash: string }[] = [];
        for (let i = 0; i < n; i++) {
            const r = rnd();
            const hash = r < 0.15 && i > 0 ? perturb(out[i - 1].hash, (rnd() * 5) | 0)
                : r < 0.3 ? perturb(dark, (rnd() * 30) | 0)
                : perturb(scenes[(rnd() * scenes.length) | 0], (rnd() * 40) | 0);
            out.push({ path: `/lib/${i}.jpg`, hash });
        }
        return out;
    };

    it.each([0, 1, 4, 12, 20, 40])('gives the full comparison’s groups exactly, at threshold %i', threshold => {
        for (let run = 0; run < 4; run++) {
            const hashes = library(700);
            const expected = bruteForce(hashes, threshold);
            // Not vacuous: the library has groups to find at every threshold that can have them.
            if (threshold >= 4) expect(expected.length).toBeGreaterThan(5);
            expect(groupSimilar(hashes, threshold)).toEqual(expected);
        }
    });

    it('finds a pair exactly at the threshold, with every difference in a different slice', () => {
        // Distance 20 at threshold 20: 21 slices, 20 of them differing, so
        // exactly one slice matches — the pigeonhole case with no slack.
        const a = '0'.repeat(64);
        const slices = slicePositions(64, 21);
        for (let spared = 0; spared < 21; spared++) {
            const b = a.split('');
            slices.forEach((positions, s) => { if (s !== spared) b[positions[positions.length - 1]] = 'f'; });
            const pair = [h('a', a), h('b', b.join(''))];
            expect(hammingDistance(a, b.join(''))).toBe(20);
            expect(groupSimilar(pair, 20)).toEqual([['a', 'b']]);
            expect(groupSimilar(pair, 19)).toEqual([]);
        }
    });

    it('treats hashes that are not hex the same way', () => {
        const hashes = library(300).map(({ path, hash }) => ({ path, hash: hash.replace(/./g, c => 'GhIjKlMnOpQrStUv'[parseInt(c, 16)]) }));
        for (const t of [4, 12, 20]) expect(groupSimilar(hashes, t)).toEqual(bruteForce(hashes, t));
    });

    it('lists groups by their first file and each group in input order', () => {
        const x = randHash();
        const y = randHash();
        const hashes = [h('y1', y), h('x1', x), h('u', randHash()), h('x2', perturb(x, 1)), h('y2', y)];
        expect(groupSimilar(hashes, 4)).toEqual([['y1', 'y2'], ['x1', 'x2']]);
    });

    it('falls back to comparing everything when the hashes are not all one length', () => {
        const hashes = [h('a', '00000000'), h('b', '0000'), h('c', '00000001')];
        expect(groupSimilar(hashes, 1)).toEqual(bruteForce(hashes, 1));
    });

    it('cuts a hash into slices that cover every position once', () => {
        for (const parts of [1, 5, 13, 21, 64]) {
            const slices = slicePositions(64, parts);
            expect(slices).toHaveLength(parts);
            expect(slices.flat().sort((x, y) => x - y)).toEqual(Array.from({ length: 64 }, (_, i) => i));
        }
    });

    it('stays quick on a library-sized input', () => {
        // 20,000 hashes at the loosest threshold: the full comparison is
        // 200 million distances (about 15 seconds here); the buckets make it
        // well under one. Generous, so it only fails for a real regression.
        const hashes = Array.from({ length: 20_000 }, (_, i) => h(`/l/${i}`, randHash()));
        const t0 = performance.now();
        groupSimilar(hashes, 20);
        expect(performance.now() - t0).toBeLessThan(5000);
    });
});
