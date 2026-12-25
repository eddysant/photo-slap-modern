import { findPairs, type Closeness, type Share } from './photoMatch';
import type { PathHash } from './hashReuse';

/**
 * How alike two photos have to be at each step of the finder's slider.
 *
 * Set by trying them on 5,000 everyday photos (12.5 million pairs) and on 24
 * kinds of altered copy of 400 of them. Strict found nothing among the
 * different ones. Normal found three pairs, all of them really the same scene,
 * and Loose about three more that were not.
 */
export const CLOSENESS = {
    /** The same picture, however it was saved: another size, quality or colouring. */
    strict: { code: 12, likeness: 0.97, overlap: 0.9, whole: true },
    /** And cropped, straightened, turned or mirrored. */
    normal: { code: 12, likeness: 0.95, overlap: 0.4, whole: false },
    /** And the same scene a moment later. */
    loose: { code: 14, likeness: 0.93, overlap: 0.45, whole: false },
} satisfies Record<string, Closeness>;

/** Things joined in pairs, and the groups that makes: A with B and B with C is one group. */
export function createGroups(count: number) {
    const parent = Int32Array.from({ length: count }, (_, i) => i);
    const root = (i: number) => {
        while (parent[i] !== i) i = parent[i] = parent[parent[i]];
        return i;
    };
    return {
        /** The earlier one leads, so that groups come out the same whatever order the pairs did. */
        join(a: number, b: number) {
            const [first, second] = [root(a), root(b)].sort((x, y) => x - y);
            parent[second] = first;
        },
        together: (a: number, b: number) => root(a) === root(b),
        /** Groups of two or more, by their first member, each in order. */
        list(): number[][] {
            const byRoot = new Map<number, number[]>();
            for (let i = 0; i < count; i++) {
                const group = byRoot.get(root(i));
                if (group) group.push(i); else byRoot.set(root(i), [i]);
            }
            return [...byRoot.values()].filter(group => group.length > 1);
        },
    };
}

/** The pairs one worker finds, leaving out any its earlier ones already imply. */
export function pairsIn(prints: string[], closeness: Closeness, share: Share, onProgress?: (done: number) => void): [number, number][] {
    const groups = createGroups(prints.length);
    const pairs: [number, number][] = [];
    findPairs(prints, closeness, (a, b) => { pairs.push([a, b]); groups.join(a, b); },
        { share, alreadyTogether: groups.together, onProgress });
    return pairs;
}

export function groupsFrom(hashes: readonly PathHash[], pairs: Iterable<readonly [number, number]>): string[][] {
    const groups = createGroups(hashes.length);
    for (const [a, b] of pairs) groups.join(a, b);
    return groups.list().map(group => group.map(i => hashes[i].path));
}

/** Photos under which one worker is quicker than starting several. */
const WORTH_SHARING = 1500;
/** Each keeps its own copy of the library's fingerprints, so not one for every core. */
const MOST_WORKERS = 3;

export function workersFor(photos: number, cores: number): number {
    return photos < WORTH_SHARING ? 1 : Math.max(1, Math.min(MOST_WORKERS, cores - 1));
}
