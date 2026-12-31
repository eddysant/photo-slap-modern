import { describe, expect, it } from 'vitest';
import { isThings, searchFor, thingsAmong, thingsIn, thingsNamed, thingsInFrame, thingsOfVideo } from '../src/things';

const DOG = 16, CAT = 15, CAR = 2, PERSON = 0, HOT_DOG = 52;
const names = (query: string, on = true) => {
    const files = ['IMG_1.jpg', 'IMG_2.jpg', 'vacation.jpg', 'My cat 2019.jpg', 'birthday-card.jpg', 'IMG_2019.jpg', 'hot.jpg']
        .map(name => ({ name, path: `/${name}` }));
    const found = new Map([['/IMG_1.jpg', [PERSON, DOG]], ['/IMG_2.jpg', [CAT, CAR]], ['/IMG_2019.jpg', [DOG]], ['/hot.jpg', [HOT_DOG]]]);
    return files.filter(searchFor(query, on ? found : null)).map(f => f.name);
};

describe('what a word means', () => {
    it('knows a thing by its names, one or several of it', () => {
        for (const word of ['dog', 'Dogs', ' DOG ', 'puppy', 'puppies']) expect(thingsNamed(word)).toEqual([DOG]);
        for (const word of ['person', 'people', 'persons']) expect(thingsNamed(word)).toEqual([PERSON]);
        for (const [word, one] of [['buses', 'bus'], ['couches', 'sofa'], ['horses', 'horse'], ['cell phones', 'phone'], ['skis', 'ski']]) {
            expect(thingsNamed(word)).toEqual(thingsNamed(one));
            expect(thingsNamed(word)).not.toBeNull();
        }
        expect(thingsNamed('animals')).toHaveLength(10);
    });

    it('does not make a thing of a part of a word, or of nothing', () => {
        for (const word of ['do', 'card', 'beach', '', 's', 'constructor']) expect(thingsNamed(word)).toBeNull();
    });
});

describe('searching the grid', () => {
    it('finds photos of the thing, not every name with its letters in', () => {
        expect(names('dog')).toEqual(['IMG_1.jpg', 'IMG_2019.jpg']);
        expect(names('cat')).toEqual(['IMG_2.jpg', 'My cat 2019.jpg']);
        expect(names('cars')).toEqual(['IMG_2.jpg']);
        expect(names('hot dog')).toEqual(['hot.jpg']);
    });

    it('takes several words together, things and names', () => {
        expect(names('person dog')).toEqual(['IMG_1.jpg']);
        expect(names('dog 2019')).toEqual(['IMG_2019.jpg']);
        expect(names('animal')).toEqual(['IMG_1.jpg', 'IMG_2.jpg', 'IMG_2019.jpg']);
    });

    it('is the file name for everything else, and for all of it while it is off', () => {
        expect(names('vac')).toEqual(['vacation.jpg']);
        expect(names('my cat 20')).toEqual(['My cat 2019.jpg']);
        expect(names('IMG_')).toHaveLength(3);
        expect(names('  ')).toHaveLength(7);
        expect(names('cat', false)).toEqual(['vacation.jpg', 'My cat 2019.jpg']);
        expect(names('dog', false)).toEqual([]);
    });
});

describe('what was found', () => {
    const at = { x: 0, y: 0, w: 1, h: 1 };
    it('is each thing once, when it is sure enough', () => {
        expect(thingsIn([{ ...at, label: 16, score: 0.9 }, { ...at, label: 0, score: 0.5 }, { ...at, label: 16, score: 0.4 }, { ...at, label: 3, score: 0.2 }])).toEqual([0, 16]);
    });

    it('is checked before it is kept', () => {
        expect(isThings([])).toBe(true);
        expect(isThings([0, 79])).toBe(true);
        for (const bad of [null, 'dog', [80], [-1], [1.5], ['0'], new Array(81).fill(0)]) expect(isThings(bad)).toBe(false);
    });

    it('is counted among the files there are', () => {
        const found = new Map([['/a', [0, 16]], ['/b', [16]], ['/gone', [2]]]);
        expect(thingsAmong([{ path: '/a' }, { path: '/b' }, { path: '/c' }], found)).toEqual([{ name: 'dog', count: 2 }, { name: 'person', count: 1 }]);
    });
});

describe('what is in a video', () => {
    it('was in two frames, or in one for certain', () => {
        const box = { x: 0, y: 0, w: 1, h: 1 };
        const frame = (...found: [number, number][]) => ({ seen: { things: thingsInFrame(found.map(([label, score]) => ({ ...box, label, score }))) } });
        expect(thingsOfVideo([frame([16, 0.4], [16, 0.5]), frame([0, 0.9], [2, 0.5]), frame([2, 0.36]), { seen: {} }])).toEqual([0, 2]);
        expect(thingsOfVideo([])).toEqual([]);
    });
});
