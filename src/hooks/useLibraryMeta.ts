import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * Favorites, tags, ratings and culling decisions — the metadata that lives in
 * `.photo-slap.json` sidecars beside the photos rather than in app storage.
 *
 * Loads whenever the opened folders change and writes back on a debounce.
 * Every mutation goes through here so the sidecar save can never be forgotten,
 * which is what used to leave orphaned entries behind after a delete.
 *
 * Writing is optional: `storage: 'memory'` keeps everything for the session
 * and leaves the library untouched. Loading is not optional — reading a
 * sidecar that is already there costs the folder nothing, and a library that
 * has been tagged before should still show its tags.
 */

export interface LibraryMetaState {
    favorites: Set<string>;
    fileTags: Record<string, string[]>;
    tagNames: string[];
    ratings: Record<string, number>;
    cullingDecisions: Record<string, CullingDecision>;
}

/** Where favorites, tags, ratings and culling decisions are kept. */
export type MetadataStorage = 'sidecar' | 'memory';

const EMPTY: LibraryMetaState = {
    favorites: new Set(),
    fileTags: {},
    tagNames: [],
    ratings: {},
    cullingDecisions: {},
};

const SAVE_DEBOUNCE_MS = 800;
/** How long before a library whose sidecars could not be read is asked again. */
const LOAD_RETRY_MS = 5_000;

/** Drop every entry for `paths` across all four metadata maps. */
export function pruneMetadata(state: LibraryMetaState, paths: Iterable<string>): LibraryMetaState {
    const gone = new Set(paths);
    if (gone.size === 0) return state;

    const favorites = new Set([...state.favorites].filter(p => !gone.has(p)));
    const omit = <T,>(record: Record<string, T>) =>
        Object.fromEntries(Object.entries(record).filter(([p]) => !gone.has(p)));

    const next: LibraryMetaState = {
        favorites,
        fileTags: omit(state.fileTags),
        ratings: omit(state.ratings),
        cullingDecisions: omit(state.cullingDecisions),
        // The tag vocabulary is the library's, not the file's — deleting a
        // photo must not retire a tag the user still wants to apply.
        tagNames: state.tagNames,
    };

    const unchanged =
        favorites.size === state.favorites.size &&
        Object.keys(next.fileTags).length === Object.keys(state.fileTags).length &&
        Object.keys(next.ratings).length === Object.keys(state.ratings).length &&
        Object.keys(next.cullingDecisions).length === Object.keys(state.cullingDecisions).length;

    return unchanged ? state : next;
}

/** A file that moved on disk, and where it went. */
export interface MetadataMove {
    from: string;
    to: string;
}

/**
 * Carry every entry for `from` across to `to`.
 *
 * **A quick-move is not a delete.** The photo still exists, and the target
 * usually sits inside the same library, so forgetting its favorite, tags,
 * rating and culling decision threw away work the user had done — then the
 * sidecar write that followed made it permanent. Filing a hearted photo into
 * `Keep/` and finding it unhearted on the next launch is silent data loss.
 *
 * The destination's own entries are cleared when the arriving file has none:
 * whatever is at that path now is the file that just moved there, and a
 * leftover entry for a path whose file is gone is exactly the orphan the
 * library-health repair exists to clean up.
 *
 * The tag vocabulary is untouched, for the same reason `pruneMetadata` leaves
 * it alone: it belongs to the library, not to a path.
 *
 * A destination outside every open root has no sidecar that owns it, so the
 * next `saveLibraryMeta` drops the entry — the metadata follows the file as
 * far as there is somewhere to keep it, and no further.
 */
export function relocateMetadata(
    state: LibraryMetaState,
    moves: Iterable<MetadataMove>,
): LibraryMetaState {
    const real = [...moves].filter(m => m.from !== m.to);
    if (real.length === 0) return state;

    const favorites = new Set(state.favorites);
    const fileTags = { ...state.fileTags };
    const ratings = { ...state.ratings };
    const cullingDecisions = { ...state.cullingDecisions };
    let changed = false;

    const carry = <T,>(record: Record<string, T>, from: string, to: string): boolean => {
        if (from in record) {
            record[to] = record[from];
            delete record[from];
            return true;
        }
        if (to in record) {
            delete record[to];
            return true;
        }
        return false;
    };

    for (const { from, to } of real) {
        if (favorites.delete(from)) {
            favorites.add(to);
            changed = true;
        } else if (favorites.delete(to)) {
            changed = true;
        }
        if (carry(fileTags, from, to)) changed = true;
        if (carry(ratings, from, to)) changed = true;
        if (carry(cullingDecisions, from, to)) changed = true;
    }

    return changed
        ? { ...state, favorites, fileTags, ratings, cullingDecisions }
        : state;
}

