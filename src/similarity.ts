import { findPairs, type Alikeness, type Closeness, type Share } from './photoMatch';
import type { PathHash } from './hashReuse';

/**
 * How alike two photos have to be at the marks on the finder's slider, which
 * can be put anywhere between them. 0 is identical files, and not done here.
 *
 * Set by trying them on 5,000 everyday photos (12.5 million pairs) and on 24
 * kinds of altered copy of 400 of them. Strict found nothing among the
 * different ones. Normal found three pairs, all of them really the same scene,
 * Loose about three more that were not, and Loosest about fifty.
 */
export const CLOSENESS = {
    /** The same picture, however it was saved: another size, quality or colouring. */
    strict: { code: 12, likeness: 0.97, overlap: 0.9, whole: true },
    /** And cropped, straightened, turned or mirrored. */
    normal: { code: 12, likeness: 0.95, overlap: 0.4, whole: false },
    /** And the same scene a moment later. */
    loose: { code: 14, likeness: 0.93, overlap: 0.45, whole: false },
    /** And a third cropped away, or a scene that has moved on. */
    loosest: { code: 16, likeness: 0.89, overlap: 0.45, whole: false },
} satisfies Record<string, Closeness>;

const MARKS: Closeness[] = [CLOSENESS.strict, CLOSENESS.normal, CLOSENESS.loose, CLOSENESS.loosest];

/** The slider's marks: 0 is exact, 1 Strict, 2 Normal, and so on to this. */
export const LOOSEST = MARKS.length;
const NOTCHES = 10;
export const LEVEL_STEP = 1 / NOTCHES;
const notchOf = (level: number) => Math.round(level * NOTCHES);
/** Links are made from here on: between identical and Strict there is nothing. */
const FIRST = NOTCHES;

/** Where the slider lands when it is let go at `level`. */
export function settleLevel(level: number): number {
    if (!Number.isFinite(level) || level < 0.5) return 0;
    return notchOf(Math.min(LOOSEST, Math.max(1, level))) / NOTCHES;
}

/** What the slider asks for at `level`, from 1 up. */
export function closenessAt(level: number): Closeness {
    const notch = notchOf(level);
    const from = MARKS[Math.floor(notch / NOTCHES) - 1];
    const along = (notch % NOTCHES) / NOTCHES;
    if (along === 0) return from;
    const to = MARKS[Math.floor(notch / NOTCHES)];
    const between = (a: number, b: number) => a + (b - a) * along;
    return {
        code: Math.floor(between(from.code, to.code)),
        likeness: between(from.likeness, to.likeness),
        overlap: between(from.overlap, to.overlap),
        whole: to.whole,
    };
}

const STEPS = Array.from({ length: LOOSEST * NOTCHES - FIRST + 1 }, (_, i) => closenessAt((FIRST + i) / NOTCHES));

/**
 * The first notch at which two photos this alike are taken for the same one.
 * They are at every looser one too, whatever it asks for by itself: a slider
 * moved to find more never loses what it had found.
 */
export function notchFor(how: Alikeness): number {
    const at = STEPS.findIndex(step => how.code <= step.code && how.likeness >= step.likeness
        && how.overlap >= step.overlap && (how.whole || !step.whole));
    return at < 0 ? Infinity : FIRST + at;
}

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

/** Two photos that are the same one, and the notch from which they are. */
export type Link = [a: number, b: number, notch: number];

/**
 * Only the links that matter: tightest first, each that joins two not joined
 * yet. The groups at any level are the same with the rest left out, and a
 * burst of a hundred is ninety-nine links instead of five thousand.
 */
export function neededLinks(count: number, links: readonly Link[]): Link[] {
    const groups = createGroups(count);
    return [...links].sort((x, y) => x[2] - y[2] || x[0] - y[0] || x[1] - y[1]).filter(([a, b]) => {
        if (groups.together(a, b)) return false;
        groups.join(a, b);
        return true;
    });
}

/** The links one worker finds, up to the loosest level that will be asked about. */
export function linksIn(prints: readonly (string | null)[], loosest: number, share: Share, onProgress?: (done: number) => void): Link[] {
    const steps = STEPS.slice(0, notchOf(loosest) - FIRST + 1);
    const last = steps[steps.length - 1];
    const same = createGroups(prints.length);
    const links: Link[] = [];
    findPairs(prints, { ...last, overlap: Math.min(...steps.map(s => s.overlap)) }, (a, b, how) => {
        const notch = notchFor(how);
        if (notch > notchOf(loosest)) return;
        links.push([a, b, notch]);
        // Joined at the first notch is joined at them all, so there is nothing
        // more to learn of any two that are. It is what keeps a burst of a
        // hundred from being lined up ten thousand times.
        if (notch === FIRST) same.join(a, b);
    }, { share, alreadyTogether: same.together, onProgress });
    return neededLinks(prints.length, links);
}

/** What a scan found, to be grouped at any level up to the one it went to. */
export interface Matches {
    /** The photos that are like some other, in scan order. */
    files: string[];
    /** Between places in `files`. */
    links: Link[];
    /** How far the scan looked. */
    loosest: number;
}

export function matchesFrom(hashes: readonly PathHash[], links: readonly Link[], loosest: number): Matches {
    const needed = neededLinks(hashes.length, links);
    const used = [...new Set(needed.flatMap(([a, b]) => [a, b]))].sort((a, b) => a - b);
    const place = new Map(used.map((i, k) => [i, k]));
    return {
        files: used.map(i => hashes[i].path),
        links: needed.map(([a, b, notch]) => [place.get(a)!, place.get(b)!, notch]),
        loosest,
    };
}

export function groupsAt({ files, links }: Matches, level: number): string[][] {
    const groups = createGroups(files.length);
    for (const [a, b, notch] of links) if (notch <= notchOf(level)) groups.join(a, b);
    return groups.list().map(group => group.map(i => files[i]));
}

/** Photos up to which comparing them as loosely as the slider goes is a matter of seconds. */
const FEW_ENOUGH = 8000;

/**
 * How far a scan started at `level` looks. The looser, the longer: 50,000
 * photos take five times as long at Loosest as at Normal. A large library is
 * therefore compared up to the mark it was asked for, and again if the slider
 * is moved beyond.
 */
export const lookAsFarAs = (level: number, photos: number) => (photos <= FEW_ENOUGH ? LOOSEST : Math.ceil(level));

/** Photos under which one worker is quicker than starting several. */
const WORTH_SHARING = 1500;
/** Each keeps its own copy of the library's fingerprints, so not one for every core. */
const MOST_WORKERS = 3;

export function workersFor(photos: number, cores: number): number {
    return photos < WORTH_SHARING ? 1 : Math.max(1, Math.min(MOST_WORKERS, cores - 1));
}
