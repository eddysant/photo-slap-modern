import { describe, it, expect } from 'vitest';
import {
    ORIENTATIONS, PIXELS, SIDE, bitsSet, findPairs, fingerprintOf, fit, isBlankPrint, isFingerprint, isTurned,
    orient, pictureOf, readFingerprint,
} from '../src/photoMatch';
import { CLOSENESS, createGroups, groupsFrom, pairsIn, workersFor } from '../src/similarity';

/** A made-up scene: soft shapes at places of its own, `seed` saying where. */
function scene(seed: number) {
    let s = seed * 7919 + 17;
    const next = () => { s = (s * 48271) % 2147483647; return s / 2147483647; };
    for (let i = 0; i < 5; i++) next();
    const blobs = Array.from({ length: 60 }, (_, i) => {
        const size = i < 10 ? 0.4 : 0.14; // a few large things, and detail
        return { x: next() * 2.8 - 1.4, y: next() * 2 - 1, w: size * (0.4 + next()), h: size * (0.4 + next()), light: next() * 220 - 110 };
    });
    return (x: number, y: number) => {
        let v = 128;
        for (const b of blobs) {
            const d = ((x - b.x) / b.w) ** 2 + ((y - b.y) / b.h) ** 2;
            if (d < 9) v += b.light * Math.exp(-d);
        }
        return Math.max(0, Math.min(255, v));
    };
}

interface Taken {
    /** Width over height, and what is in frame: its middle, half its height, how far it is tilted. */
    ratio?: number; x?: number; y?: number; size?: number; tilt?: number;
    /** Done to each brightness afterwards. */
    tone?: (v: number) => number;
    mirrored?: boolean;
}

/** A photo of a scene, as the canvas would hand it over. */
const album = new Map<string, string>();
function photo(seed: number, how: Taken = {}) {
    const key = `${seed} ${how.tone} ${JSON.stringify(how)}`;
    if (!album.has(key)) album.set(key, take(seed, how));
    return album.get(key)!;
}

function take(seed: number, { ratio = 4 / 3, x = 0, y = 0, size = 1, tilt = 0, tone = v => v, mirrored = false }: Taken) {
    const see = scene(seed);
    const rgba = new Uint8ClampedArray(PIXELS * 4);
    const [c, s] = [Math.cos(tilt) * size, Math.sin(tilt) * size];
    const FINE = 2;
    for (let py = 0; py < SIDE; py++) {
        for (let px = 0; px < SIDE; px++) {
            let sum = 0;
            for (let k = 0; k < FINE * FINE; k++) {
                const across = ((px + ((k % FINE) + 0.5) / FINE) / SIDE) * 2 - 1;
                const u = (mirrored ? -across : across) * ratio;
                const v = ((py + (Math.floor(k / FINE) + 0.5) / FINE) / SIDE) * 2 - 1;
                sum += see(x + c * u - s * v, y + s * u + c * v);
            }
            const i = (py * SIDE + px) * 4;
            rgba[i] = rgba[i + 1] = rgba[i + 2] = tone(sum / (FINE * FINE));
            rgba[i + 3] = 255;
        }
    }
    return fingerprintOf(rgba, ratio);
}

const turned = (print: string, o: number) => {
    const { ratio, grey } = orient(readFingerprint(print), o);
    const rgba = new Float32Array(PIXELS * 4);
    grey.forEach((g, i) => rgba.set([g, g, g, 255], i * 4));
    return fingerprintOf(rgba, ratio);
};

const alike = (a: string, b: string, how: keyof typeof CLOSENESS) =>
    pairsIn([a, b], CLOSENESS[how], { of: 1, mine: 0 }).length > 0;

describe('a fingerprint', () => {
    it('is the picture, small enough to keep thousands of', () => {
        const print = photo(1);
        expect(isFingerprint(print)).toBe(true);
        expect(print.length).toBeLessThan(520);
        const back = readFingerprint(print);
        expect(back.ratio).toBeCloseTo(1.33);
        expect(back.grey).toHaveLength(PIXELS);
        expect(Math.min(...back.grey)).toBe(0);
        expect(Math.max(...back.grey)).toBe(255);
    });

    it('is nothing else', () => {
        const print = photo(1);
        for (const bad of ['', 'a'.repeat(64), print.slice(1 + print.indexOf(':')), `${print}A`, `0${print}`, print.replace(/.$/, '!'), 42, null, undefined, {}]) {
            expect(isFingerprint(bad)).toBe(false);
        }
    });

    it('says when there is no picture, and one of those matches nothing', () => {
        const flat = (grey: number, alpha = 255) =>
            fingerprintOf(Uint8ClampedArray.from({ length: PIXELS * 4 }, (_, i) => (i % 4 === 3 ? alpha : grey + ((i >> 2) % 9))), 1.5);
        for (const print of [flat(0), flat(200), flat(90, 0)]) {
            expect(isFingerprint(print)).toBe(true);
            expect(isBlankPrint(print)).toBe(true);
            expect(alike(print, flat(0), 'loose')).toBe(false);
        }
        expect(isBlankPrint(photo(1))).toBe(false);
    });
});

