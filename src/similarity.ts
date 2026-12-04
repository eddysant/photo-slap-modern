export function hammingDistance(a: string, b: string, bailAbove = Infinity): number {
    let dist = 0;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i] && ++dist > bailAbove) return dist; // early exit: callers only care whether it is within the threshold
    }
    return dist;
}

/**
 * Which character positions make up each of `parts` slices of a
 * `length`-character hash: every `parts`-th position, so slice 0 is
 * 0, parts, 2·parts… Together they cover every position exactly once.
 */
export function slicePositions(length: number, parts: number): number[][] {
    return Array.from({ length: parts }, (_, s) => {
        const positions: number[] = [];
        for (let c = s; c < length; c += parts) positions.push(c);
        return positions;
    });
}

const HEX = /^[0-9a-f]*$/;

/** Every character a single byte, so a hash packs four characters to a word. */
const fitsInBytes = (s: string) => {
    for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0xff) return false;
    return true;
};

/**
 * Group perceptually-similar images by hash distance, transitively:
 * if A~B and B~C, all three land in one group even when A and C are just
 * over the threshold apart (union-find over all close pairs).
 *
 * **Only plausible pairs are compared.** Comparing every pair is n²/2
 * distances — measured at 65s for 50,000 photos at Normal and 109s at Loose,
 * all of it on the main thread with the window frozen. Instead each hash is
 * cut into `threshold + 1` slices: two hashes that differ in at most
 * `threshold` places cannot differ in every slice (pigeonhole), so any pair
 * within the threshold matches exactly on at least one slice, and only hashes
 * sharing a slice are ever compared. Nothing is approximate: the pairs found
 * are exactly the pairs the full comparison finds, so the groups are
 * identical — `tests/similarity.test.ts` holds this against the brute-force
 * version.
 *
 * Two things decide how fast it is, and both were measured on hashes of a
 * generated 50,000-photo library rather than on random strings, which flatter
 * it badly:
 *  - **A slice is every (t+1)-th character, not a run of neighbours.**
 *    blockhash works a row at a time, so neighbouring characters in a smooth
 *    photo repeat each other, and a slice of neighbours has few distinct
 *    values — crowded buckets. Spread slices share less.
 *  - **Hex hashes are packed eight characters to a word**, one per nibble, so
 *    a distance is eight word operations. Real hashes are all hex; anything
 *    else packs four to a word, one per byte.
 * Together: 6.9s to 1.5s for Loose on those hashes, in a worker either way.
 * A pair sharing several slices may be compared once per slice it shares;
 * skipping the repeats cost more than it saved on every library measured,
 * and a pair already in one group is never compared again.
 */
export function groupSimilar(
    hashes: { path: string; hash: string }[],
    threshold: number,
): string[][] {
    const parent = hashes.map((_, i) => i);
    const find = (i: number): number => {
        while (parent[i] !== i) {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        return i;
    };
    const union = (a: number, b: number) => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
    };

    const length = hashes.length > 0 ? hashes[0].hash.length : 0;
    const t = Math.max(0, Math.floor(threshold));
    const packable = length > 0 && t + 1 <= length
        && hashes.every(h => h.hash.length === length && fitsInBytes(h.hash));

    if (!packable) {
        // Hashes of differing lengths compare by position against the first
        // one's length, which no slicing can mirror; and a threshold as long
        // as the hash puts everything within reach of everything. Neither
        // happens with real hashes (every one is 64 hex characters, and the
        // loosest threshold is 20), so this is the old full comparison.
        for (let i = 0; i < hashes.length; i++) {
            for (let j = i + 1; j < hashes.length; j++) {
                if (find(i) === find(j)) continue;
                if (hammingDistance(hashes[i].hash, hashes[j].hash, threshold) <= threshold) union(i, j);
            }
        }
    } else {
        const hex = hashes.every(h => HEX.test(h.hash));
        const per = hex ? 8 : 4;
        const bits = 32 / per;
        const words = Math.ceil(length / per);
        const packed = new Uint32Array(hashes.length * words);
        hashes.forEach((h, i) => {
            for (let c = 0; c < length; c++) {
                const v = hex ? parseInt(h.hash[c], 16) : h.hash.charCodeAt(c);
                packed[i * words + Math.floor(c / per)] |= v << ((c % per) * bits);
            }
        });
        // How many characters differ, stopping once past the threshold: fold
        // each nibble (or byte) of the XOR down to its lowest bit, then add
        // those bits up with one multiply.
        const distance = hex
            ? (i: number, j: number) => {
                let dist = 0;
                for (let w = 0, a = i * words, b = j * words; w < words; w++, a++, b++) {
                    let x = packed[a] ^ packed[b];
                    if (x === 0) continue;
                    x |= x >>> 2;
                    x |= x >>> 1;
                    dist += Math.imul(x & 0x11111111, 0x11111111) >>> 28;
                    if (dist > t) return dist;
                }
                return dist;
            }
            : (i: number, j: number) => {
                let dist = 0;
                for (let w = 0, a = i * words, b = j * words; w < words; w++, a++, b++) {
                    let x = packed[a] ^ packed[b];
                    if (x === 0) continue;
                    x |= x >>> 4;
                    x |= x >>> 2;
                    x |= x >>> 1;
                    dist += Math.imul(x & 0x01010101, 0x01010101) >>> 24;
                    if (dist > t) return dist;
                }
                return dist;
            };

        for (const positions of slicePositions(length, t + 1)) {
            const buckets = new Map<string, number[]>();
            hashes.forEach(({ hash }, i) => {
                let key = '';
                for (const c of positions) key += hash[c];
                const bucket = buckets.get(key);
                if (bucket) bucket.push(i);
                else buckets.set(key, [i]);
            });
            for (const bucket of buckets.values()) {
                for (let x = 0; x < bucket.length; x++) {
                    const i = bucket[x];
                    for (let y = x + 1; y < bucket.length; y++) {
                        const j = bucket[y];
                        if (find(i) === find(j)) continue; // already one group: a distance adds nothing
                        if (distance(i, j) <= t) union(i, j);
                    }
                }
            }
        }
    }

    // Roots are always a group's lowest index, so walking in input order
    // lists groups by their first file and each group's files in input order
    // — the order the review relies on (its first file is the one offered).
    const groups = new Map<number, string[]>();
    hashes.forEach((h, i) => {
        const root = find(i);
        if (!groups.has(root)) groups.set(root, []);
        groups.get(root)!.push(h.path);
    });

    return [...groups.values()].filter(g => g.length > 1);
}
