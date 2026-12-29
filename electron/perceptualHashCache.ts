import { isFingerprint } from '../src/photoMatch'
import { lookupNotes, storeNotes } from './photoNotes'
import type { StampedCache } from './stampedCache'

/**
 * Fingerprints a duplicate scan has already made ("hashes", below: that is
 * what they used to be).
 *
 * The duplicate history stops a re-scan from *asking* about pairs that have
 * been answered, but finding the pairs still meant hashing the whole library
 * again: a fetch, a decode and a canvas read per photo, and for a video a
 * seek and a frame grab on the main thread (measured later at ~30-60ms). The
 * second scan of a library did all of that to rediscover what the first one
 * knew.
 *
 * The renderer does the hashing, so this is two questions asked across the
 * IPC boundary: *which of these do you already have*, and *here are some
 * more*. The stamp travels with them. It is taken when the scan starts and
 * handed back with each hash, rather than read again when the hash is
 * stored: a file edited while it was being hashed then carries the stamp of
 * the file as it was, the next scan sees a mismatch, and it is hashed again.
 * Stat it at store time and the new stamp would vouch for the old pixels.
 */

/**
 * Bump when what is kept changes — the 256px variant an image is read from,
 * the frame a video is sampled at, the fingerprint (`src/photoMatch.ts`) — so
 * ones the current code would not have made are not compared with ones it did.
 */
export const HASH_CACHE_VERSION = 2;
/**
 * A fingerprint is half a kilobyte, so 50,000 of them are a 30MB file, and a
 * scan adds to it all the way through.
 */
export const HASH_CACHE_FLUSH_MS = 15_000;

export const lookupHashes = lookupNotes<string>;

/** Returns how many were kept; anything malformed is dropped rather than stored. */
export function storeHashes(entries: unknown, cache: StampedCache<string>, isAllowed: (p: string) => boolean): number {
    if (!Array.isArray(entries)) return 0;
    return storeNotes(entries.map(e => e && { ...e, value: e.hash }), cache, isFingerprint, isAllowed);
}
