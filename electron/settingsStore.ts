/**
 * The settings store, with writes gathered into one.
 *
 * electron-store rewrites its whole file, synchronously and with an fsync, on
 * every `set` — and this file carries the duplicate review's history and the
 * shuffle history, so it is hundreds of kilobytes to a few megabytes. A
 * preset sets seventeen settings one after another; dragging the volume
 * slider sets one per pixel. Each was its own rewrite of the whole file on
 * the main process, which is also what serves every photo and video byte.
 *
 * Values set within `delayMs` of each other are written together, once. A
 * read sees a value as soon as it is set, written or not. Once the app is
 * quitting, a set is written at once: the renderer's last flushes on the way
 * out must not wait on a timer that will never fire.
 */
export interface BackingStore {
    get(key: string): unknown;
    set(values: Record<string, unknown>): void;
    delete(key: string): void;
}

export function createCoalescedStore(store: BackingStore, delayMs = 250) {
    const pending = new Map<string, unknown>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let closing = false;

    const flush = () => {
        if (timer) clearTimeout(timer);
        timer = null;
        if (pending.size === 0) return;
        const values: Record<string, unknown> = {};
        for (const [key, value] of pending) {
            // electron-store refuses `undefined`; clearing the key is what it means.
            if (value === undefined) store.delete(key);
            else values[key] = value;
        }
        pending.clear();
        if (Object.keys(values).length > 0) store.set(values);
    };

    return {
        get(key: string): unknown {
            return pending.has(key) ? pending.get(key) : store.get(key);
        },
        set(key: string, value: unknown) {
            pending.set(key, value);
            if (closing) flush();
            else timer ??= setTimeout(flush, delayMs);
        },
        flush,
        /** Write what is waiting, and everything from now on at once. */
        close() {
            closing = true;
            flush();
        },
    };
}
