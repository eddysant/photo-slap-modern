import modelUrl from '../assets/tinyclip_text.onnx?url';
import wordsUrl from '../assets/tinyclip_words.txt?url';
import { AVERAGE_LOOK, createTokenizer, described, measureLook, ORDINARY, phrasings, type KnownLook, type Look } from '../describe';
import { openModel } from './model';

// Holds the looks of the photos on show, and finds the ones some words describe.

export interface DescribeRequest {
    /** Looks learned since the last one. */
    looks: [string, Look][];
    /** Among these, in no order. */
    query: string | null;
}
export interface DescribeMessage { query: string; paths: string[] }

const run = openModel(modelUrl);
const words = async (texts: readonly string[]) => {
    const tokenize = await tokenizer;
    const out: Float32Array[] = [];
    for (const text of texts) out.push(await run(tokenize(text), [1, 77]));
    return out;
};
const tokenizer = fetch(wordsUrl).then(r => r.text()).then(createTokenizer);
const ordinary = words(ORDINARY);
const looks = new Map<string, KnownLook>();

let queue = Promise.resolve();
self.onmessage = (e: MessageEvent<DescribeRequest>) => {
    const { looks: more, query } = e.data;
    queue = queue.then(async () => {
        const against = await ordinary;
        for (const [path, look] of more) looks.set(path, measureLook(look, against));
        if (query === null) return;
        const [one, other] = await words(phrasings(query));
        const paths = described(one.map((n, i) => (n + other[i]) / 2), looks, measureLook(AVERAGE_LOOK, against));
        (self as unknown as { postMessage(m: DescribeMessage): void }).postMessage({ query, paths });
    });
};