describe('copies of a photo', () => {
    const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
    const every = (how: keyof typeof CLOSENESS, copy: (seed: number) => string) =>
        seeds.filter(seed => alike(photo(seed), copy(seed), how) && alike(copy(seed), photo(seed), how)).length;

    it.each([
        ['brighter', (v: number) => v * 0.8 + 45],
        ['darker', (v: number) => v * 0.7],
        ['with more contrast', (v: number) => (v - 128) * 1.25 + 128],
    ])('are found on every setting when they are %s', (_what, tone) => {
        for (const how of ['strict', 'normal', 'loose'] as const) expect(every(how, seed => photo(seed, { tone }))).toBe(seeds.length);
    });

    it.each<[string, Taken]>([
        ['a tenth off one corner', { size: 0.9, x: -0.13, y: 0.1 }],
        ['a fifth off all round', { size: 0.8 }],
        ['a square', { ratio: 1 }],
        ['tilted two degrees', { size: 0.93, tilt: 0.035 }],
        ['tilted five degrees', { size: 0.82, tilt: -0.087 }],
    ])('are found by Normal, and not by Strict, when cropped: %s', (_what, taken) => {
        expect(every('normal', seed => photo(seed, taken))).toBe(seeds.length);
        expect(every('strict', seed => photo(seed, taken))).toBe(0);
    });

    it('are found by Normal whichever way they are turned or mirrored, and not by Strict', () => {
        for (const o of ORIENTATIONS.slice(1)) {
            expect(every('normal', seed => turned(photo(seed), o))).toBe(seeds.length);
            expect(every('strict', seed => turned(photo(seed), o))).toBe(0);
        }
        expect(every('normal', seed => photo(seed, { mirrored: true }))).toBe(seeds.length);
    });

    it('and other photos are not copies', () => {
        const prints = Array.from({ length: 150 }, (_, i) => photo(i + 1));
        for (const how of ['strict', 'normal', 'loose'] as const) {
            expect(pairsIn(prints, CLOSENESS[how], { of: 1, mine: 0 })).toEqual([]);
        }
    });
});

describe('lining one up with another', () => {
    it('finds where a crop came from', () => {
        const [whole, crop] = [photo(3), photo(3, { size: 0.85, x: 0.12, y: -0.08 })].map(p => pictureOf(readFingerprint(p)));
        const found = fit(crop, whole);
        expect(found.likeness).toBeGreaterThan(0.98);
        expect(found.placement[0]).toBeCloseTo(0.85, 1);
        expect(found.placement[2]).toBeCloseTo(0.12, 1);
        expect(found.placement[3]).toBeCloseTo(-0.08, 1);
        expect(found.overlap).toBeCloseTo(0.72, 1);
    });

    it('turning swaps the shape too, and four quarter turns bring it back', () => {
        const print = readFingerprint(photo(2));
        expect(orient(print, 4).ratio).toBeCloseTo(3 / 4, 2);
        for (const o of ORIENTATIONS) expect(isTurned(o)).toBe(o >= 4);
        const quarter = 5;
        const round = [0, 1, 2, 3].reduce(p => orient(p, quarter), print);
        expect([...round.grey]).toEqual([...print.grey]);
        expect(round.ratio).toBeCloseTo(print.ratio);
    });

    it('counts bits', () => {
        for (const n of [0, 1, -1, 0x55555555, 1 << 31, 12345]) {
            expect(bitsSet(n)).toBe((n >>> 0).toString(2).split('1').length - 1);
        }
    });
});

describe('a library', () => {
    // Forty photos, each with a crop of itself somewhere after it.
    const prints = [
        ...Array.from({ length: 40 }, (_, i) => photo(i + 1)),
        ...Array.from({ length: 40 }, (_, i) => photo(i + 1, { size: 0.9, x: 0.05 })),
    ];
    const hashes = prints.map((hash, i) => ({ path: `/${i}.jpg`, hash }));
    const groupedBy = (of: number) => groupsFrom(hashes,
        Array.from({ length: of }, (_, mine) => pairsIn(prints, CLOSENESS.normal, { of, mine })).flat());

    it('gives the same groups however many workers share it', () => {
        const alone = groupedBy(1);
        expect(alone).toEqual(Array.from({ length: 40 }, (_, i) => [`/${i}.jpg`, `/${i + 40}.jpg`]));
        expect(groupedBy(2)).toEqual(alone);
        expect(groupedBy(3)).toEqual(alone);
    });

    it('leaves out what has no fingerprint, and says how far it has got', () => {
        const pairs: [number, number][] = [];
        const progress: number[] = [];
        findPairs([null, photo(1), null, photo(1)], CLOSENESS.normal, (a, b) => pairs.push([a, b]), { onProgress: p => progress.push(p) });
        expect(new Set(pairs.map(p => [...p].sort().join()))).toEqual(new Set(['1,3']));
        expect(progress[progress.length - 1]).toBe(1);
        expect(progress).toEqual([...progress].sort((a, b) => a - b));
    });

    it('is shared between workers only when it is large', () => {
        expect(workersFor(200, 8)).toBe(1);
        expect(workersFor(50_000, 8)).toBe(3);
        expect(workersFor(50_000, 2)).toBe(1);
        expect(workersFor(50_000, 1)).toBe(1);
    });
});

describe('groups', () => {
    it('join up: A with B and B with C is one group', () => {
        const groups = createGroups(6);
        groups.join(4, 2);
        groups.join(2, 1);
        groups.join(5, 3);
        expect(groups.together(1, 4)).toBe(true);
        expect(groups.together(1, 5)).toBe(false);
        expect(groups.list()).toEqual([[1, 2, 4], [3, 5]]);
    });

    it('are the same whatever order the pairs came in', () => {
        const pairs: [number, number][] = [[0, 5], [5, 3], [1, 4], [4, 2], [6, 7]];
        const hashes = Array.from({ length: 9 }, (_, i) => ({ path: `/${i}`, hash: '' }));
        const expected = [['/0', '/3', '/5'], ['/1', '/2', '/4'], ['/6', '/7']];
        expect(groupsFrom(hashes, pairs)).toEqual(expected);
        expect(groupsFrom(hashes, [...pairs].reverse().map(([a, b]) => [b, a] as const))).toEqual(expected);
    });
});