/** Everything the metadata says about some files, set aside while they are gone. */
export type MetadataEntries = Omit<LibraryMetaState, 'tagNames'>;

/** What `state` holds for `paths`, or null when it holds nothing for any. */
export function pickMetadata(state: LibraryMetaState, paths: Iterable<string>): MetadataEntries | null {
    const wanted = [...new Set(paths)];
    const pick = <T,>(record: Record<string, T>) =>
        Object.fromEntries(wanted.filter(p => p in record).map(p => [p, record[p]]));
    const entries: MetadataEntries = {
        favorites: new Set(wanted.filter(p => state.favorites.has(p))),
        fileTags: pick(state.fileTags),
        ratings: pick(state.ratings),
        cullingDecisions: pick(state.cullingDecisions),
    };
    const held = entries.favorites.size + Object.keys(entries.fileTags).length
        + Object.keys(entries.ratings).length + Object.keys(entries.cullingDecisions).length;
    return held > 0 ? entries : null;
}

/** Put back what `pickMetadata` took. */
export function restoreMetadata(state: LibraryMetaState, entries: MetadataEntries): LibraryMetaState {
    return {
        favorites: new Set([...state.favorites, ...entries.favorites]),
        fileTags: { ...state.fileTags, ...entries.fileTags },
        ratings: { ...state.ratings, ...entries.ratings },
        cullingDecisions: { ...state.cullingDecisions, ...entries.cullingDecisions },
        tagNames: state.tagNames,
    };
}

/** Add or remove one tag on one path, dropping the key when it empties. */
export function toggleTag(
    fileTags: Record<string, string[]>,
    filePath: string,
    tag: string,
): Record<string, string[]> {
    const current = fileTags[filePath] ?? [];
    const next = { ...fileTags };
    const updated = current.includes(tag) ? current.filter(t => t !== tag) : [...current, tag];
    if (updated.length === 0) delete next[filePath];
    else next[filePath] = updated;
    return next;
}

/** The on-disk shape of the in-memory state. */
export function sidecarPayload(state: LibraryMetaState): LibraryMeta {
    return {
        favorites: [...state.favorites],
        tags: state.fileTags,
        tagNames: state.tagNames,
        ratings: state.ratings,
        culling: state.cullingDecisions,
    };
}

export type MetadataEvent =
    | { kind: 'edit' }
    | { kind: 'storage-changed'; from: MetadataStorage };

export type SidecarAction = 'schedule' | 'write-now' | 'cancel' | 'none';

/**
 * The whole write policy, in one pure function.
 *
 * Switching *to* sidecars writes immediately rather than waiting for the next
 * edit: the session's work is already in memory, and the obvious reading of
 * turning saving on is "save what I have". Switching *away* cancels, because
 * a debounced write that lands a moment after the user asked for no sidecars
 * is exactly the thing they asked not to happen.
 */
export function sidecarAction(event: MetadataEvent, storage: MetadataStorage): SidecarAction {
    if (event.kind === 'edit') return storage === 'sidecar' ? 'schedule' : 'none';
    if (event.from === storage) return 'none';
    return storage === 'sidecar' ? 'write-now' : 'cancel';
}

/**
 * What to write, and where — taken together, always.
 *
 * A debounced save used to pair the metadata it captured when it was queued
 * with whatever roots were open when it fired. Open a second library inside
 * the debounce and the first library's entries belong to none of the new
 * roots, so every bucket came out empty — and `saveLibraryMeta` rewrites an
 * existing sidecar even when it empties, so unfavorites stick. The newly
 * opened library's favorites, tags and vocabulary were erased.
 */
export interface MetaSnapshot {
    state: LibraryMetaState;
    roots: string[];
}

