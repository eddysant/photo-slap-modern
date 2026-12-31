import { activityFit, activityIn, type LearnedActivity } from './activities';
import { thingsNamed } from './things';

/**
 * Searching by a description ("birthday cake", "kids in the snow"). One small
 * model turns a photo into 512 numbers and another turns words into 512 more,
 * and the closer the two, the better the words describe the photo. TinyCLIP,
 * 25MB for both.
 *
 * It ranks; it does not know. So what it finds is shown likeliest first.
 */

export const DESCRIBE_SIZE = 224;
const DIMS = 512;

/** What a photo looks like, as text: it crosses to main and back, and is kept in a file. For a video, one after another for each scene. */
export type Look = string;

const LOOK_LENGTH = Math.ceil(DIMS / 3) * 4;
const MOST_SCENES = 20;
export const isLook = (value: unknown): value is Look =>
    typeof value === 'string' && value.length <= MOST_SCENES * LOOK_LENGTH && value.length % LOOK_LENGTH === 0 && /^(?:[A-Za-z0-9+/]{683}=)*$/.test(value);

/** One for a photo; for a video one for each scene, and none if there was nothing to see. */
export const looksIn = (look: Look): Look[] => Array.from({ length: look.length / LOOK_LENGTH }, (_, i) => look.slice(i * LOOK_LENGTH, (i + 1) * LOOK_LENGTH));

/** A byte a number loses nothing that shows in what is found. */
export function packLook(numbers: Float32Array): Look {
    let largest = 0;
    for (const n of numbers) largest = Math.max(largest, Math.abs(n));
    let bytes = '';
    for (const n of numbers) bytes += String.fromCharCode(Math.round((n / (largest || 1)) * 127) & 255);
    return btoa(bytes);
}

export function unpackLook(look: Look): Int8Array {
    const bytes = atob(look);
    const numbers = new Int8Array(DIMS);
    for (let i = 0; i < DIMS; i++) numbers[i] = bytes.charCodeAt(i);
    return numbers;
}

/**
 * How alike a frame is to a scene's average to be more of it. Of frames a
 * second apart 95 in 100 are this alike, and of two different clips 3.
 */
const SAME_SCENE = 0.75;

/**
 * A look for each scene of a video, from its frames. The average of a scene
 * says more than any one frame: of 800 clips of people doing things, 80 in 100
 * were found by it and 73 by a single frame, with as many wrong. The average of
 * a whole video finds nothing that is only in part of it: in clips put together
 * from six, 6 in 100, and by their scenes 81.
 */
export function lookOfVideo(frames: readonly { seen: { look?: Look } }[]): Look {
    const scenes: Float32Array[] = [];
    for (const { seen } of frames) {
        if (!seen.look) continue;
        const { numbers, length } = readLook(seen.look);
        const scene = scenes[scenes.length - 1] as Float32Array | undefined;
        const isSame = scene && numbers.reduce((sum, n, i) => sum + n * scene[i], 0) / length / Math.hypot(...scene) >= SAME_SCENE;
        if (!isSame) scenes.push(new Float32Array(DIMS));
        const into = scenes[scenes.length - 1];
        numbers.forEach((n, i) => { into[i] += n / length; });
    }
    return scenes.map(packLook).join('');
}

const MEAN = [0.48145466, 0.4578275, 0.40821073];
const SPREAD = [0.26862954, 0.26130258, 0.27577711];

/** Pixels as the photo model was taught to see them. */
export function toDescribeInput(rgba: Uint8ClampedArray): Float32Array {
    const n = rgba.length / 4;
    const out = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) out[c * n + i] = (rgba[i * 4 + c] / 255 - MEAN[c]) / SPREAD[c];
    return out;
}

const WORDS_AT_MOST = 77;

/**
 * Words as the numbers the word model reads: CLIP's own way of cutting them
 * up, joining the commonest pair of pieces first.
 */
