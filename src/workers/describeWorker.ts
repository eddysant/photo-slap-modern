import learned from '../assets/activities.json';
import modelUrl from '../assets/tinyclip_text.onnx?url';
import wordsUrl from '../assets/tinyclip_words.txt?url';
import { activityIn } from '../activities';
import { AVERAGE_LOOK, createTokenizer, described, doing, fitOf, measureLook, ORDINARY, phrasings, readLook, unpackLook, type KnownLook, type Look } from '../describe';
import { openModel } from './model';

// Holds the looks of the photos on show, and finds the ones some words describe.

export interface DescribeRequest {
    /** Looks learned since the last one. */
    looks: [string, Look][];
    /** Among these, in no order. */
    query: string | null;
}
export interface DescribeMessage { query: string; paths: string[] }

// The words' model, and what it needs, are for a search that has to read words:
// what an activity looks like is known without.
const run = openModel(modelUrl);
let tokenizer: Promise<ReturnType<typeof createTokenizer>> | null = null;
const words = async (texts: readonly string[]) => {
    const tokenize = await (tokenizer ??= fetch(wordsUrl).then(r => r.text()).then(createTokenizer));
    const out: Float32Array[] = [];
    for (const text of texts) out.push(await run(tokenize(text), [1, 77]));
    return out;
};
let ordinary: Promise<Float32Array[]> | null = null;

const looks = new Map<string, ReturnType<typeof readLook>>();
const measured = new Map<string, KnownLook>();
async function measureAll() {
    const against = await (ordinary ??= words(ORDINARY));
    for (const [path, look] of looks) if (!measured.has(path)) measured.set(path, measureLook(look, against));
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
            looks.set(path, readLook(look));
            measured.delete(path);
        }
        if (query === null) return;
        (self as unknown as { postMessage(m: DescribeMessage): void }).postMessage({ query, paths: await find(query) });
    });
};
