import placesUrl from '../assets/places.json?url';
import { openPlaces, type Place } from '../places';

// Naming where photos were taken. A worker for the 170,000 towns it holds,
// which go again with it.

/** Latitude and longitude of each photo, one after the other. */
export type PlacesRequest = Float64Array;
export interface PlacesMessage {
    /** For each photo, which of the places it is in. */
    of: number[][];
    /** Those not told of before. */
    places: Place[];
}

const opened = fetch(placesUrl).then(res => res.json()).then(openPlaces);
// Thrown where the page hears of it (`onerror`).
opened.catch(e => { setTimeout(() => { throw e; }); });

/** A hundred metres or so: photos are taken many at a time. */
const known = new Map<string, number[]>();
const told = new Set<number>();

self.onmessage = async ({ data: spots }: MessageEvent<PlacesRequest>) => {
    const { at, place } = await opened;
    const places: Place[] = [];
    const of = Array.from({ length: spots.length / 2 }, (_, i) => {
        const [lat, lon] = [spots[i * 2], spots[i * 2 + 1]];
        const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
        let ids = known.get(key);
        if (!ids) known.set(key, ids = at(lat, lon));
        for (const id of ids) {
            if (told.has(id)) continue;
            told.add(id);
            places.push(place(id));
        }
        return ids;
    });
    (self as unknown as { postMessage(m: PlacesMessage): void }).postMessage({ of, places });
};