export interface SidecarSaver {
    /** Metadata changed. Schedules a write, or doesn't. */
    edit(snapshot: MetaSnapshot): void;
    /** Where metadata should live from now on. */
    setStorage(storage: MetadataStorage, snapshot: MetaSnapshot): void;
    /** Write anything still pending, now — the app is going away. */
    flush(): void;
    /**
     * The library is still being read, so what is in memory is not yet what
     * it holds: write nothing until `release`.
     */
    hold(): void;
    /** Write edits made to a library that has since been left, held or not. */
    writeFor(snapshot: MetaSnapshot): void;
    /**
     * The library has been read. Writes what was held back, if anything was;
     * `null` when it could not be read, and there is nothing safe to write.
     */
    release(snapshot: MetaSnapshot | null): void;
    cancel(): void;
    readonly storage: MetadataStorage;
    readonly pending: boolean;
}

/**
 * The debounced sidecar writer, separated from React so the policy it
 * implements can be tested against a clock instead of a rendered tree.
 *
 * It owns the current storage mode rather than reading it back from the
 * caller, so a queued write and the setting it depends on can never disagree.
 */
export function createSidecarSaver(
    write: (roots: string[], payload: LibraryMeta) => void,
    delayMs: number = SAVE_DEBOUNCE_MS,
    initialStorage: MetadataStorage = 'sidecar',
): SidecarSaver {
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** What the timer will write: taken when the edit was made, roots included. */
    let queued: MetaSnapshot | null = null;
    let storage = initialStorage;
    let held = false;
    /** Something asked to be written while held. */
    let owed = false;

    const cancel = () => {
        if (timer) clearTimeout(timer);
        timer = null;
        queued = null;
    };

    const writeNow = ({ state, roots }: MetaSnapshot) => {
        cancel();
        if (roots.length > 0) write(roots, sidecarPayload(state));
    };

    const flush = () => { if (queued) writeNow(queued); };

    const schedule = (snapshot: MetaSnapshot) => {
        // The write waiting may be another library's: this one replaces it
        // only when it is for the same folders, or that edit is lost.
        if (queued && queued.roots.join('\0') !== snapshot.roots.join('\0')) flush();
        cancel();
        queued = snapshot;
        timer = setTimeout(flush, delayMs);
    };

    return {
        edit(snapshot) {
            if (sidecarAction({ kind: 'edit' }, storage) !== 'schedule') return;
            if (held) owed = true;
            else schedule(snapshot);
        },
        setStorage(next, snapshot) {
            const action = sidecarAction({ kind: 'storage-changed', from: storage }, next);
            storage = next;
            if (held) {
                owed = action === 'write-now' || (owed && action === 'none');
                if (action === 'cancel') cancel();
                return;
            }
            // A write queued a moment ago must not land in a folder the user
            // has just asked to leave alone.
            if (action === 'cancel') cancel();
            else if (action === 'write-now') writeNow(snapshot);
        },
        // A write can only be waiting in sidecar mode — switching away
        // cancels — so there is no mode to re-check here.
        flush,
        hold() {
            held = true;
            owed = false;
        },
        writeFor({ state, roots }) {
            if (storage === 'sidecar' && roots.length > 0) write(roots, sidecarPayload(state));
        },
        release(snapshot) {
            const due = owed ? snapshot : null;
            held = false;
            owed = false;
            if (due) schedule(due);
        },
        cancel,
        get storage() { return storage; },
        get pending() { return timer !== null; },
    };
}

