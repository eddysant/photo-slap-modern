import type { Detection } from './subject';

/**
 * Searching by what is in a photo: the 80 things the model knows (COCO), what
 * people call them, and what a search in the grid asks for.
 *
 * It finds a dog, not your dog, and has no word for a beach or a birthday.
 */

const NAMES = [
    'person', 'bicycle', 'car', 'motorcycle', 'airplane', 'bus', 'train', 'truck', 'boat', 'traffic light',
    'fire hydrant', 'stop sign', 'parking meter', 'bench', 'bird', 'cat', 'dog', 'horse', 'sheep', 'cow',
    'elephant', 'bear', 'zebra', 'giraffe', 'backpack', 'umbrella', 'handbag', 'tie', 'suitcase', 'frisbee',
    'skis', 'snowboard', 'ball', 'kite', 'baseball bat', 'baseball glove', 'skateboard', 'surfboard', 'tennis racket', 'bottle',
    'wine glass', 'cup', 'fork', 'knife', 'spoon', 'bowl', 'banana', 'apple', 'sandwich', 'orange',
    'broccoli', 'carrot', 'hot dog', 'pizza', 'donut', 'cake', 'chair', 'couch', 'plant', 'bed',
    'table', 'toilet', 'tv', 'laptop', 'mouse', 'remote', 'keyboard', 'phone', 'microwave', 'oven',
    'toaster', 'sink', 'fridge', 'book', 'clock', 'vase', 'scissors', 'teddy bear', 'hair dryer', 'toothbrush',
];

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const id = (name: string) => NAMES.indexOf(name);

/** Other words for them, and words for several at once. */
const ALSO = new Map(Object.entries({
    people: [0], human: [0],
    animal: range(14, 23), pet: [id('cat'), id('dog')], puppy: [id('dog')], puppies: [id('dog')], kitten: [id('cat')],
    vehicle: range(1, 8), bike: [id('bicycle'), id('motorcycle')], motorbike: [id('motorcycle')], plane: [id('airplane')],
    aeroplane: [id('airplane')], ship: [id('boat')],
    food: range(46, 55), fruit: [id('banana'), id('apple'), id('orange')], doughnut: [id('donut')],
    sofa: [id('couch')], television: [id('tv')], telephone: [id('phone')], cellphone: [id('phone')],
    refrigerator: [id('fridge')], computer: [id('laptop')], ski: [id('skis')], purse: [id('handbag')], luggage: [id('suitcase')],
    knives: [id('knife')], hydrant: [id('fire hydrant')], 'sports ball': [id('ball')], 'cell phone': [id('phone')],
}));

/** Which things a word or phrase means; null when it is not a thing's name. Whole words only: "car" is not "card". */
export function thingsNamed(phrase: string): readonly number[] | null {
    const said = phrase.trim().toLowerCase();
    for (const word of [said, said.replace(/s$/, ''), said.replace(/es$/, '')]) {
        const at = id(word);
        if (at >= 0) return [at];
        const also = ALSO.get(word);
        if (also) return also;
    }
    return null;
}

/**
 * How sure the model has to be. Over 2,000 labelled photos this shows 85 to 90
 * in 100 rightly, and finds 8 in 10 of what takes up more than a fiftieth of
 * the photo (people: 97). Something missed cannot be seen to be missing, so it
 * leans towards showing too much.
 */
export const THING_FOUND = 0.35;

/** What was found, each thing once. */
export const thingsIn = (detections: readonly Detection[], atLeast = THING_FOUND) =>
    [...new Set(detections.filter(d => d.score >= atLeast).map(d => d.label))].sort((a, b) => a - b);

/**
 * A video is looked at several times, so it gets that many chances to be wrong
 * about it: a thing counts when it was seen in two frames, or in one by a model
 * this sure. Of 35 seen once and less surely, in clips from YouTube, about ten were there.
 */
const THING_SURE = 0.6;

/** What was found in a frame: what the model is sure of twice, as if it were in two. */
export const thingsInFrame = (detections: readonly Detection[]) => [...thingsIn(detections), ...thingsIn(detections, THING_SURE)];

/** What is in a video, from its frames. */
export function thingsOfVideo(frames: readonly { seen: { things?: number[] } }[]): number[] {
    const times = new Map<number, number>();
    for (const { seen } of frames) for (const thing of seen.things ?? []) times.set(thing, (times.get(thing) ?? 0) + 1);
    return [...times].filter(([, n]) => n > 1).map(([thing]) => thing).sort((a, b) => a - b);
}

/** Whether this is something `thingsIn` could have said: it crosses to main and back, and is kept in a file. */
export const isThings = (value: unknown): value is number[] =>
    Array.isArray(value) && value.length <= NAMES.length && value.every(v => Number.isInteger(v) && v >= 0 && v < NAMES.length);

export type FoundThings = ReadonlyMap<string, readonly number[]>;

const wordsIn = (text: string) => text.toLowerCase().split(/[^\p{L}]+/u);

/**
 * The grid's search box. Words that name a thing look for photos of it (or
 * with that very word in the file name, so that "cat" is not every
 * "vacation"); everything else is part of the file name, as it always was.
 * Null when the search does not go by what is in photos.
 */
export function searchFor(query: string, found: FoundThings | null): (file: { name: string; path: string }) => boolean {
    const said = query.trim().toLowerCase();
    if (!said) return () => true;
    const inName = (text: string) => ({ name }: { name: string }) => name.toLowerCase().includes(text);
    if (!found) return inName(said);

    const test = (phrase: string) => {
        const named = thingsNamed(phrase);
        if (!named) return inName(phrase);
        const words = phrase.split(/\s+/);
        return ({ name, path }: { name: string; path: string }) => {
            const things = found.get(path);
            return named.some(t => things?.includes(t)) || words.every(w => name.toLowerCase().includes(w) && wordsIn(name).includes(w));
        };
    };
    if (thingsNamed(said)) return test(said);
    const words = said.split(/\s+/);
    if (!words.some(thingsNamed)) return inName(said);
    const tests = words.map(test);
    return file => tests.every(is => is(file));
}

/** What there is to look for among these files, most often seen first. */
export function thingsAmong(files: readonly { path: string }[], found: FoundThings): { name: string; count: number }[] {
    const counts = new Array<number>(NAMES.length).fill(0);
    for (const file of files) for (const thing of found.get(file.path) ?? []) counts[thing]++;
    return counts.map((count, i) => ({ name: NAMES[i], count })).filter(t => t.count > 0).sort((a, b) => b.count - a.count);
}
