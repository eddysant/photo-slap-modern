/**
 * Finding photos of a person: the faces in each photo, which of them are the
 * same person, and the names the user gives them.
 *
 * A model turns a face into 128 numbers that come out alike for the same
 * person (`workers/facesWorker.ts`). It knows nobody: a name is only ever one
 * the user typed. Nothing else is worked out from a face.
 */

/** 128 numbers, eight bits each, in base64. The same face in the same file always gives the same one. */
export type FaceLook = string;

export interface Face {
    /** Left, top, width and height in thousandths of the photo. */
    at: [number, number, number, number];
    look: FaceLook;
    /** In a video, how many seconds in. */
    t?: number;
}

export interface Person {
    id: string;
    /** Empty for someone the user does not want to be shown. */
    name: string;
    /** Faces the user has said are this person: what the others are compared with. */
    looks: FaceLook[];
    /** And faces that were taken for them and are not. */
    not: FaceLook[];
}

export const LOOK_LENGTH = 128;
export const MOST_FACES = 100;
export const MOST_LOOKS = 60;
export const MOST_NOT = 2000;

const LOOK_TEXT = /^[A-Za-z0-9+/]{171}=$/;
const isFaceLook = (value: unknown): value is FaceLook => typeof value === 'string' && LOOK_TEXT.test(value);

/** Whether this is something `facesWorker` could have said: it crosses to main and back, and is kept in a file. */
export const isFaces = (value: unknown): value is Face[] =>
    Array.isArray(value) && value.length <= MOST_FACES && value.every(face =>
        isFaceLook(face?.look) && Array.isArray(face.at) && face.at.length === 4 && face.at.every((n: unknown) => Number.isInteger(n))
        && (face.t === undefined || (typeof face.t === 'number' && face.t >= 0)));

/** The faces in a video, from its frames: the largest, when there are more than can be kept. */
export function facesOfVideo(frames: readonly { at: number; seen: { faces?: Face[] } }[]): Face[] {
    const all = frames.flatMap(({ at, seen }) => (seen.faces ?? []).map((face): Face => ({ ...face, t: Math.round(at * 100) / 100 })));
    if (all.length <= MOST_FACES) return all;
    const kept = new Set([...all].sort((a, b) => b.at[2] * b.at[3] - a.at[2] * a.at[3]).slice(0, MOST_FACES));
    return all.filter(face => kept.has(face));
}

export const isPeople = (value: unknown): value is Person[] =>
    Array.isArray(value) && value.length <= 5000 && value.every(p =>
        p && typeof p.id === 'string' && p.id.length <= 100 && typeof p.name === 'string' && p.name.length <= 100
        && Array.isArray(p.looks) && p.looks.length <= MOST_LOOKS && p.looks.every(isFaceLook)
        && Array.isArray(p.not) && p.not.length <= MOST_NOT && p.not.every(isFaceLook));

export function packFace(numbers: ArrayLike<number>): FaceLook {
    let most = 0;
    for (let i = 0; i < LOOK_LENGTH; i++) most = Math.max(most, Math.abs(numbers[i]));
    let text = '';
    for (let i = 0; i < LOOK_LENGTH; i++) text += String.fromCharCode(Math.round((numbers[i] / (most || 1)) * 127) & 255);
    return btoa(text);
}

/** Written into `into` at the length of one, so that multiplying two gives how alike they are. */
function unpackFace(look: FaceLook, into: Float32Array, at: number): void {
    const text = atob(look);
    let sum = 0;
    for (let i = 0; i < LOOK_LENGTH; i++) {
        const n = (text.charCodeAt(i) << 24) >> 24;
        into[at + i] = n;
        sum += n * n;
    }
    const length = Math.sqrt(sum) || 1;
    for (let i = 0; i < LOOK_LENGTH; i++) into[at + i] /= length;
}