export function useLibraryMeta(currentDirs: string[], storage: MetadataStorage = 'sidecar') {
    const [state, setState] = useState<LibraryMetaState>(EMPTY);

    // Mirror of the latest state. Mutations compute the next value from this
    // ref and then set it, so no updater ever runs a side effect — StrictMode
    // double-invokes updaters, and an impure one here would double-save.
    const stateRef = useRef(state);

    // The roots an edit belongs to, read when the edit happens rather than
    // when its debounced write lands — see `MetaSnapshot`.
    const dirsRef = useRef(currentDirs);
    useEffect(() => { dirsRef.current = currentDirs; }, [currentDirs]);

    const snapshot = useCallback((state = stateRef.current): MetaSnapshot =>
        ({ state, roots: dirsRef.current }), []);

    // Built in an effect, not in render: it closes over refs, and nothing it
    // does is needed to produce a frame. Created and configured by the SAME
    // effect — splitting them left the saver's mode depending on the order
    // two effects happened to be declared in, and getting that wrong turns
    // memory mode off at launch while every test still passes.
    const saverRef = useRef<SidecarSaver | null>(null);
    useEffect(() => {
        saverRef.current ??= createSidecarSaver((roots, payload) => {
            window.api.librarySave(roots, payload)
                .catch(e => console.error('Failed to save library metadata:', e));
        });
        // Turning saving on writes what the session has; turning it off stops
        // a queued write from landing afterwards.
        saverRef.current.setStorage(storage, snapshot());
    }, [storage, snapshot]);

    // A save queued within the debounce of a quit used to be dropped on the
    // way out, silently losing the last heart press. `beforeunload` is the
    // one that runs when the app quits: closing a window unmounts nothing.
    useEffect(() => {
        const flush = () => saverRef.current?.flush();
        window.addEventListener('beforeunload', flush);
        return () => {
            window.removeEventListener('beforeunload', flush);
            flush();
            saverRef.current = null;
        };
    }, []);

    const commit = useCallback((next: LibraryMetaState) => {
        stateRef.current = next;
        setState(next);
    }, []);

    /**
     * Edits made while a sidecar load is still in flight.
     *
     * The load arrives and replaces the whole state, so a heart press during
     * one was silently thrown away — and the load is a glob of the entire
     * library, which is slow enough to notice on a network volume. Updaters
     * here are pure by construction (the same reason setState updaters are
     * never used), so replaying them over the loaded state is safe.
     *
     * Nothing is written until the load lands, either. The state an edit was
     * made against does not hold the library's own favorites yet, and a load
     * slower than the save's debounce — a drive spinning up, a share — had
     * one heart press replace every favorite, tag and rating in the sidecar.
     */
    const replayRef = useRef<((prev: LibraryMetaState) => LibraryMetaState)[] | null>(null);

    // Load from the sidecars whenever the opened folders change
    useEffect(() => {
        if (currentDirs.length === 0) return;
        let cancelled = false;
        const replay: ((prev: LibraryMetaState) => LibraryMetaState)[] = [];
        replayRef.current = replay;
        saverRef.current?.flush(); // the folder being read may be the one it is for
        saverRef.current?.hold();
        let retry: ReturnType<typeof setTimeout> | undefined;
        const load = () => window.api.libraryLoad(currentDirs)
            .then(meta => {
                let loaded: LibraryMetaState = {
                    favorites: new Set(meta.favorites),
                    fileTags: meta.tags,
                    tagNames: meta.tagNames,
                    ratings: meta.ratings,
                    cullingDecisions: meta.culling,
                };
                for (const updater of replay) loaded = updater(loaded);
                if (cancelled) {
                    // Another library was opened before this one was read:
                    // its edits still belong to it, and only to it.
                    if (owedOnLeaving) saverRef.current?.writeFor({ state: loaded, roots: currentDirs });
                    return;
                }
                replayRef.current = null;
                commit(loaded);
                saverRef.current?.release({ state: loaded, roots: currentDirs });
            })
            .catch(e => {
                // Not an empty library: one that could not be read, so there
                // is nothing safe to write. Asked again, edits held meanwhile.
                console.error('Failed to load library metadata:', e);
                if (!cancelled) retry = setTimeout(load, LOAD_RETRY_MS);
            });
        let owedOnLeaving = false;
        void load();
        return () => {
            cancelled = true;
            clearTimeout(retry);
            if (replayRef.current !== replay) return;
            replayRef.current = null;
            owedOnLeaving = replay.length > 0;
            saverRef.current?.release(null);
        };
    }, [currentDirs, commit]);

    /** Apply a pure update to the current state and persist the result. */
    const apply = useCallback((updater: (prev: LibraryMetaState) => LibraryMetaState) => {
        const prev = stateRef.current;
        const next = updater(prev);
        if (next === prev) return prev;
        replayRef.current?.push(updater);
        commit(next);
        saverRef.current?.edit(snapshot(next));
        return next;
    }, [commit, snapshot]);

    const setFavorite = useCallback((paths: string[], favorite: boolean) => {
        apply(prev => {
            const favorites = new Set(prev.favorites);
            paths.forEach(p => favorite ? favorites.add(p) : favorites.delete(p));
            return { ...prev, favorites };
        });
    }, [apply]);

    /** Flip one file's favorite flag; returns the flag's new value. */
    const toggleFavoriteAt = useCallback((filePath: string): boolean => {
        const nowFavorite = !stateRef.current.favorites.has(filePath);
        setFavorite([filePath], nowFavorite);
        return nowFavorite;
    }, [setFavorite]);

    const setTag = useCallback((filePath: string, tag: string, ensureInVocabulary = false) => {
        apply(prev => ({
            ...prev,
            fileTags: toggleTag(prev.fileTags, filePath, tag),
            tagNames: ensureInVocabulary && !prev.tagNames.includes(tag)
                ? [...prev.tagNames, tag].sort()
                : prev.tagNames,
        }));
    }, [apply]);

    const addTagToAll = useCallback((paths: string[], tag: string) => {
        apply(prev => {
            const fileTags = { ...prev.fileTags };
            paths.forEach(p => {
                const current = fileTags[p] ?? [];
                if (!current.includes(tag)) fileTags[p] = [...current, tag];
            });
            return {
                ...prev,
                fileTags,
                tagNames: prev.tagNames.includes(tag) ? prev.tagNames : [...prev.tagNames, tag].sort(),
            };
        });
    }, [apply]);

    const setRating = useCallback((paths: string[], rating: number | null) => {
        apply(prev => {
            const ratings = { ...prev.ratings };
            paths.forEach(p => rating === null ? delete ratings[p] : ratings[p] = rating);
            return { ...prev, ratings };
        });
    }, [apply]);

    const setCulling = useCallback((paths: string[], decision: CullingDecision | null) => {
        apply(prev => {
            const cullingDecisions = { ...prev.cullingDecisions };
            paths.forEach(p => decision === null ? delete cullingDecisions[p] : cullingDecisions[p] = decision);
            return { ...prev, cullingDecisions };
        });
    }, [apply]);

    /**
     * What forgotten files carried, for the ones that come back. A delete is
     * forgotten at once, so that quitting cannot leave its entries behind —
     * and an undone one used to return the photo without its favorite, tags,
     * rating and culling decision, already gone from the sidecar.
     */
    const asideRef = useRef<LibraryMetaState>(EMPTY);

    /**
     * Forget every trace of files that are gone, and persist it. Without this,
     * the sidecar keeps entries for paths that no longer exist and the library
     * health scan reports them as orphans later — the app manufacturing
     * exactly the mess its repair tool exists to clean up.
     */
    const forget = useCallback((paths: string[]) => {
        if (paths.length === 0) return;
        // Whatever an earlier file at the same path left here is not this one's.
        const aside = pruneMetadata(asideRef.current, paths);
        const entries = pickMetadata(stateRef.current, paths);
        asideRef.current = entries ? restoreMetadata(aside, entries) : aside;
        apply(prev => pruneMetadata(prev, paths));
    }, [apply]);

    /** Files that came back — a delete undone, or one the Trash refused. */
    const recall = useCallback((paths: string[]) => {
        const entries = pickMetadata(asideRef.current, paths);
        if (!entries) return;
        asideRef.current = pruneMetadata(asideRef.current, paths);
        apply(prev => restoreMetadata(prev, entries));
    }, [apply]);

    /**
     * Follow files that moved on disk, keeping their metadata, and persist it.
     * The counterpart to `forget`, for the one case where the file is not gone.
     */
    const relocate = useCallback((moves: MetadataMove[]) => {
        if (moves.length === 0) return;
        apply(prev => relocateMetadata(prev, moves));
    }, [apply]);

    /** Forget without persisting — the health repair already rewrote sidecars. */
    const forgetLocally = useCallback((paths: string[]) => {
        if (paths.length === 0) return;
        const prev = stateRef.current;
        const next = pruneMetadata(prev, paths);
        if (next !== prev) commit(next);
    }, [commit]);

    // Memoized: a fresh object here changes identity on every render, which
    // makes every consumer callback that lists it as a dependency unstable.
    // In App that reached the effects owning the keydown handler and the
    // menu:action IPC listeners, so they tore down and re-registered several
    // times a second while a video played.
    return useMemo(() => ({
        ...state,
        setFavorite,
        toggleFavoriteAt,
        setTag,
        addTagToAll,
        setRating,
        setCulling,
        forget,
        recall,
        forgetLocally,
        relocate,
    }), [state, setFavorite, toggleFavoriteAt, setTag, addTagToAll, setRating, setCulling, forget, recall, forgetLocally, relocate]);
}
