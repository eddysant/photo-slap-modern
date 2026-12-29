import { describe, expect, it } from 'vitest';
import { ACTIVITY_NAMES, activityFit, activityIn } from '../src/activities';
import learned from '../src/assets/activities.json';
import { doing, isLook, packLook, readLook, toDescribe } from '../src/describe';
import { thingsNamed } from '../src/things';

const LEARNED = learned as unknown as Record<string, [number, string]>;

describe('asking for people doing something', () => {
    it.each([
        ['sports', 'sports'],
        ['Playing sports', 'sports'],
        ['people playing sports', 'sports'],
        ['pool', 'pool'],
        ['people in a swimming pool', 'pool'],
        ['someone at the pool', 'pool'],
        ['playing pool', 'pool table'],
        ['a soccer game', 'soccer'],
        ['going for a swim', 'swimming'],
        ['riding a bike', 'cycling'],
        ['person riding a horse', 'horse riding'],
        ['family photo', 'group photo'],
        ['chess', 'board games'],
    ])('%s', (query, name) => expect(activityIn(query)).toEqual({ name, saysWho: false }));

    it.each([
        ['kids playing soccer', 'soccer'],
        ['kids playing in the pool', 'pool'],
        ['Dad cooking', 'cooking'],
        ['two girls on a trampoline', 'trampoline'],
    ])('%s says who as well', (query, name) => expect(activityIn(query)).toEqual({ name, saysWho: true }));

    it.each(['', 'the', 'kids', 'people', 'playing', 'kids playing', 'wedding cake', 'tennis ball', 'fishing boat', 'swimming at night', 'beach', 'dog'])('"%s" is not only that', query =>
        expect(activityIn(query)).toBeNull());

    it('takes no search away from the things in photos', () => {
        const things = ['person', 'boat', 'kite', 'skis', 'surfboard', 'bicycle', 'horse', 'cake', 'computer', 'phone', 'book', 'ball', 'people'];
        for (const thing of things) expect([thing, thingsNamed(thing) !== null, activityIn(thing)]).toEqual([thing, true, null]);
    });

    it('gives each way of asking one answer, and searches for all of them', () => {
        for (const name of ACTIVITY_NAMES) {
            expect(activityIn(name)).toEqual({ name, saysWho: false });
            expect(toDescribe(name)).toBe(name);
        }
    });
});

describe('what was learned', () => {
    it('is there for each of them, and for nothing else', () => {
        expect(Object.keys(LEARNED).sort()).toEqual([...ACTIVITY_NAMES].sort());
        for (const [name, [enough, counts]] of Object.entries(LEARNED)) expect([name, enough > 0, isLook(counts)]).toEqual([name, true, true]);
    });
});

describe('the photos of an activity', () => {
    const numbers = (set: Record<number, number>) => Float32Array.from({ length: 512 }, (_, i) => set[i] ?? 0);
    const look = (set: Record<number, number>) => readLook(packLook(numbers(set)));
    const activity = { counts: Int8Array.from({ length: 512 }, (_, i) => (i === 3 ? 100 : 0)), enough: 50 };
    const looks = new Map([['some', look({ 3: 0.6, 4: 0.8 })], ['none', look({ 4: 1 })], ['most', look({ 3: 1 })], ['too little', look({ 3: 0.4, 4: 0.9 })]]);

    it('are those with enough of it, likeliest first', () => {
        expect(doing(activity, looks)).toEqual(['most', 'some']);
        // However the photo's numbers were scaled to fit their bytes.
        expect(activityFit(activity, look({ 3: 0.5 }))).toBeCloseTo(50, 5);
    });

    it('are the same ones in another order when the search says who', () => {
        expect(doing(activity, looks, l => l.numbers[4])).toEqual(['some', 'most']);
    });
});
