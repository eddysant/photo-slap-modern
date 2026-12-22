import { useCallback, useEffect, useRef } from 'react';

/**
 * A video that produces no `timeupdate` for this long is treated as stalled.
 * Long enough to cover a slow first decode off a network volume, short enough
 * that a party doesn't sit staring at a dead slide.
 */
export const VIDEO_STALL_TIMEOUT_MS = 15_000;

/** How long a slide may stay up past its time for the next photo to be ready. */
export const NEXT_PHOTO_WAIT_MS = 15_000;

/**
 * A photo that has neither appeared nor failed after this long is passed
 * over: a request to a drive that hangs may never be answered at all.
 */
export const PHOTO_LOAD_LIMIT_MS = 30_000;

interface PlaybackOptions {
    isPlaying: boolean;
    /** The slide currently on screen, or null when there is none. */
    currentFile: MediaFile | null;
    /** The current photo's pixels are on the page (`SlidePhoto`). */
    isShown: boolean;
    /** Settles once the next photo could be painted; null when it can be now. */
    nextReady: () => Promise<void> | null;
    /** Video paused by the user (click / pause overlay). */
    isUserPaused: boolean;
    slideDuration: number;
    /** Why it advanced travels with it: one move is one request in the trace. */
    onAdvance: (cause: 'timer' | 'video-stall' | 'image-stall') => void;
    onStalled: (file: MediaFile) => void;
}

/**
 * Owns "the show must keep moving".
 *
 * Images advance on a timer. Videos advance on their `ended` event — which is
 * the bug this hook exists to contain: `ended` never fires for a file
 * Chromium cannot decode (HEVC .mov straight off an iPhone is the common
 * case), for a truncated or corrupt file, or for one that was deleted from
 * disk while it sat queued. Any of those left the slideshow parked on that
 * slide forever, with `isPlaying` still true and no way forward but a manual
 * arrow press. A watchdog notices the lack of progress and skips on.
 *
 * Returns `notePlaybackProgress`, which the <video>'s onTimeUpdate must call
 * so a legitimately long video is never mistaken for a stalled one.
 */
export function useSlideshowPlayback({
    isPlaying,
    currentFile,
    isShown,
    nextReady,
    isUserPaused,
    slideDuration,
    onAdvance,
    onStalled,
}: PlaybackOptions) {
    // Set on mount and on each slide change by the effect below; the
    // watchdog interval cannot fire before that has run.
    const lastProgressAt = useRef(0);

    const notePlaybackProgress = useCallback(() => {
        lastProgressAt.current = Date.now();
    }, []);

    const isVideo = currentFile?.type === 'video';
    const isImage = currentFile?.type === 'image';
    const currentPath = currentFile?.path ?? null;

    // The callbacks are new whenever the playable list is — a delete, a
    // re-sort, a photo arriving through the folder watcher. Listed as
    // dependencies they restarted the timer each time, so photos arriving
    // every couple of seconds (an import, a sync) held a 3s show on one
    // slide for as long as they kept coming. The timers are about the slide
    // on screen; the callbacks are read when they fire.
    const onAdvanceRef = useRef(onAdvance);
    const onStalledRef = useRef(onStalled);
    const nextReadyRef = useRef(nextReady);
    useEffect(() => {
        onAdvanceRef.current = onAdvance;
        onStalledRef.current = onStalled;
        nextReadyRef.current = nextReady;
    }, [onAdvance, onStalled, nextReady]);
    const currentFileRef = useRef(currentFile);
    useEffect(() => { currentFileRef.current = currentFile; }, [currentFile]);

    // A new slide starts with a clean progress clock.
    useEffect(() => {
        lastProgressAt.current = Date.now();
    }, [currentPath]);

    /*
     * Images: an interval that starts when the photo can be seen, not when
     * the counter moved to it. Counted from the counter, a photo that took
     * 2.9s to arrive was on screen for 84ms of its 3s and one that took
     * longer was never seen at all — "a photo for a moment, then another, and
     * the counter up by two", with nothing having asked for two moves.
     *
     * And at the end of it the slide stays until the next photo is ready,
     * within reason, rather than changing to a blank one.
     */
    useEffect(() => {
        if (!isPlaying || !isImage || !currentPath) return;
        if (!isShown) {
            const limit = setTimeout(() => onAdvanceRef.current('image-stall'), PHOTO_LOAD_LIMIT_MS);
            return () => clearTimeout(limit);
        }
        let over = false;
        let waiting = false;
        let patience: ReturnType<typeof setTimeout> | undefined;
        const interval = setInterval(() => {
            if (waiting) return;
            const ready = nextReadyRef.current();
            if (!ready) { onAdvanceRef.current('timer'); return; }
            waiting = true;
            const advance = () => {
                if (over || !waiting) return; // the slide changed, or the other one got here first
                waiting = false;
                clearTimeout(patience);
                onAdvanceRef.current('timer');
            };
            patience = setTimeout(advance, NEXT_PHOTO_WAIT_MS);
            void ready.then(advance);
        }, slideDuration);
        return () => { over = true; clearInterval(interval); clearTimeout(patience); };
    }, [isPlaying, isImage, currentPath, slideDuration, isShown]);

    // Videos: watchdog for the `ended` event that never comes.
    useEffect(() => {
        if (!isPlaying || !isVideo || isUserPaused || !currentPath) return;
        const check = setInterval(() => {
            if (Date.now() - lastProgressAt.current < VIDEO_STALL_TIMEOUT_MS) return;
            lastProgressAt.current = Date.now(); // don't re-fire while advancing
            const file = currentFileRef.current;
            if (file) onStalledRef.current(file);
            onAdvanceRef.current('video-stall');
        }, 1_000);
        return () => clearInterval(check);
    }, [isPlaying, isVideo, isUserPaused, currentPath]);

    return { notePlaybackProgress };
}
