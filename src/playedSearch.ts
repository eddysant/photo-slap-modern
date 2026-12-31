import { NO_GRID_FILTERS, type GridFilterState } from './gridFilters';

/**
 * The search the show was held to, as it is kept for the next launch
 * (`useKeptSearch`, `played-search.json`).
 */
export interface PlayedSearch {
    /** The folders it was made in, as they were opened. */
    dirs: string[];
    label: string;
    filters: GridFilterState;
    /** What it had found, so that the show can start before anything has been looked up again. */
    paths: string[];
    /** The query without the names, dates and places in it, and whether things counted: what the words meant (`useShowSearch`). */
    rest: string;
    goesByThings: boolean;
}

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every(s => typeof s === 'string');

/** What was read or sent, if it is a played search; null when it is not. */
export function loadPlayedSearch(raw: unknown): PlayedSearch | null {
    if (!raw || typeof raw !== 'object') return null;
    const { dirs, label, filters, paths, rest, goesByThings } = raw as Partial<PlayedSearch>;
    if (!isStrings(dirs) || dirs.length === 0 || !isStrings(paths) || paths.length === 0) return null;
    if (typeof label !== 'string' || typeof rest !== 'string' || typeof goesByThings !== 'boolean') return null;
    if (!filters || typeof filters !== 'object') return null;
    const keys = Object.keys(NO_GRID_FILTERS) as (keyof GridFilterState)[];
    if (!keys.every(k => typeof filters[k] === typeof NO_GRID_FILTERS[k])) return null;
    return { dirs, label, filters, paths, rest, goesByThings };
}
