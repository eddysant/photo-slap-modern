/**
 * Where a photo was taken, in names: the towns, regions and countries of
 * GeoNames (`src/assets/places.json`, made by `scripts/build-places.py`), and
 * finding those names in a search.
 */

/** As the file has it. */
export interface PlaceFile {
    continents: string[];
    /** Name, continent, and what else it is called. */
    countries: [string, number, ...string[]][];
    /** Name, country, and 1 when the name is an ordinary word. */
    regions: [string, number, number][];
    towns: { names: string; also: Record<string, string[]>; words: number[]; lat: string; lon: string; region: string; size: string };
}

export interface Place {
    id: number;
    kind: 'town' | 'region' | 'country' | 'continent';
    name: string;
    also: string[];
    /** The name is also a word, like Sunset, Florida: only "in Sunset" means the place. */
    isWord: boolean;
}

/** Latitude and longitude; empty when the file does not say. */
export type Spot = readonly [number, number] | readonly [];
export const isSpot = (value: unknown): value is Spot =>
    Array.isArray(value) && (value.length === 0 || (value.length === 2 && value.every(Number.isFinite) && Math.abs(value[0]) <= 90 && Math.abs(value[1]) <= 180));

/** How far from the nearest town a photo is still said to be in it, and in its country. */
const NEAR_KM = 30;
const REMOTE_KM = 250;
/**
 * A town this much further away than the nearest has its region and country
 * count too. Over 5,700 places near towns the nearest one's country was right
 * 99.3 times in 100, and most of the rest were on a river between two: Windsor
 * came out as Michigan. With this it is among them 99.5 times, and a photo in
 * 140 is said to be in one more than it is in.
 */
const BORDER_KM = 2;
/** How far a large city goes: 20km for Toronto, 17 for Paris. */
const reach = (population: number) => Math.min(0.012 * Math.sqrt(population), 33);
/** A town with this share of a city's people is not part of it, like Yokohama beside Tokyo. */
const OWN_TOWN = 0.2;

const KM_PER_DEGREE = 111.2;

function unpack<T extends Uint8Array | Uint16Array>(text: string, as: { new(buffer: ArrayBuffer): T }): T {
    const bytes = Uint8Array.from(atob(text), c => c.charCodeAt(0));
    return new as(bytes.buffer);
}

/** Every number in the file is little-endian, as every machine this runs on is. */
export function openPlaces(file: PlaceFile) {
    const { continents, countries, regions, towns } = file;
    const names = towns.names.split('\n');
    const words = new Set(towns.words);
    const lat = Float32Array.from(unpack(towns.lat, Uint16Array), v => v / 65535 * 180 - 90);
    const lon = Float32Array.from(unpack(towns.lon, Uint16Array), v => v / 65535 * 360 - 180);
    const regionOf = unpack(towns.region, Uint16Array);
    const population = Float32Array.from(unpack(towns.size, Uint8Array), v => 10 ** (v / 30));

    const REGION = names.length;
    const COUNTRY = REGION + regions.length;
    const CONTINENT = COUNTRY + countries.length;

    const place = (id: number): Place => {
        if (id < REGION) return { id, kind: 'town', name: names[id], also: towns.also[id] ?? [], isWord: words.has(id) };
        if (id < COUNTRY) return { id, kind: 'region', name: regions[id - REGION][0], also: [], isWord: regions[id - REGION][2] === 1 };
        if (id < CONTINENT) {
            const [name, , ...also] = countries[id - COUNTRY];
            return { id, kind: 'country', name, also, isWord: false };
        }
        return { id, kind: 'continent', name: continents[id - CONTINENT], also: [], isWord: false };
    };

    /** The first town at least this far north. */
    const from = (north: number) => {
        let low = 0;
        let high = lat.length;
        while (low < high) {
            const mid = (low + high) >> 1;
            if (lat[mid] < north) low = mid + 1; else high = mid;
        }
        return low;
    };
    const within = (atLat: number, atLon: number, km: number) => {
        const east = KM_PER_DEGREE * Math.cos(atLat * Math.PI / 180);
        const found: { town: number; km: number }[] = [];
        const end = from(atLat + km / KM_PER_DEGREE);
        for (let i = from(atLat - km / KM_PER_DEGREE); i < end; i++) {
            let across = Math.abs(lon[i] - atLon);
            if (across > 180) across = 360 - across;
            const away = Math.hypot(across * east, (lat[i] - atLat) * KM_PER_DEGREE);
            if (away <= km) found.push({ town: i, km: away });
        }
        return found.sort((a, b) => a.km - b.km);
    };

    /** The places a spot is in, by id: town first, then the larger ones. */
    const at = (atLat: number, atLon: number): number[] => {
        let near = within(atLat, atLon, 33 + BORDER_KM);
        for (const km of [100, REMOTE_KM]) if (near.length === 0) near = within(atLat, atLon, km);
        if (near.length === 0) return [];
        const nearest = near[0];

        const inTowns = nearest.km <= NEAR_KM ? [nearest.town] : [];
        // How far out of each city it is, as a share of how far that goes.
        const out = near.map(({ town, km }) => ({ town, share: km / reach(population[town]) }));
        for (const { town, share } of out) {
            if (share >= 1 || inTowns.includes(town)) continue;
            if (!out.some(o => o.share < share && population[o.town] >= OWN_TOWN * population[town])) inTowns.push(town);
        }

        const inRegions = [...new Set(near.filter(n => n.km <= nearest.km + BORDER_KM).map(n => regionOf[n.town]))];
        const inCountries = [...new Set(inRegions.map(r => regions[r][1]))];
        const inContinents = [...new Set(inCountries.map(c => countries[c][1]))];
        return [
            ...inTowns,
            ...inRegions.filter(r => regions[r][0]).map(r => REGION + r),
            ...inCountries.map(c => COUNTRY + c),
            ...inContinents.map(c => CONTINENT + c),
        ];
    };
    return { at, place };
}

