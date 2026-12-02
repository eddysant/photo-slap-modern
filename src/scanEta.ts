/**
 * How long a similar-photo scan has left, in words.
 *
 * A first Normal scan of a 50,000-photo library hashes every photo, and the
 * bar alone cannot say whether that is a coffee or an evening. The rate is
 * the plain average so far — hashing speed is steady enough within one scan
 * that anything cleverer would only add noise — and nothing is promised until
 * there is enough of it to mean something.
 */

/** Below these, an estimate is a guess wearing a number. */
const MIN_ELAPSED_MS = 3000;
const MIN_DONE = 10;

export interface ScanEta {
    /** Files per second so far, or null before there is enough to say. */
    rate: number | null;
    /** Milliseconds left at that rate, or null. */
    remainingMs: number | null;
    /** The line shown under the bar. */
    label: string;
}

export function formatRemaining(ms: number): string {
    const minutes = Math.round(ms / 60_000);
    if (ms < 60_000) return 'less than a minute left';
    if (minutes < 60) return `about ${minutes} min left`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest === 0 ? `about ${hours} h left` : `about ${hours} h ${rest} min left`;
}

export function scanEta(done: number, total: number, elapsedMs: number): ScanEta {
    const counts = `${done.toLocaleString('en-US')} / ${total.toLocaleString('en-US')}`;
    if (total <= 0 || done >= total) return { rate: null, remainingMs: null, label: counts };
    if (elapsedMs < MIN_ELAPSED_MS || done < MIN_DONE) {
        return { rate: null, remainingMs: null, label: `${counts} · working out how long…` };
    }
    const rate = done / (elapsedMs / 1000);
    const remainingMs = ((total - done) / rate) * 1000;
    const shownRate = rate >= 10 ? Math.round(rate).toLocaleString('en-US') : rate.toFixed(1);
    return { rate, remainingMs, label: `${counts} · ${shownRate} files/s · ${formatRemaining(remainingMs)}` };
}
