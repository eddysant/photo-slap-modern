import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AVERAGE_LOOK, createTokenizer, described, DESCRIBED, isLook, measureLook, packLook, readLook, toDescribe, unpackLook, looksIn, lookOfVideo } from '../src/describe';

const tokenize = createTokenizer(fs.readFileSync(path.join(__dirname, '../src/assets/tinyclip_words.txt'), 'utf8'));
/** 512 numbers, some of them set. */
const numbers = (set: Record<number, number>) => Float32Array.from({ length: 512 }, (_, i) => set[i] ?? 0);

describe('cutting words up', () => {
    // What CLIP's own tokenizer makes of the same words.
    it.each([
        ['birthday cake', [1166, 2972]],
        ['  Kids in the   SNOW ', [1911, 530, 518, 2583]],
        ["a dog's café, 2 cups!", [320, 1929, 568, 15304, 267, 273, 11463, 256]],
        ['snowboarding', [32397]],
        ['日本', [39121, 19277, 361]],
    ])('%s', (text, ids) => {
        const out = [...tokenize(text)].map(Number);
        expect(out).toHaveLength(77);
        expect(out.slice(0, ids.length + 3)).toEqual([49406, ...ids, 49407, 0]);
    });

    it('cuts what is too long, and still ends it', () => {
        const out = tokenize('dog '.repeat(200));
        expect(out).toHaveLength(77);
        expect(out[76]).toBe(49407n);
    });
});

describe('a look', () => {
    it('comes back from text as it was, to the byte', () => {
        const look = packLook(numbers({ 0: 0.5, 1: -0.5, 511: 0.25 }));
        expect(isLook(look)).toBe(true);
        const back = unpackLook(look);
        expect([back[0], back[1], back[2], back[511]]).toEqual([127, -127, 0, 64]);
        expect(isLook(packLook(numbers({})))).toBe(true);
    });

    it('of a video is one for each scene, whatever a frame of it was like', () => {
        const like = (...on: number[]) => ({ seen: { look: packLook(numbers(Object.fromEntries(on.map(i => [i, 0.5])))) } });
        const one = lookOfVideo([like(1, 2, 3, 4), like(1, 2, 3, 5), like(1, 2, 3, 6)]);
        expect(looksIn(one)).toHaveLength(1);
        const all = unpackLook(one);
        expect([all[1], all[2], all[4], all[5], all[6]]).toEqual([127, 127, 42, 42, 42]);
        const cut = lookOfVideo([like(1, 2, 3, 4), like(1, 2, 3, 5), like(20, 21), { seen: {} }, like(20, 21), like(1, 2, 3, 4)]);
        expect(looksIn(cut).map(l => unpackLook(l)[20])).toEqual([0, 127, 0]);
        expect(isLook(cut)).toBe(true);
        expect(lookOfVideo([])).toBe('');
        expect(isLook('')).toBe(true);
        expect(looksIn(like(1).seen.look)).toEqual([like(1).seen.look]);
    });

    it('is checked before it is kept', () => {
        for (const value of ['abc', null, 5, `${'A'.repeat(683)}!`, 'A'.repeat(685)]) expect(isLook(value)).toBe(false);
    });
});

describe('what a description finds', () => {
    const ordinary = [numbers({ 0: 1 }), numbers({ 1: 1 }), numbers({ 2: 1 })];
    const look = (set: Record<number, number>) => measureLook(readLook(packLook(numbers(set))), ordinary);

    it('is what it fits much better than ordinary words do, best first', () => {
        const looks = new Map([
            ['fits', look({ 0: 0.1, 1: 0.2, 2: 0.3, 5: 0.6 })],
            ['fits everything', look({ 0: 0.8, 1: 0.9, 2: 1, 5: 1 })],
            ['fits best', look({ 0: 0.1, 1: 0.2, 2: 0.3, 5: 1 })],
            ['does not', look({ 0: 0.1, 1: 0.2, 2: 0.3 })],
        ]);
        const average = look({ 0: 0.1, 1: 0.2, 2: 0.3 });
        expect(described(numbers({ 5: 1 }), looks, average)).toEqual(['fits best', 'fits']);
        expect(DESCRIBED).toBeGreaterThan(1);
    });

    it('is nothing for words that fit even the average photo', () => {
        const all = new Map([['a', look({ 0: 0.1, 1: 0.2, 2: 0.3, 5: 1 })]]);
        expect(described(numbers({ 5: 1 }), all, look({ 0: 0.1, 1: 0.2, 2: 0.3, 5: 0.6 }))).toEqual([]);
        expect(isLook(AVERAGE_LOOK)).toBe(true);
    });
});

describe('which searches are descriptions', () => {
    it.each(['beach', 'Birthday  Cake', 'dog on a couch', 'kids in the snow', 'photo of a wedding'])('%s is', query =>
        expect(toDescribe(query)).toBe(query.toLowerCase().replace(/\s+/g, ' ')));

    // Things have a better answer; the rest are said of files.
    it.each(['', '  ', 'dog', 'person dog', 'hot dog', 'animals', 'be', 'IMG_20', 'img', 'untitled', 'photo copy', 'trip 2019', 'a.jpg'])('"%s" is not', query =>
        expect(toDescribe(query)).toBeNull());
});