export function createTokenizer(joins: string): (text: string) => BigInt64Array {
    const letters: string[] = [];
    const printable = (b: number) => (b >= 33 && b <= 126) || (b >= 161 && b <= 172) || (b >= 174 && b <= 255);
    let extra = 0;
    for (let b = 0; b < 256; b++) letters[b] = String.fromCharCode(printable(b) ? b : 256 + extra++);
    // Numbered with the printable ones first.
    const inOrder = [...letters.filter((_, b) => printable(b)), ...letters.filter((_, b) => !printable(b))];
    const rank = new Map(joins.split('\n').map((pair, i) => [pair, i]));
    const ids = new Map<string, number>();
    for (const piece of [...inOrder, ...inOrder.map(l => `${l}</w>`), ...[...rank.keys()].map(p => p.replace(' ', ''))]) ids.set(piece, ids.size);
    const start = ids.size;

    const cut = (word: string): number[] => {
        const pieces = Array.from(new TextEncoder().encode(word), b => letters[b]);
        pieces[pieces.length - 1] += '</w>';
        while (pieces.length > 1) {
            let best = Infinity, at = -1;
            for (let i = 0; i < pieces.length - 1; i++) {
                const r = rank.get(`${pieces[i]} ${pieces[i + 1]}`) ?? Infinity;
                if (r < best) { best = r; at = i; }
            }
            if (at < 0) break;
            const [left, right] = [pieces[at], pieces[at + 1]];
            for (let i = at; i < pieces.length - 1; i++) {
                if (pieces[i] === left && pieces[i + 1] === right) pieces.splice(i, 2, left + right);
            }
        }
        return pieces.map(p => ids.get(p)!);
    };

    return text => {
        const words = text.toLowerCase().match(/'s|'t|'re|'ve|'m|'ll|'d|\p{L}+|\p{N}|[^\s\p{L}\p{N}]+/gu) ?? [];
        const out = new BigInt64Array(WORDS_AT_MOST);
        [start, ...words.flatMap(cut).slice(0, WORDS_AT_MOST - 2), start + 1].forEach((id, i) => { out[i] = BigInt(id); });
        return out;
    };
}

/**
 * Ordinary descriptions of ordinary photos. How well words fit a photo means
 * little alone: a busy photo fits everything a little. What counts is how much
 * better they fit it than these do.
 */
export const ORDINARY = [
    'a photo', 'a photo of a person', 'a man standing', 'a woman', 'a group of people', 'a child', 'a dog', 'a cat',
    'an animal in a field', 'a bird', 'a car on a road', 'a street with buildings', 'a house', 'a room in a house', 'a kitchen',
    'a bathroom', 'a bedroom', 'an office desk', 'food on a plate', 'a drink on a table', 'a tree', 'flowers in a garden', 'grass',
    'the sky', 'clouds', 'the sea', 'a river', 'a mountain', 'snow', 'a city', 'a train', 'an airplane', 'a boat', 'a bicycle',
    'a sports game', 'a ball game', 'a sign with text', 'a screenshot', 'a document', 'a drawing', 'a black and white photo',
    'a close up', 'a dark photo', 'a sunny day', 'a crowd', 'a shop', 'a toy', 'clothes', 'a computer', 'a book', 'a statue',
    'a bridge', 'a beach', 'a forest', 'furniture', 'a window', 'a wall', 'the ground', 'a road', 'people eating',
] as const;

/** How the search says a thing, both ways added up. */
export const phrasings = (query: string) => [query, `a photo of ${query}`];

const dot = (a: Int8Array, b: Float32Array) => {
    let sum = 0;
    for (let i = 0; i < DIMS; i++) sum += a[i] * b[i];
    return sum;
};

export interface KnownLook { numbers: Int8Array; length: number; ordinary: number; spread: number }

/** What an activity is measured against, which needs no words. */
export function readLook(look: Look): Pick<KnownLook, 'numbers' | 'length'> {
    const numbers = unpackLook(look);
    return { numbers, length: Math.hypot(...numbers) || 1 };
}

/** A photo's look with how well the ordinary descriptions fit it, which does not depend on what is searched for. */
export function measureLook({ numbers, length }: ReturnType<typeof readLook>, ordinary: readonly Float32Array[]): KnownLook {
    const fits = ordinary.map(words => dot(numbers, words));
    const mean = fits.reduce((a, b) => a + b, 0) / fits.length;
    return { numbers, length, ordinary: mean, spread: Math.sqrt(fits.reduce((a, b) => a + (b - mean) ** 2, 0) / fits.length) || 1 };
}

/**
 * How many spreads better than the ordinary ones the words must fit. On 5,000
 * captioned photos half of what this shows is said to be there, and it finds
 * six in ten; of the first twenty, seven in ten. A search for something in
 * none of them (fireworks) found one photo.
 */
export const DESCRIBED = 1.8;

/**
 * The average of those 5,000 photos. Words that describe even this one
 * ("asdf", "mike", "best", half a word) describe nothing: by themselves each
 * would show a third of any library or more.
 */
export const AVERAGE_LOOK: Look = [
    'BAEB/wL8BP4F+vz+/wL/Av8BAAMA/wEXAv4A///+AgQA/QH//gD//AH8AfwA/f4BAv4IAAECAAL+Av4H/vwDAQH+AgL///8B/AEC/f/+AecE/wEHA/',
    '8AAPv/A/76AP8BAwH3+gL/AAIDAgT/AgMGAv/+Av0A/QH+Af0HAwABA/wA//4A/AL8AP7//vsCEP4D//4DBAACAgECAv/8/P0CACD//gQC/QIC////',
    'AAEDAf///v8A/wL+APwAAgP8+P8B/wEA/wMA/v////0C/wH+AQL7Af8AAfv+AwQF/fsDAgH+AAb/BAGB/wD/+wMBAv8CAP79Af/7//39//z/A//9Ag',
    'D/Av//AQX/AQD/AAH+Av78A/4CAQECAvwB/wMAA//9+wMC/xb+AAH+DAEABf8BAv3+AAMB/wD+AwIAAwICAAICAgICA/79A/wB/wIAAf8A/gL+/wIA',
    'AgAC+f0F//79A/7/A/4BAP4D/QD+AAEDAf8AAP3//gIB/f7+/wEA/gEC/gUB/wACAP3/AQAA/QP8/wH7/wD/AQX//QIC/QMC/wP7AQMBAuv/AP0DAf',
    'wBAgP+/wUB//wCAwP/+wH+APwC/wMC/QMAAQIBAv3++f4E/QEC/gAK//4B/wP/Af0C//79/v7//wEA/gEAAwL9A/0BAAACGAcC/TUJAQEB/vz6Av0=',
].join('');

/** How much better the words fit a photo than the ordinary ones do. */
export const fitOf = (words: Float32Array, { numbers, ordinary, spread }: KnownLook) => (dot(numbers, words) - ordinary) / spread;

/** The photos these words describe, likeliest first. `average` is `AVERAGE_LOOK`, measured. */
export function described(words: Float32Array, looks: ReadonlyMap<string, KnownLook>, average: KnownLook): string[] {
    if (fitOf(words, average) >= DESCRIBED) return [];
    const fits: [string, number][] = [];
    for (const [path, look] of looks) {
        const fit = fitOf(words, look);
        if (fit >= DESCRIBED) fits.push([path, fit]);
    }
    return fits.sort((a, b) => b[1] - a[1]).map(([path]) => path);
}

/**
 * The photos of an activity, likeliest first. What was learned says which;
 * where the search also says who, all of its words say in what order.
 * Women cooking were 7 in 20 of the first by the one, and 17 by the other.
 */
export function doing<T extends Pick<KnownLook, 'numbers' | 'length'>>(activity: LearnedActivity, looks: ReadonlyMap<string, T>, order?: (look: T) => number): string[] {
    const fits: [string, number][] = [];
    for (const [path, look] of looks) {
        const fit = activityFit(activity, look);
        if (fit >= 0) fits.push([path, order ? order(look) : fit]);
    }
    return fits.sort((a, b) => b[1] - a[1]).map(([path]) => path);
}

/** Said of files, not of what is in them. They would each fit a thousand photos. */
const ABOUT_FILES = new Set(['img', 'image', 'images', 'photo', 'photos', 'picture', 'pictures', 'pic', 'pics', 'dsc', 'pxl', 'vid', 'video', 'mov',
    'untitled', 'copy', 'edited', 'final', 'jpg', 'jpeg', 'png', 'heic', 'webp', 'the', 'and']);

/** What to look for by description; null for a search that things and names answer by themselves. */
export function toDescribe(query: string): string | null {
    const said = query.trim().toLowerCase().replace(/\s+/g, ' ');
    if (said.length < 3 || /[\d_.\\/]/.test(said)) return null;
    const words = said.split(' ');
    if (activityIn(said)) return said;
    if (thingsNamed(said) || words.every(w => thingsNamed(w)) || words.every(w => ABOUT_FILES.has(w))) return null;
    return said;
}
