import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addPlaces, NOWHERE, openPlaces } from '../src/places';
import { readSearch } from '../src/readSearch';

const { at, place } = openPlaces(JSON.parse(fs.readFileSync(new URL('../src/assets/places.json', import.meta.url), 'utf8')));
const NOW = new Date(2026, 11, 31, 15);
const taken = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12).getTime();

/** Which of these days a search finds, as it was typed. */
const DAYS = ['1998-06-10', '2015-07-04', '2018-12-25', '2019-01-15', '2019-07-04', '2019-07-20', '2019-10-31', '2024-02-29',
    '2025-12-30', '2026-07-14', '2026-11-15', '2026-12-20', '2026-12-30', '2026-12-31'];
const dates = new Map(DAYS.map(d => [d, taken(+d.slice(0, 4), +d.slice(5, 7), +d.slice(8))]));
const search = (query: string, people: Parameters<typeof readSearch>[1] = []) => {
    const { is, rest } = readSearch(query, people, { dates, places: NOWHERE }, NOW);
    return { days: is && DAYS.filter(d => is({ path: d, name: 'x.jpg' })), rest };
};

describe('dates in a search', () => {
    it.each([
        ['2019', ['2019-01-15', '2019-07-04', '2019-07-20', '2019-10-31']],
        ['in 2019', ['2019-01-15', '2019-07-04', '2019-07-20', '2019-10-31']],
        ['2018 2019', ['2018-12-25', '2019-01-15', '2019-07-04', '2019-07-20', '2019-10-31']],
        ['2015-2018', ['2015-07-04', '2018-12-25']],
        ['between 2015 and 2018', ['2015-07-04', '2018-12-25']],
        ['before 2015', ['1998-06-10']],
        ['until 2015', ['1998-06-10', '2015-07-04']],
        ['since October 2019', DAYS.slice(6)],
        ['after October 2019', DAYS.slice(7)],
        ['July', ['2015-07-04', '2019-07-04', '2019-07-20', '2026-07-14']],
        ['july 2019', ['2019-07-04', '2019-07-20']],
        ['2019 july', ['2019-07-04', '2019-07-20']],
        ['Jul 2019', ['2019-07-04', '2019-07-20']],
        ['July 4', ['2015-07-04', '2019-07-04']],
        ['4th of July', ['2015-07-04', '2019-07-04']],
        ['July 4, 2019', ['2019-07-04']],
        ['4 July 2019', ['2019-07-04']],
        ['2019-07', ['2019-07-04', '2019-07-20']],
        ['2019-07-04', ['2019-07-04']],
        ['july and october 2019', ['2019-07-04', '2019-07-20', '2019-10-31']],
        ['june to august', ['1998-06-10', '2015-07-04', '2019-07-04', '2019-07-20', '2026-07-14']],
        ['november to january', ['2018-12-25', '2019-01-15', '2025-12-30', '2026-11-15', '2026-12-20', '2026-12-30', '2026-12-31']],
        ['summer 2019', ['2019-07-04', '2019-07-20']],
        ['the fall of 2019', ['2019-10-31']],
        ['last summer', ['2026-07-14']],
        ['last winter', ['2025-12-30']],
        ['last July', ['2026-07-14']],
        ['last year', ['2025-12-30']],
        ['this year', DAYS.slice(9)],
        ['last month', ['2026-11-15']],
        ['this month', DAYS.slice(11)],
        ['last week', ['2026-12-30', '2026-12-31']],
        ['last 2 weeks', DAYS.slice(11)],
        ['yesterday', ['2026-12-30']],
        ['today', ['2026-12-31']],
        ['the 90s', ['1998-06-10']],
        ['1990s', ['1998-06-10']],
        ['2010s', DAYS.slice(1, 7)],
    ])('%s', (query, days) => {
        expect(search(query)).toEqual({ days, rest: '' });
    });

    it.each(['jan', 'mar', 'marching band', 'waterfall', '20190704', 'IMG_2019', 'IMG_2019-07-04.jpg', '12345', 'a dog', 'mayo'])('%s is not one', query => {
        expect(search(query)).toEqual({ days: null, rest: query });
    });

    it('leaves what else was asked', () => {
        expect(search('beach 2019').rest).toBe('beach');
        expect(search('swimming in the summer of 2019').rest).toBe('swimming');
        expect(search('2019 birthday cake').rest).toBe('birthday cake');
        expect(search('photos from july 2019').rest).toBe('');
    });

    it('knows January from the last month of the year before', () => {
        const { is } = readSearch('last month', [], { dates, places: NOWHERE }, new Date(2026, 0, 5));
        expect(DAYS.filter(d => is!({ path: d, name: '' }))).toEqual(['2025-12-30']);
    });

    it('goes by a date in the name too, for photos that have lost their own', () => {
        const { is } = readSearch('july 2017', [], { dates, places: NOWHERE }, NOW);
        for (const name of ['IMG-20170704-WA0001.jpg', '2017-07-04 12.30.jpg', 'PXL_20170731_1.jpg']) expect(is!({ path: '?', name })).toBe(true);
        for (const name of ['20170804.jpg', '120170704.jpg', '2017.jpg']) expect(is!({ path: '?', name })).toBe(false);
        expect(readSearch('2017', [], { dates, places: NOWHERE }, NOW).is!({ path: '?', name: 'Japan 2017.jpg' })).toBe(true);
    });
});

describe('everything at once', () => {
    const places = addPlaces(NOWHERE, [
        ['mx', at(21.1619, -86.8515).map(place)],
        ['ca', at(48.4284, -123.3656).map(place)],
    ]);
    const known = { dates: new Map([['mx', taken(2019, 4, 2)], ['ca', taken(2019, 6, 2)]]), places };
    const found = (query: string, people: Parameters<typeof readSearch>[1]) => {
        const { is, rest } = readSearch(query, people, known, NOW);
        return { of: is && ['mx', 'ca'].filter(path => is({ path, name: '' })), rest };
    };
    const dad = { name: 'Dad', paths: new Set(['mx', 'ca']) };

    it('takes each to whom it belongs', () => {
        expect(found('Dad beach Mexico 2019', [dad])).toEqual({ of: ['mx'], rest: 'beach' });
        expect(found('dad and mexico', [dad])).toEqual({ of: ['mx'], rest: '' });
        expect(found('dad swimming in cancun in april', [dad])).toEqual({ of: ['mx'], rest: 'swimming' });
    });

    it('gives a name to somebody before a town or a month', () => {
        const [victoria, june] = [{ name: 'Victoria', paths: new Set(['mx']) }, { name: 'June', paths: new Set(['mx']) }];
        expect(found('victoria', [])).toEqual({ of: ['ca'], rest: '' });
        expect(found('victoria', [victoria])).toEqual({ of: ['mx'], rest: '' });
        expect(found('in victoria', [victoria])).toEqual({ of: ['ca'], rest: '' });
        expect(found('june', [])).toEqual({ of: ['ca'], rest: '' });
        expect(found('june', [june])).toEqual({ of: ['mx'], rest: '' });
        expect(found('june 2019', [june])).toEqual({ of: ['ca'], rest: '' });
    });

    it('is as it was with this off', () => {
        expect(readSearch('dad mexico 2019', [dad], null, NOW).rest).toBe('mexico 2019');
        expect(readSearch('mexico 2019', [], null, NOW)).toEqual({ is: null, rest: 'mexico 2019' });
    });
});
