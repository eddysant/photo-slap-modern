import learned from '../assets/activities.json';
import wordsUrl from '../assets/tinyclip_words.txt?url';
import { activityIn } from '../activities';
import { AVERAGE_LOOK, createTokenizer, described, doing, fitOf, looksIn, measureLook, ORDINARY, phrasings, readLook, unpackLook, type KnownLook, type Look } from '../describe';
import { modelUrl } from '../utils';
import { openModel } from './model';

// Holds the looks of the photos and videos on show, and finds the ones some words describe.

export interface DescribeRequest {
    /** Looks learned since the last one. */
    looks: [string, Look][];
    /** Among these, in no order. */
    query: string | null;
}
export interface DescribeMessage { query: string; paths: string[] }

// The words' model, and what it needs, are for a search that has to read words:
// what an activity looks like is known without.
const run = openModel(modelUrl('words'));
let tokenizer: Promise<ReturnType<typeof createTokenizer>> | null = null;
const words = async (texts: readonly string[]) => {
    const tokenize = await (tokenizer ??= fetch(wordsUrl).then(r => r.text()).then(createTokenizer));
    const out: Float32Array[] = [];
    for (const text of texts) out.push(await run(tokenize(text), [1, 77]));
    return out;
};
let ordinary: Promise<Float32Array[]> | null = null;

// A video has one for each scene, and goes by the one that fits best.
const placeOf = (path: string, scene: number) => `${path}\0${scene}`;
const pathsOf = (places: readonly string[]) => [...new Set(places.map(p => p.slice(0, p.indexOf('\0'))))];
const looks = new Map<string, ReturnType<typeof readLook>>();
const measured = new Map<string, KnownLook>();
async function measureAll() {
    const against = await (ordinary ??= words(ORDINARY));
    for (const [place, look] of looks) if (!measured.has(place)) measured.set(place, measureLook(look, against));
    return against;
}
async function meaning(query: string) {
    const [one, other] = await words(phrasings(query));
    return one.map((n, i) => (n + other[i]) / 2);
}

async function find(query: string): Promise<string[]> {
    const activity = activityIn(query);
    if (!activity) {
        const against = await measureAll();
        return described(await meaning(query), measured, measureLook(readLook(AVERAGE_LOOK), against));
    }
    const [enough, counts] = (learned as unknown as Record<string, [number, Look]>)[activity.name];
    const what = { enough, counts: unpackLook(counts) };
    if (!activity.saysWho) return doing(what, looks);
    await measureAll();
    const said = await meaning(query);
    return doing(what, measured, look => fitOf(said, look));
}

let queue = Promise.resolve();
self.onmessage = (e: MessageEvent<DescribeRequest>) => {
    const { looks: more, query } = e.data;
    queue = queue.then(async () => {
        for (const [path, look] of more) {
            for (let i = 0; looks.delete(placeOf(path, i)); i++) measured.delete(placeOf(path, i));
            looksIn(look).forEach((one, i) => looks.set(placeOf(path, i), readLook(one)));
        }
        if (query === null) return;
        (self as unknown as { postMessage(m: DescribeMessage): void }).postMessage({ query, paths: pathsOf(await find(query)) });
    });
};
