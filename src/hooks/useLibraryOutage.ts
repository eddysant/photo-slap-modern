import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * The show's answer to a library that has gone away.
 *
 * A slide that fails to load used to be dropped from the show on the spot.
 * That is right for a corrupt photo or one deleted from disk, and it was
 * badly wrong when the library's drive was unplugged: every slide failed,
 * each failure removed its photo and moved on to the next, and nothing put
 * them back when the drive returned. Main now says why a file failed
 * (`electron/libraryAvailability.ts`); this hook acts on the answer.
 *
 * - A file that is there but will not show, or that is gone from a library
 *   that is still there, is skipped exactly as before.
 * - A file whose library is unreachable puts the show **on hold**: nothing is
 *   removed, playback stops advancing, and main is asked again every couple
 *   of seconds. When the library answers, `onRecovered` runs (App reloads
 *   the slide on screen and the show carries on by itself).
 *
 * While on hold every further failure is a wait, not a skip, without asking:
 * with the drive away, an arrow press lands on a slide that fails too, and
 * that photo is no more gone than the first one was.
 */

export const OUTAGE_POLL_MS = 2000;

export type Availability = 'present' | 'missing' | 'unavailable';
export type FailureAction = 'skip' | 'wait';

/** What to do about a slide that failed, given why it failed. */
export function failureAction(availability: Availability): FailureAction {
    return availability === 'unavailable' ? 'wait' : 'skip';
}

export interface LibraryOutage {
    /** True while the show is holding for an unreachable library. */
    waiting: boolean;
    /** Ask why `path` failed to show. 'wait' has already put the show on hold. */
    diagnose: (path: string) => Promise<FailureAction>;
    /** Stop waiting without recovering — a different library was opened. */
    clear: () => void;
}

export function useLibraryOutage(onRecovered: () => void, pollMs = OUTAGE_POLL_MS): LibraryOutage {
    const [waitingOn, setWaitingOn] = useState<string | null>(null);
    // A ref as well as state: two slides can fail in the same frame (the one
    // on screen and a video's watchdog), and the second must see the first.
    const waitingRef = useRef<string | null>(null);
    const onRecoveredRef = useRef(onRecovered);
    useEffect(() => { onRecoveredRef.current = onRecovered; }, [onRecovered]);

    const diagnose = useCallback(async (path: string): Promise<FailureAction> => {
        if (waitingRef.current) return 'wait';
        let availability: Availability;
        try {
            availability = await window.api.fileAvailability(path);
        } catch {
            // Could not ask. Skipping is what the show always did, and a
            // wait with nothing to poll could never end.
            availability = 'present';
        }
        const action = failureAction(availability);
        if (action === 'wait' && !waitingRef.current) {
            waitingRef.current = path;
            setWaitingOn(path);
        }
        return waitingRef.current ? 'wait' : action;
    }, []);

    useEffect(() => {
        if (!waitingOn) return;
        let done = false;
        const timer = setInterval(async () => {
            let availability: Availability;
            try {
                availability = await window.api.fileAvailability(waitingOn);
            } catch {
                return;
            }
            // 'missing' ends the wait too: the library is back and that one
            // file is not, which the reload will find and skip as usual.
            if (done || availability === 'unavailable') return;
            done = true;
            waitingRef.current = null;
            setWaitingOn(null);
            onRecoveredRef.current();
        }, pollMs);
        return () => { done = true; clearInterval(timer); };
    }, [waitingOn, pollMs]);

    const clear = useCallback(() => {
        waitingRef.current = null;
        setWaitingOn(null);
    }, []);

    return useMemo(() => ({ waiting: waitingOn !== null, diagnose, clear }), [waitingOn, diagnose, clear]);
}