/** Where the photos of the open library were taken. */
export interface FoundPlaces {
    of: ReadonlyMap<string, readonly Place[]>;
    /** By every name, as `keyOf` has it. */
    named: ReadonlyMap<string, readonly Place[]>;
}
export const NOWHERE: FoundPlaces = { of: new Map(), named: new Map() };

/** Letters that do not come apart into a letter and an accent. */
const PLAIN: Record<string, string> = { ø: 'o', ł: 'l', đ: 'd', ð: 'd', ı: 'i', ß: 'ss', æ: 'ae', œ: 'oe', þ: 'th' };
const SHORT: Record<string, string> = { st: 'saint', ste: 'sainte', mt: 'mount', ft: 'fort' };
const plain = (word: string) => {
    const bare = word.toLowerCase().normalize('NFD').replace(/[\p{M}'’ʻ.]/gu, '').replace(/[øłđðıßæœþ]/g, c => PLAIN[c]);
    return SHORT[bare] ?? bare;
};

/** The words of a text, and where each stands in it: "St. John's" is "saint", "johns". */
function wordsOf(text: string): { word: string; from: number; to: number }[] {
    return [...text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’ʻ.]*/gu)].map(m => ({ word: plain(m[0]), from: m.index, to: m.index + m[0].length }));
}
/** What two ways of writing one name have in common. */
export const keyOf = (name: string) => wordsOf(name).map(w => w.word).join(' ');

/** Adds what was found out since. */
export function addPlaces(known: FoundPlaces, more: Iterable<readonly [string, readonly Place[]]>): FoundPlaces {
    const of = new Map(known.of);
    const named = new Map(known.named);
    const byId = new Map([...known.named.values()].flat().map(p => [p.id, p]));
    for (const [path, places] of more) {
        of.set(path, places.map(place => {
            const same = byId.get(place.id);
            if (same) return same;
            byId.set(place.id, place);
            for (const key of new Set([place.name, ...place.also].map(keyOf))) named.set(key, [...named.get(key) ?? [], place]);
            return place;
        }));
    }
    return { of, named };
}

const LONGEST = 6;
const BEFORE = new Set(['in', 'at', 'near', 'from', 'around']);

/**
 * Takes the places out of a search. Only those the library has photos of are
 * known here, so "paris" stays a description for somebody who was never there.
 *
 * `isPlain` is false for the first pass, which takes only what is said to be a
 * place: "in Victoria" is not somebody called Victoria.
 */
export function placesIn(query: string, known: FoundPlaces, isPlain: boolean): { tests: ((file: { path: string; name: string }) => boolean)[]; rest: string } {
    const tests: ((file: { path: string; name: string }) => boolean)[] = [];
    let rest = query;
    const words = wordsOf(query);
    const cuts: [number, number][] = [];
    for (let i = 0; i < words.length; i++) {
        for (let n = Math.min(LONGEST, words.length - i); n > 0; n--) {
            const key = words.slice(i, i + n).map(w => w.word).join(' ');
            const isSaid = i > 0 && BEFORE.has(words[i - 1].word);
            const places = known.named.get(key)?.filter(p => isSaid || (isPlain && !p.isWord));
            if (!places?.length) continue;
            const ids = new Set(places.map(p => p.id));
            tests.push(({ path, name }) => known.of.get(path)?.some(p => ids.has(p.id)) || ` ${keyOf(name.replace(/_/g, ' '))} `.includes(` ${key} `));
            cuts.push([words[isSaid ? i - 1 : i].from, words[i + n - 1].to]);
            i += n - 1;
            break;
        }
    }
    for (const [from, to] of cuts.reverse()) rest = `${rest.slice(0, from)} , ${rest.slice(to)}`;
    return { tests, rest };
}

/** The places among these files, those with the most of them first; the one they are nearly all in says nothing, but does no harm. */
export function placesAmong(files: readonly { path: string }[], known: FoundPlaces): { place: Place; count: number }[] {
    const counts = new Map<Place, number>();
    for (const { path } of files) for (const place of known.of.get(path) ?? []) counts.set(place, (counts.get(place) ?? 0) + 1);
    return [...counts].map(([place, count]) => ({ place, count })).sort((a, b) => b.count - a.count);
}
