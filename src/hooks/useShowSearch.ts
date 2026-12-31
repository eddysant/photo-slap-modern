import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createDelayedWrite, type DelayedWrite } from '../delayedWrite';
import { toDescribe } from '../describe';
import { describePhotos } from '../describePhotos';
import { filterGridFiles, searchLabel, type GridFilterMetadata, type GridFilterState } from '../gridFilters';
import type { NamedPhotos } from '../people';
import type { PlayedSearch } from '../playedSearch';
import { readSearch, type WhenAndWhere } from '../readSearch';
import type { FoundThings } from '../things';

/** Between something changing and looking for photos that now belong to the show. */
export const JOIN_AFTER_MS = 10_000;
/** While photos are still being looked at, between one time the words' model is loaded and the next. */
export const DESCRIBE_AGAIN_MS = 5 * 60_000;

/** A search from the grid that the show is held to. */
export interface ShowSearch {
    id: number;
    label: string;
    filters: GridFilterState;
    paths: ReadonlySet<string>;
    /** The query without the names, dates and places in it. */
    rest: string;
    /** Whether it was made with the search by things on. */
    goesByThings: boolean;
}

interface ShowSearchInputs {
    allFiles: MediaFile[];
    currentDirs: readonly string[];
    metadata: Pick<GridFilterMetadata, 'favorites' | 'tags' | 'healthIssues' | 'ratings' | 'culling'>;
    things: { found: FoundThings; progress: number | null } | null;
    people: NamedPhotos[] | null;
    whenAndWhere: WhenAndWhere | null;
}

/**
 * The search the show is held to, if any. It starts as what the grid showed,
 * and photos that come to match later (a new file, one looked at since, a tag)
 * join it. Nothing leaves: a photo must not go from the screen because it was
 * rated while "unrated" was playing.
 */
export function useShowSearch(inputs: ShowSearchInputs) {
    const { allFiles, currentDirs, metadata, things, people, whenAndWhere } = inputs;
    const dirs = currentDirs.join('|');
    const [held, setHeld] = useState<(ShowSearch & { dirs: string }) | null>(null);
    // It is about the folders it was made in.
    const playing = held?.dirs === dirs ? held : null;
    useEffect(() => { if (held && !playing) setHeld(null); }, [held, playing]);

    const latestRef = useRef({ ...inputs, dirs, playing });
    useEffect(() => { latestRef.current = { allFiles, currentDirs, metadata, things, people, whenAndWhere, dirs, playing }; });

    const lastIdRef = useRef(0);
    const play = useCallback((filters: GridFilterState, paths: readonly string[]) => {
        const label = searchLabel(filters);
        if (label === null || paths.length === 0) return;
        const now = latestRef.current;
        setHeld({
            id: ++lastIdRef.current, label, filters, paths: new Set(paths), dirs: now.dirs,
            rest: readSearch(filters.query, now.people ?? [], now.whenAndWhere).rest, goesByThings: now.things !== null,
        });
    }, []);
    /** One kept from the last launch, for the folders it was made in: called in the same go as they are opened. */
    const resume = useCallback(({ dirs: madeIn, paths, ...search }: PlayedSearch) => {
        setHeld({ ...search, id: ++lastIdRef.current, paths: new Set(paths), dirs: madeIn.join('|') });
    }, []);
    const stop = useCallback(() => setHeld(null), []);

    const id = playing?.id ?? null;
    const joinRef = useRef<DelayedWrite | null>(null);
    useEffect(() => {
        if (id === null) return;
        let isGone = false;
        let isBusy = false;
        /** What the description has been asked of, and what it fits. */
        const asked = new Set<string>();
        const described: string[] = [];
        let askedAt = Date.now();

        const join = async () => {
            const { playing: search, things: known, allFiles: files } = latestRef.current;
            if (search?.id !== id) return;
            // Switched off, or a name given up, since (or not read yet, at launch): the same words would now find something else.
            const means = () => readSearch(search.filters.query, latestRef.current.people ?? [], latestRef.current.whenAndWhere);
            const isSame = () => means().rest === search.rest && (latestRef.current.things !== null) === search.goesByThings;
            if (!isSame()) return;
            const isDescription = known !== null && toDescribe(search.rest) !== null;
            if (isDescription && (known.progress === null || Date.now() - askedAt >= DESCRIBE_AGAIN_MS)) {
                const more = files.filter(f => known.found.has(f.path) && !asked.has(f.path)).map(f => f.path);
                const answer = await describePhotos(search.rest, more, () => isGone);
                askedAt = Date.now();
                answer.known.forEach(p => asked.add(p));
                described.push(...answer.fits);
                if (isGone || !isSame()) return;
            }
            const now = latestRef.current;
            const matching = filterGridFiles(now.allFiles, { ...search.filters, query: search.rest }, {
                ...now.metadata, things: now.things?.found ?? null, described: isDescription ? described : null, isOfThem: means().is,
            }).map(m => m.file.path);
            setHeld(prev => (prev?.id === id && matching.some(p => !prev.paths.has(p)) ? { ...prev, paths: new Set([...prev.paths, ...matching]) } : prev));
        };
        const joining = createDelayedWrite(() => {
            if (isBusy) return joining.request();
            isBusy = true;
            void join().catch(e => console.error('Photos could not be added to the show:', e)).finally(() => { isBusy = false; });
        }, JOIN_AFTER_MS);
        joinRef.current = joining;
        return () => {
            isGone = true;
            joining.cancel();
            joinRef.current = null;
        };
    }, [id]);

    useEffect(() => { joinRef.current?.request(); }, [id, allFiles, metadata, things, people, whenAndWhere]);

    return useMemo(() => ({ playing: playing as ShowSearch | null, play, resume, stop }), [playing, play, resume, stop]);
}
