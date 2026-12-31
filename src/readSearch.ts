import { namesIn, type NamedPhotos } from './people';
import { placesIn, type FoundPlaces } from './places';
import { datesIn } from './whenTaken';

/** What is known of when and where photos were taken; null when the search does not go by it. */
export interface WhenAndWhere {
    dates: ReadonlyMap<string, number>;
    places: FoundPlaces;
}

type Is = (file: { path: string; name: string }) => boolean;
export interface ReadSearch {
    /** Whether a file is of whom, and from when and where, the search says; null when it says none of those. */
    is: Is | null;
    /** What is left, for the other searches. */
    rest: string;
}

/** Left standing at either end once what they went with is gone. */
const LEFT_OVER = /^(?:(?:and|with|in|at|on|from|near|around|of|the|during|taken|photos?|pictures?|pics?|videos?|clips?|&|\+)(?=\s|$)\s*)+|(?:\s*(?<=\s|^)(?:and|with|in|at|on|from|near|around|of|the|during|taken|photos?|pictures?|pics?|videos?|clips?|&|\+))+$/giu;

/**
 * Takes the people, places and dates out of a search: "dad beach mexico 2019"
 * is photos of Dad, in Mexico, from 2019, searched for "beach".
 *
 * Surest first, since April, Victoria and Paris can be a month, a town or
 * somebody: what is plainly a date or said to be a place, then the names the
 * user gave, then the other places, and a month by itself last.
 */
export function readSearch(query: string, people: readonly NamedPhotos[], known: WhenAndWhere | null, now = new Date()): ReadSearch {
    // A file's own name is looked for as it is.
    if (!known || /_|\.\w{2,4}\s*$/.test(query)) return namesIn(query, people);
    const tests: Is[] = [];
    let rest = query.normalize('NFC');
    const take = ({ tests: more, rest: left }: { tests: Is[]; rest: string }) => {
        tests.push(...more);
        rest = left;
    };
    take(datesIn(rest, known.dates, now, false));
    take(placesIn(rest, known.places, false));
    const { is, rest: unnamed } = namesIn(rest, people);
    if (is) take({ tests: [is], rest: unnamed });
    take(placesIn(rest, known.places, true));
    take(datesIn(rest, known.dates, now, true));
    if (tests.length === 0) return { is: null, rest: query };
    return {
        is: file => tests.every(test => test(file)),
        rest: rest.replace(/[\s,]+/g, ' ').trim().replace(LEFT_OVER, '').trim(),
    };
}