export function unpackFaces(looks: readonly FaceLook[]): Float32Array {
    const all = new Float32Array(looks.length * LOOK_LENGTH);
    looks.forEach((look, i) => unpackFace(look, all, i * LOOK_LENGTH));
    return all;
}

/** How alike a face has to be to a group's average to be put with it at once. */
export const JOIN_AT = 0.55;
/** And two groups, to be made one. */
export const MERGE_AT = 0.52;
/** And a group, to somebody's named faces. */
export const KNOWN_AT = 0.5;
/**
 * And to be one face in one photo. A photo converted to WebP is read a little
 * differently: 0.998 and up, where two photos of a person taken minutes apart gave 0.96.
 */
export const SAME_AT = 0.99;

const alike = (a: Float32Array, i: number, b: Float32Array, j: number): number => {
    let sum = 0;
    for (let k = 0; k < LOOK_LENGTH; k += 4) {
        sum += a[i + k] * b[j + k] + a[i + k + 1] * b[j + k + 1] + a[i + k + 2] * b[j + k + 2] + a[i + k + 3] * b[j + k + 3];
    }
    return sum;
};

/** The sign of each number: two looks as alike as anything asks for here agree on most of them, which is quick to count. */
const SIGN_WORDS = LOOK_LENGTH / 32;
const MOST_SIGNS_APART = 56;
function signsOf(looks: Float32Array, at: number, into: Uint32Array, to: number): void {
    for (let w = 0; w < SIGN_WORDS; w++) {
        let bits = 0;
        for (let b = 0; b < 32; b++) if (looks[at + w * 32 + b] > 0) bits |= 1 << b;
        into[to + w] = bits;
    }
}
const bitsIn = (n: number): number => {
    n -= (n >>> 1) & 0x55555555;
    n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
    return Math.imul((n + (n >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
};

/** Averages of groups, each kept both as a sum and at the length of one. */
class Averages {
    count = 0;
    readonly sizes: number[] = [];
    sums: Float32Array;
    means: Float32Array;
    signs: Uint32Array;

    constructor(room: number) {
        this.sums = new Float32Array(room * LOOK_LENGTH);
        this.means = new Float32Array(room * LOOK_LENGTH);
        this.signs = new Uint32Array(room * SIGN_WORDS);
    }

    add(from: Float32Array, at: number, size: number, group = this.count): number {
        if (group === this.count) { this.count++; this.sizes[group] = 0; }
        const g = group * LOOK_LENGTH;
        let sum = 0;
        for (let k = 0; k < LOOK_LENGTH; k++) sum += (this.sums[g + k] += from[at + k]) ** 2;
        const length = Math.sqrt(sum) || 1;
        for (let k = 0; k < LOOK_LENGTH; k++) this.means[g + k] = this.sums[g + k] / length;
        signsOf(this.means, g, this.signs, group * SIGN_WORDS);
        this.sizes[group] += size;
        return group;
    }

    /** The group most like this one, if it is at least this much so, and may be the same person. */
    closest(from: Float32Array, at: number, signs: Uint32Array, signsAt: number, atLeast: number, mayBe: (group: number) => boolean): number {
        let best = -1;
        let most = atLeast;
        for (let g = 0; g < this.count; g++) {
            const s = g * SIGN_WORDS;
            const apart = bitsIn(this.signs[s] ^ signs[signsAt]) + bitsIn(this.signs[s + 1] ^ signs[signsAt + 1])
                + bitsIn(this.signs[s + 2] ^ signs[signsAt + 2]) + bitsIn(this.signs[s + 3] ^ signs[signsAt + 3]);
            if (apart > MOST_SIGNS_APART) continue;
            const how = alike(this.means, g * LOOK_LENGTH, from, at);
            if (how >= most && mayBe(g)) { most = how; best = g; }
        }
        return best;
    }
}

/** More than now and then: a collage or a mirror does show somebody twice. */
const TOGETHER = 0.2;
function areSeenTogether(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
    const [few, many] = a.size < b.size ? [a, b] : [b, a];
    let both = 0;
    few.forEach(photo => { if (many.has(photo)) both++; });
    return both > few.size * TOGETHER;
}

/**
 * Which faces are the same person: a group number for each. `photos` says
 * which photo each face is in, faces of one photo standing together. Each
 * frame of a video is a photo here.
 *
 * Each face joins the group whose average it is most like, or starts one, and
 * then groups that turn out alike are made one, largest first. An average of
 * several faces says far more about a person than any one of them, which is
 * why this is not done by comparing faces in pairs.
 *
 * Two people who keep turning up in the same photos are two people, however
 * alike they look: brothers, or a mother and daughter.
 */
export function groupFaces(looks: Float32Array, photos: ArrayLike<number>): Int32Array {
    const n = photos.length;
    const groupOf = new Int32Array(n);
    const signs = new Uint32Array(n * SIGN_WORDS);
    let groups = new Averages(n);
    const lastPhoto: number[] = [];
    for (let i = 0; i < n; i++) {
        signsOf(looks, i * LOOK_LENGTH, signs, i * SIGN_WORDS);
        const close = groups.closest(looks, i * LOOK_LENGTH, signs, i * SIGN_WORDS, JOIN_AT, g => lastPhoto[g] !== photos[i]);
        groupOf[i] = groups.add(looks, i * LOOK_LENGTH, 1, close < 0 ? undefined : close);
        lastPhoto[groupOf[i]] = photos[i];
    }
    let photosOf: Set<number>[] = Array.from({ length: groups.count }, () => new Set());
    for (let i = 0; i < n; i++) photosOf[groupOf[i]].add(photos[i]);
    for (let pass = 0; pass < 6; pass++) {
        const order = Array.from({ length: groups.count }, (_, g) => g).sort((a, b) => groups.sizes[b] - groups.sizes[a] || a - b);
        const merged = new Averages(groups.count);
        const mergedPhotos: Set<number>[] = [];
        const became = new Int32Array(groups.count);
        for (const g of order) {
            const close = merged.closest(groups.means, g * LOOK_LENGTH, groups.signs, g * SIGN_WORDS, MERGE_AT, m => !areSeenTogether(mergedPhotos[m], photosOf[g]));
            became[g] = merged.add(groups.sums, g * LOOK_LENGTH, groups.sizes[g], close < 0 ? undefined : close);
            const seen = (mergedPhotos[became[g]] ??= new Set());
            photosOf[g].forEach(photo => seen.add(photo));
        }
        for (let i = 0; i < n; i++) groupOf[i] = became[groupOf[i]];
        const isSettled = merged.count === groups.count;
        groups = merged;
        photosOf = mergedPhotos;
        if (isSettled) break;
    }
    return groupOf;
}

/** A face and the photo or video it is in. */
export interface FaceIn extends Face { path: string }

/** The faces themselves, or where each is in a list. */
export interface FoundPeople<T = FaceIn> {
    /** Everyone in `people`, with their faces, the most like them first. */
    known: { id: string; faces: T[] }[];
    /** Faces that are one person whom nobody has named, most photos and videos first. */
    groups: T[][];
}

export const NOBODY: FoundPeople = { known: [], groups: [] };

/** How well a face or an average fits somebody: by the three of their named faces it is most like. */
function fitOf(from: Float32Array, at: number, theirs: Float32Array): number {
    const n = theirs.length / LOOK_LENGTH;
    if (n === 0) return -1;
    const top = [-1, -1, -1];
    for (let i = 0; i < n; i++) {
        const how = alike(from, at, theirs, i * LOOK_LENGTH);
        if (how > top[0]) { top[2] = top[1]; top[1] = top[0]; top[0] = how; }
        else if (how > top[1]) { top[2] = top[1]; top[1] = how; }
        else if (how > top[2]) top[2] = how;
    }
    const used = Math.min(3, n);
    return top.slice(0, used).reduce((a, b) => a + b, 0) / used;
}

/**
 * Puts the names to the groups. A group goes to whoever it has a named face
 * of, or else to whoever it is most like; one with named faces of two people
 * is shared out between them. A face that was said not to be somebody never
 * goes to them again, also when its photo has been converted since. `files`
 * says which file each face is in.
 */
export function whoIsWho(
    faces: readonly FaceLook[], looks: Float32Array, groupOf: ArrayLike<number>, files: ArrayLike<number>, people: readonly Person[],
): FoundPeople<number> {
    const theirs = people.map(p => unpackFaces(p.looks));
    const saidOf = new Map<FaceLook, number>();
    people.forEach((p, i) => p.looks.forEach(look => saidOf.set(look, i)));
    const nots = people.map(p => unpackFaces(p.not));
    const isNot = (i: number, p: number) => {
        for (let at = 0; at < nots[p].length; at += LOOK_LENGTH) if (alike(looks, i * LOOK_LENGTH, nots[p], at) >= SAME_AT) return true;
        return false;
    };

    const members: number[][] = [];
    faces.forEach((_, i) => (members[groupOf[i]] ??= []).push(i));

    const known: number[][] = people.map(() => []);
    const groups: number[][] = [];
    const averageOf = (of: readonly number[]) => {
        const average = new Averages(1);
        for (const i of of) average.add(looks, i * LOOK_LENGTH, 1, average.count ? 0 : undefined);
        return average.means;
    };
    const closestOf = (from: Float32Array, at: number, among: readonly number[], isOut?: Set<number>) => {
        let best = -1;
        let most = -1;
        for (const p of among) {
            if (isOut?.has(p)) continue;
            const fit = fitOf(from, at, theirs[p]);
            if (fit > most) { most = fit; best = p; }
        }
        return { best, most };
    };
    const everyone = people.map((_, i) => i);

    for (const all of members) {
        if (!all) continue;
        const said = [...new Set(all.flatMap(i => saidOf.get(faces[i]) ?? []))];
        const average = averageOf(all);
        const { best, most } = closestOf(average, 0, said.length > 0 ? said : everyone);
        const isKnown = said.length > 0 || most >= KNOWN_AT;
        if (!isKnown) {
            groups.push(all);
            continue;
        }
        const left: number[] = [];
        for (const i of all) {
            const named = saidOf.get(faces[i]);
            if (named !== undefined) known[named].push(i);
            else if (said.length < 2 && !isNot(i, best)) known[best].push(i);
            else {
                const out = new Set(everyone.filter(p => isNot(i, p)));
                const one = closestOf(looks, i * LOOK_LENGTH, out.size > 0 ? everyone : said, out);
                if (one.best >= 0 && (out.size === 0 || one.most >= KNOWN_AT)) known[one.best].push(i);
                else left.push(i);
            }
        }
        if (left.length > 0) groups.push(left);
    }

    const typicalFirst = (of: number[]): number[] => {
        const average = averageOf(of);
        const how = new Map(of.map(i => [i, alike(looks, i * LOOK_LENGTH, average, 0)]));
        return [...of].sort((a, b) => how.get(b)! - how.get(a)!);
    };
    return {
        known: people.map((p, i) => ({ id: p.id, faces: typicalFirst(known[i]) })),
        // Somebody in one file only is a passer-by more often than not, and there are thousands of them.
        groups: groups.map(of => ({ of, in: new Set(of.map(i => files[i])).size })).filter(g => g.in > 1)
            .sort((a, b) => b.in - a.in).map(g => typicalFirst(g.of)),
    };
}

/** At most `most` of them, evenly spread. */
const spreadOf = <T,>(all: readonly T[], most: number): T[] =>
    all.length <= most ? [...all] : Array.from({ length: most }, (_, i) => all[Math.floor((i * all.length) / most)]);

const LOOKS_AT_ONCE = 20;

const isNamed = (p: Person, name: string) => p.name !== '' && p.name.toLowerCase() === name.trim().toLowerCase();

/** What to compare with from now on, from faces that are the same person, the most like them first: not the last tenth, where a wrong one would be. */
const looksFrom = (faces: readonly { look: FaceLook }[]) =>
    spreadOf([...new Set(faces.slice(0, Math.max(1, Math.ceil(faces.length * 0.9))).map(f => f.look))], LOOKS_AT_ONCE);

const together = (a: readonly FaceLook[], b: readonly FaceLook[]) => {
    const all = [...new Set([...a, ...b])];
    return spreadOf(all, MOST_LOOKS);
};

/** These faces are `name`: somebody new, or more of somebody already named. An empty name is somebody not to be shown. */
export function nameFaces(people: readonly Person[], faces: readonly { look: FaceLook }[], name: string, newId: string): Person[] {
    const looks = looksFrom(faces);
    const said = name.trim().slice(0, 100);
    const taken = new Set(looks);
    const others = people.map(p => ({
        ...p,
        looks: isNamed(p, said) ? together(p.looks, looks) : p.looks.filter(l => !taken.has(l)),
        not: isNamed(p, said) ? p.not.filter(l => !taken.has(l)) : p.not,
    }));
    return others.some(p => isNamed(p, said)) ? others : [...others, { id: newId, name: said, looks, not: [] }];
}

/** A name somebody else has already makes one person of the two. */
export function renamePerson(people: readonly Person[], id: string, name: string): Person[] {
    const said = name.trim().slice(0, 100);
    const person = people.find(p => p.id === id);
    if (!person || !said) return [...people];
    const same = people.find(p => p.id !== id && isNamed(p, said));
    if (!same) return people.map(p => (p.id === id ? { ...p, name: said } : p));
    return people.filter(p => p.id !== id).map(p => (p.id !== same.id ? p : {
        ...p,
        looks: together(p.looks, person.looks),
        not: [...new Set([...p.not, ...person.not])].slice(-MOST_NOT),
    }));
}

export function notThem(people: readonly Person[], id: string, looks: readonly FaceLook[]): Person[] {
    const out = new Set(looks);
    return people.map(p => (p.id !== id ? p : {
        ...p,
        looks: p.looks.filter(l => !out.has(l)),
        not: [...new Set([...p.not, ...looks])].slice(-MOST_NOT),
    }));
}

export const forgetPerson = (people: readonly Person[], id: string): Person[] => people.filter(p => p.id !== id);

/** The face to show for a group: a large one among those most like the rest. */
export const coverOf = (faces: readonly FaceIn[]): FaceIn =>
    faces.slice(0, 12).reduce((a, b) => (b.at[2] * b.at[3] > a.at[2] * a.at[3] ? b : a));

export interface NamedPhotos { name: string; paths: ReadonlySet<string> }

const BETWEEN = /^(?:and|with|&|\+|,|\s)+|(?:and|with|&|\+|,|\s)+$/gu;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Takes the names out of a search: "dad swimming" is photos of Dad, searched
 * for "swimming". Several names want everyone in the same photo.
 */
export function namesIn(query: string, named: readonly NamedPhotos[]): { is: ((file: { path: string; name: string }) => boolean) | null; rest: string } {
    let rest = query;
    const tests: ((file: { path: string; name: string }) => boolean)[] = [];
    for (const { name, paths } of [...named].sort((a, b) => b.name.length - a.name.length)) {
        const word = new RegExp(`(?<![\\p{L}\\p{N}])${escaped(name)}(?![\\p{L}\\p{N}])`, 'iu');
        if (!word.test(rest)) continue;
        rest = rest.replace(word, ' ');
        // A file called after them still counts, as it does for a thing.
        tests.push(file => paths.has(file.path) || word.test(file.name));
    }
    if (tests.length === 0) return { is: null, rest: query };
    return { is: file => tests.every(is => is(file)), rest: rest.replace(/\s+/g, ' ').replace(BETWEEN, '').trim() };
}
