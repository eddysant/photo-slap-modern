import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addPlaces, isSpot, keyOf, NOWHERE, openPlaces, placesAmong, placesIn } from '../src/places';

const { at, place } = openPlaces(JSON.parse(fs.readFileSync(new URL('../src/assets/places.json', import.meta.url), 'utf8')));
const placesAt = (lat: number, lon: number) => at(lat, lon).map(place);
const namesAt = (lat: number, lon: number) => placesAt(lat, lon).map(p => p.name);
const file = (name: string) => ({ name: `${name}.jpg`, path: `/${name}.jpg` });

describe('naming a spot', () => {
    it.each([
        ['the CN Tower', 43.6426, -79.3871, ['Toronto', 'Ontario', 'Canada', 'North America']],
        ['Shibuya crossing', 35.6595, 139.7005, ['Tokyo', 'Japan', 'Asia']],
        ['the Eiffel Tower', 48.8584, 2.2945, ['Paris', 'France', 'Europe']],
        ['Central Park', 40.7829, -73.9654, ['New York City', 'New York', 'United States']],
        ['a temple in Kyoto', 34.9671, 135.7727, ['Kyoto', 'Japan']],
        ['Cancún', 21.1619, -86.8515, ['Cancún', 'Quintana Roo', 'Mexico']],
        ['Uluru', -25.3444, 131.0369, ['Yulara', 'Northern Territory', 'Australia']],
        ['Fiji, beside the 180th meridian', -16.78, 179.99, ['Fiji', 'Oceania']],
    ])('knows %s', (_, lat, lon, wanted) => {
        expect(namesAt(lat, lon)).toEqual(expect.arrayContaining(wanted));
    });

    it('does not make one large town part of another', () => {
        expect(namesAt(35.4437, 139.638)).toContain('Yokohama');
        expect(placesAt(35.4437, 139.638).filter(p => p.kind === 'town').map(p => p.name)).not.toContain('Tokyo');
        expect(namesAt(43.589, -79.644)).toContain('Mississauga');
        expect(namesAt(43.589, -79.644)).not.toContain('Toronto');
    });

    it('says both countries on the river between two', () => {
        expect(namesAt(43.0799, -79.0747)).toEqual(expect.arrayContaining(['Canada', 'Ontario']));
        expect(namesAt(42.3149, -83.0364)).toEqual(expect.arrayContaining(['Canada', 'Ontario']));
    });

    it('names no town far from all of them, and nothing out at sea', () => {
        const algonquin = placesAt(45.5542, -78.5956);
        expect(algonquin.map(p => p.name)).toEqual(['Ontario', 'Canada', 'North America']);
        expect(namesAt(45, -35)).toEqual([]);
        expect(namesAt(90, 0)).toEqual([]);
    });
});

it('tells a spot from anything else', () => {
    for (const spot of [[], [43.6, -79.4], [-90, 180]]) expect(isSpot(spot)).toBe(true);
    for (const other of [null, [1], [91, 0], [0, 181], ['1', 2], [NaN, 1], {}]) expect(isSpot(other)).toBe(false);
});

it('writes a name one way, however it is spelled', () => {
    expect(keyOf('St. John’s')).toBe(keyOf("saint johns"));
    expect(keyOf('Montréal')).toBe('montreal');
    expect(keyOf('Trois-Rivières')).toBe('trois rivieres');
    expect(keyOf('Tromsø')).toBe('tromso');
    expect(keyOf('東京')).toBe('東京');
});

describe('places in a search', () => {
    const library = addPlaces(NOWHERE, [
        ['/toronto.jpg', placesAt(43.6426, -79.3871)],
        ['/london-on.jpg', placesAt(42.9849, -81.2453)],
        ['/london-uk.jpg', placesAt(51.5007, -0.1246)],
        ['/manhattan.jpg', placesAt(40.7829, -73.9654)],
        ['/buffalo.jpg', placesAt(42.8864, -78.8784)],
        ['/orange.jpg', placesAt(33.7879, -117.8531)],
        ['/somewhere.jpg', []],
    ]);
    const all = [...library.of.keys()];
    const find = (query: string, isPlain = true) => {
        const { tests, rest } = placesIn(query, library, isPlain);
        const left = rest.replace(/[\s,]+/g, ' ').trim();
        return { found: tests.length ? all.filter(p => tests.every(is => is({ path: p, name: p.slice(1) }))) : null, left };
    };

    it('finds towns, regions, countries and continents, whatever the case', () => {
        expect(find('toronto')).toEqual({ found: ['/toronto.jpg'], left: '' });
        expect(find('ONTARIO').found).toEqual(['/toronto.jpg', '/london-on.jpg']);
        expect(find('Canada').found).toEqual(['/toronto.jpg', '/london-on.jpg']);
        expect(find('Europe').found).toEqual(['/london-uk.jpg']);
        expect(find('usa').found).toEqual(['/manhattan.jpg', '/buffalo.jpg', '/orange.jpg']);
    });

    it('takes a name for every place called that, until another says which', () => {
        expect(find('london').found).toEqual(['/london-on.jpg', '/london-uk.jpg']);
        expect(find('london, ontario').found).toEqual(['/london-on.jpg']);
        expect(find('London England').found).toEqual(['/london-uk.jpg']);
        // The state, and the city by what it is called.
        expect(find('new york').found).toEqual(['/manhattan.jpg', '/buffalo.jpg']);
        expect(find('nyc').found).toEqual(['/manhattan.jpg']);
        expect(find('new york city').found).toEqual(['/manhattan.jpg']);
    });

    it('leaves the rest of the search alone', () => {
        expect(find('swimming in Canada')).toEqual({ found: ['/toronto.jpg', '/london-on.jpg'], left: 'swimming' });
        expect(find('beach')).toEqual({ found: null, left: 'beach' });
    });

    it('does not know places nothing was taken in', () => {
        expect(find('paris')).toEqual({ found: null, left: 'paris' });
    });

    it('wants "in" before a name that is a word', () => {
        expect(find('orange').found).toBeNull();
        expect(find('in orange')).toEqual({ found: ['/orange.jpg'], left: '' });
    });

    it('takes only what is said to be a place on the first pass', () => {
        expect(find('toronto', false).found).toBeNull();
        expect(find('from toronto', false).found).toEqual(['/toronto.jpg']);
    });

    it('still finds a file that is called after it', () => {
        const { tests } = placesIn('toronto', library, true);
        expect(tests[0](file('Toronto_2019'))).toBe(true);
        expect(tests[0](file('torontonian'))).toBe(false);
    });

    it('counts what there is, and knows a place it is told of again', () => {
        const more = addPlaces(library, [['/toronto-2.jpg', placesAt(43.6426, -79.3871)]]);
        expect(placesAmong([...all, '/toronto-2.jpg'].map(path => ({ path })), more)[0].count).toBe(6); // North America
        expect(placesAmong([...all, '/toronto-2.jpg'].map(path => ({ path })), more).find(p => p.place.name === 'Toronto')?.count).toBe(2);
        expect(more.named.get('toronto')).toHaveLength(1);
        const edited = addPlaces(more, [['/toronto.jpg', []]]);
        expect(edited.of.get('/toronto.jpg')).toEqual([]);
    });
});
