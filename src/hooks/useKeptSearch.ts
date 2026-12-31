import { useEffect, useRef, useState } from 'react';
import { createDelayedWrite } from '../delayedWrite';
import type { PlayedSearch } from '../playedSearch';
import type { ShowSearch } from './useShowSearch';

/** A search that goes on taking photos in is written this often at the most. */
export const KEEP_AFTER_MS = 60_000;

function createKeeper() {
    let latest: PlayedSearch | null = null;
    /** Which search was last written; undefined before any answer was. */
    let written: number | null | undefined;
    const writer = createDelayedWrite(() => {
        window.api.putPlayedSearch(latest)
            .catch(e => console.error('The search could not be kept for the next launch:', e));
    }, KEEP_AFTER_MS);
    return {
        keep(dirs: string[], playing: ShowSearch | null) {
            const id = playing?.id ?? null;
            latest = playing && {
                dirs, label: playing.label, filters: playing.filters, paths: [...playing.paths],
                rest: playing.rest, goesByThings: playing.goesByThings,
            };
            writer.request();
            // Another search, or none: at once. The same one with more in it can wait.
            if (written !== id) writer.flush();
            written = id;
        },
        forget() {
            written = undefined;
            latest = null;
            writer.request();
            writer.flush();
        },
        flush: () => writer.flush(),
    };
}

/**
 * Keeps the search being played for the next launch, while that is wanted.
 *
 * What is kept is what is playing, for as long as a folder is open: a search
 * that was ended, or whose folder was left, does not come back. With nothing
 * open it is left alone, since the folder it is for may be on a drive that is
 * still being waited for.
 */
export function useKeptSearch(isOn: boolean, currentDirs: string[], playing: ShowSearch | null): void {
    const [keeper] = useState(createKeeper);

    useEffect(() => {
        if (isOn && currentDirs.length > 0) keeper.keep(currentDirs, playing);
    }, [isOn, currentDirs, playing, keeper]);

    // Switched off by the user, not merely off until the setting has loaded.
    const wasOnRef = useRef(false);
    useEffect(() => {
        if (wasOnRef.current && !isOn) keeper.forget();
        wasOnRef.current = isOn;
    }, [isOn, keeper]);

    useEffect(() => {
        const flush = () => keeper.flush();
        window.addEventListener('beforeunload', flush);
        return () => {
            window.removeEventListener('beforeunload', flush);
            flush();
        };
    }, [keeper]);
}
