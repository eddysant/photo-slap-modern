/**
 * A write that is asked for often and needed only now and then.
 *
 * The first request starts the clock and later ones ride along: the write
 * lands `delayMs` after the first change it has not yet saved, however many
 * more arrive meanwhile. A debounce — each request pushing the write back —
 * is the wrong shape for anything fed by the slideshow: a slide every 3s
 * against a 5s debounce meant the shuffle history was never written while
 * the show ran, only on a clean quit, so a photo frame that lost power
 * started its cycle again.
 *
 * `flush` writes now if anything is waiting (quit, unmount); `cancel` drops
 * what is waiting.
 */
export interface DelayedWrite {
    request(): void;
    flush(): void;
    cancel(): void;
    readonly pending: boolean;
}

export function createDelayedWrite(write: () => void, delayMs: number): DelayedWrite {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stop = () => {
        if (timer) clearTimeout(timer);
        timer = null;
    };
    return {
        request() {
            if (timer) return;
            timer = setTimeout(() => { timer = null; write(); }, delayMs);
        },
        flush() {
            if (!timer) return;
            stop();
            write();
        },
        cancel: stop,
        get pending() { return timer !== null; },
    };
}
