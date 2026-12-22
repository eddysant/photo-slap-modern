/**
 * What moved the slideshow, kept long enough to explain a slide skipped.
 *
 * A report of "a photo for a moment, then another, and the counter went up
 * by two" means something asked for the next slide twice, and the app has
 * several things that can: the slide timer, a video ending, a video that will
 * not play, the keyboard, the menu (which the phone remote shares), the
 * buttons, culling. None of it could be made to happen away from the user's
 * own Mac, so this records the asking and the moving, and writes them to the
 * app's log when something looks wrong.
 *
 * Kept in memory and written only on an anomaly, because a frame showing a
 * slide every few seconds for weeks would otherwise fill the log with
 * nothing. Nothing personal goes in: positions, counts, kinds and causes,
 * never a name — the main process checks that again before writing.
 */

export const TRACE_CAUSES = [
    'timer', 'video-ended', 'video-error', 'video-stall', 'image-stall', 'key', 'menu', 'button',
    'culling', 'grid', 'image-skip',
] as const;
export type TraceCause = typeof TRACE_CAUSES[number];
export type TraceDirection = 'next' | 'prev' | 'jump' | 'skip';

export const TRACE_REASONS = ['double-request', 'quick-change', 'odd-step'] as const;
export type TraceReason = typeof TRACE_REASONS[number];

export interface TraceEntry {
    /** ms since the trace began */
    at: number;
    kind: 'request' | 'change';
    cause?: TraceCause;
    dir?: TraceDirection;
    from?: number;
    to?: number;
    total?: number;
    media?: 'image' | 'video';
    playing?: boolean;
    transition?: string;
    /** the list changed under the same photo — a re-sort or an arrival, not a move */
    samePhoto?: boolean;
}

export interface SlideChange {
    from: number;
    to: number;
    total: number;
    media: 'image' | 'video';
    playing: boolean;
    transition: string;
    samePhoto: boolean;
}

export interface TraceOptions {
    write: (payload: { reason: TraceReason; entries: TraceEntry[] }) => void;
    now?: () => number;
    keep?: number;
    /** two requests, or a photo replaced, within this many ms is suspicious */
    windowMs?: number;
    /** after a write, how long to wait for what follows before writing it */
    settleMs?: number;
    /** at most one write per this many ms, so held-down keys cannot flood the log */
    quietMs?: number;
    schedule?: (fn: () => void, ms: number) => void;
}

/** Steps a single move can legitimately make: forward, back, or a wrap of either. */
const isOneStep = (from: number, to: number, total: number) => {
    if (total < 1) return true;
    const step = ((to - from) % total + total) % total;
    return step === 1 || step === total - 1 || step === 0;
};

export function createSlideTrace({
    write, now = Date.now, keep = 40, windowMs = 1500, settleMs = 2000, quietMs = 30_000,
    schedule = (fn, ms) => { setTimeout(fn, ms); },
}: TraceOptions) {
    const start = now();
    const entries: TraceEntry[] = [];
    let lastRequest: TraceEntry | null = null;
    let lastMove: TraceEntry | null = null;
    let pending: TraceReason | null = null;
    let lastWrite = -Infinity;

    const push = (e: TraceEntry) => {
        entries.push(e);
        if (entries.length > keep) entries.shift();
    };

    const flag = (reason: TraceReason) => {
        if (pending || now() - lastWrite < quietMs) return;
        pending = reason;
        // Wait a moment so the log also shows what the second request did.
        schedule(() => {
            const r = pending!;
            pending = null;
            lastWrite = now();
            write({ reason: r, entries: entries.slice() });
        }, settleMs);
    };

    return {
        request(cause: TraceCause, dir: TraceDirection) {
            const e: TraceEntry = { at: now() - start, kind: 'request', cause, dir };
            const prev = lastRequest;
            lastRequest = e;
            push(e);
            if (prev && dir !== 'jump' && prev.dir !== 'jump' && e.at - prev.at < windowMs
                && !(cause === 'key' && prev.cause === 'key') && !(cause === 'button' && prev.cause === 'button')) {
                // Someone pressing the arrow twice quickly is not a bug.
                flag('double-request');
            }
        },
        change(c: SlideChange) {
            const e: TraceEntry = { at: now() - start, kind: 'change', ...c };
            push(e);
            if (c.samePhoto) return;
            const prev = lastMove;
            lastMove = e;
            const byHand = lastRequest && e.at - lastRequest.at < windowMs
                && (lastRequest.cause === 'key' || lastRequest.cause === 'button' || lastRequest.dir === 'jump');
            if (byHand) return;
            if (prev && e.at - prev.at < windowMs) flag('quick-change');
            else if (!isOneStep(c.from, c.to, c.total)) flag('odd-step');
        },
        /** for tests */
        entries: () => entries.slice(),
    };
}

/**
 * The main process's check of what the renderer sends, before it reaches the
 * log: only known keys, only numbers, booleans and known words. Anything else
 * is dropped rather than written.
 */
export function sanitizeTrace(payload: unknown): { reason: TraceReason; entries: TraceEntry[] } | null {
    if (!payload || typeof payload !== 'object') return null;
    const { reason, entries } = payload as { reason?: unknown; entries?: unknown };
    if (!TRACE_REASONS.includes(reason as TraceReason) || !Array.isArray(entries)) return null;
    const word = <T extends string>(v: unknown, allowed: readonly T[]) => (allowed.includes(v as T) ? v as T : undefined);
    const int = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 1e9 ? v as number : undefined);
    const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined);
    const out: TraceEntry[] = [];
    for (const raw of entries.slice(-60)) {
        if (!raw || typeof raw !== 'object') continue;
        const r = raw as Record<string, unknown>;
        const kind = word(r.kind, ['request', 'change'] as const);
        const at = int(r.at);
        if (!kind || at === undefined) continue;
        const e: TraceEntry = { at, kind };
        const set = <K extends keyof TraceEntry>(k: K, v: TraceEntry[K] | undefined) => { if (v !== undefined) e[k] = v; };
        set('cause', word(r.cause, TRACE_CAUSES));
        set('dir', word(r.dir, ['next', 'prev', 'jump', 'skip'] as const));
        set('from', int(r.from));
        set('to', int(r.to));
        set('total', int(r.total));
        set('media', word(r.media, ['image', 'video'] as const));
        set('playing', bool(r.playing));
        set('transition', typeof r.transition === 'string' && /^[a-zA-Z]{1,16}$/.test(r.transition) ? r.transition : undefined);
        set('samePhoto', bool(r.samePhoto));
        out.push(e);
    }
    return { reason: reason as TraceReason, entries: out };
}
