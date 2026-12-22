import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resolvePosition, survivingNeighbourPath, type PendingPosition } from '../playlist';

/**
 * Where the slideshow is, and where it should be once the playable list is
 * rebuilt underneath it.
 *
 * The list is re-derived constantly — every delete, undo, quick-move, guest
 * upload, watcher change, filter toggle and re-sort — and keeping the viewer
 * in place across that was spread over two refs, two effects and half a dozen
 * assignments scattered through `App`. Three separate "it jumped back to
 * slide 1" bugs came out of that, so it lives in one place now, with the
 * decision itself (`resolvePosition`) pure and unit-tested.
 *
 * The one rule: **nothing silently lands on slide 1**. A caller that wants
 * the beginning asks for it.
 */
export function useSlidePosition(files: readonly MediaFile[]) {
    const [index, setIndex] = useState(0);
    const pending = useRef<PendingPosition>(null);
    /**
     * The slide that was showing when a "stay here" request was made, or null
     * for a request that names where to go outright (an undo, a Resume).
     *
     * `hold` and `pinSurvivorOf` mean *wherever the viewer is now*, and the
     * list they are waiting for can be a while coming: a re-scan after a
     * quarantine restore, dates being read for a date sort. The show moves on
     * meanwhile, and taking the request literally then pulled it back to a
     * slide it had already left.
     */
    const askedFrom = useRef<string | null>(null);

    // A mirror, so `resolveFor` can stay referentially stable: it is called
    // from the derive, which is itself a dependency of the effect that owns
    // the playable list.
    const indexRef = useRef(index);
    const filesRef = useRef(files);
    /**
     * The last list the derive resolved a position for. The safety net below
     * is for lists set *outside* the derive, and must leave these alone.
     */
    const resolvedListRef = useRef<readonly MediaFile[] | null>(null);
    useEffect(() => {
        indexRef.current = index;
        filesRef.current = files;
    }, [index, files]);

    /**
     * The index a freshly derived list should land on, consuming the request.
     *
     * The derive calls this and sets the index in the same batch as the list.
     * Resolving in an effect instead would render the new list against the
     * old index first, and the viewer would see the wrong slide for a frame.
     */
    const resolveFor = useCallback((list: readonly MediaFile[], unasked: 'start' | 'stay' = 'start') => {
        // Nothing asked for means different things for different rebuilds.
        // A new folder, a re-sort or a filter starts again; a change to the
        // library's contents — a delete, a trash, a file arriving — stays on
        // the file showing. The request slot holds one pin, and two removals
        // landing before the first rebuild ran shared it: the first rebuild
        // spent it, and the second, finding nothing asked for, went to slide 1.
        const showing = filesRef.current[indexRef.current]?.path;
        const moved = askedFrom.current !== null && askedFrom.current !== showing;
        const wanted = (moved ? null : pending.current)
            ?? (unasked === 'stay' && showing ? { kind: 'path' as const, path: showing } : null);
        pending.current = null;
        askedFrom.current = null;
        const resolved = resolvePosition(wanted, list, indexRef.current);
        // Current at once, not when this render's effects run. A removal can
        // land in between — the duplicate review trashes a group one file
        // after another — and it has to pin its survivor against the list
        // on screen, not the one before it.
        resolvedListRef.current = list;
        filesRef.current = list;
        indexRef.current = resolved;
        return resolved;
    }, []);

    /** Jump now: navigation, a grid click, a guest's queued slide. */
    const goTo = useCallback((next: number | ((prev: number) => number)) => {
        setIndex(next);
    }, []);

    /** Land on this file once the list is rebuilt. `null` clears the request. */
    const pinPath = useCallback((path: string | null) => {
        pending.current = path === null ? null : { kind: 'path', path };
        askedFrom.current = null;
    }, []);

    /** Land on this index once the list is rebuilt — Resume, and new folders. */
    const pinIndex = useCallback((wanted: number) => {
        pending.current = { kind: 'index', index: wanted };
        askedFrom.current = null;
    }, []);

    /** Stay on the slide now showing, whatever the rebuild does to the list. */
    const hold = useCallback(() => {
        const showing = filesRef.current[indexRef.current]?.path ?? null;
        pinPath(showing);
        askedFrom.current = showing;
    }, [pinPath]);

    /**
     * Follow the nearest survivor of a removal: the next slide if there is
     * one, else the previous, so repeated deletes walk forward.
     */
    const pinSurvivorOf = useCallback((removed: Iterable<string>) => {
        const showing = filesRef.current[indexRef.current]?.path ?? null;
        pinPath(survivingNeighbourPath(filesRef.current, indexRef.current, new Set(removed)));
        askedFrom.current = showing;
    }, [pinPath]);

    // Self-heal an index left past the end of a list that shrank without
    // going through the derive. Undefined at `files[index]` both killed the
    // advance timer and threw while rendering the slide.
    useEffect(() => {
        if (files.length > 0 && index > files.length - 1) setIndex(files.length - 1);
    }, [files, index]);

    // A safety net for the few places that set the list directly rather than
    // through the derive (a finished shuffle cycle, an explicit history
    // reset, un-favouriting under the favourites filter).
    //
    // Never for a list the derive made: that one's position is already
    // resolved, and a request pending now was made after it, for the next
    // derive. Taking it here — two removals a few milliseconds apart, the
    // second landing before the first render's effects ran — spent the
    // second removal's pin on the first removal's list, and the second
    // derive, finding nothing asked for, went to slide 1.
    useEffect(() => {
        if (files.length === 0 || pending.current === null) return;
        if (files === resolvedListRef.current) return;
        setIndex(resolvePosition(pending.current, files, indexRef.current));
        pending.current = null;
        askedFrom.current = null;
    }, [files]);

    return useMemo(
        () => ({ index, goTo, pinPath, pinIndex, hold, pinSurvivorOf, resolveFor }),
        [index, goTo, pinPath, pinIndex, hold, pinSurvivorOf, resolveFor],
    );
}
