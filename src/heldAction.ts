/**
 * One destructive action held back for an undo window.
 *
 * The slideshow's Backspace has had a seven-second undo since it was written
 * (usePendingDeletes.ts). The duplicate finder had none: its trash was
 * immediate, and the way back was Finder's Put Back, a file at a time —
 * while the page-at-a-time review can send dozens of files with one Enter.
 * The app cannot take a file back out of the Trash, so the only undo there
 * is is not to have sent it yet: the action is held, and committed when the
 * window closes, when the next one is applied, or when the finder is closed.
 *
 * Plain object, injected clock, so the rules are tested without React.
 */

export interface HeldAction {
    /** Does the thing. Run at most once. */
    commit: () => Promise<void> | void;
    /** Puts the screen back as it was. Run instead of commit, never as well. */
    undo: () => void;
}

export interface Hold {
    /** Hold an action, committing whatever was held before it first. */
    hold: (action: HeldAction) => Promise<void>;
    /** Commit now. Resolves once the commit has finished. */
    flush: () => Promise<void>;
    /** Cancel the held action. False when there was nothing to undo. */
    undo: () => boolean;
    readonly pending: boolean;
}

export function createHold(
    windowMs: number,
    setTimer: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle: unknown) => void = handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
): Hold {
    let held: HeldAction | null = null;
    let timer: unknown = null;

    const take = () => {
        const action = held;
        held = null;
        if (timer !== null) clearTimer(timer);
        timer = null;
        return action;
    };

    const flush = async () => {
        const action = take();
        if (action) await action.commit();
    };

    return {
        async hold(action) {
            // Two applies inside one window: the first is committed rather
            // than replaced. Dropping it would silently cancel a decision
            // the user never undid.
            await flush();
            held = action;
            timer = setTimer(() => { void flush(); }, windowMs);
        },
        flush,
        undo() {
            const action = take();
            if (!action) return false;
            action.undo();
            return true;
        },
        get pending() { return held !== null; },
    };
}
