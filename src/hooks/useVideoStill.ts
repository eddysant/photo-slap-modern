import { useEffect, useState } from 'react';
import { getFileUrl } from '../utils';
import { takeStill } from '../videoFrames';

/** Kept for scrolling back to: 10 to 100KB each. */
const MOST_KEPT = 150;

interface Wanted { key: string; path: string; size: number; at?: number; tell: (still: string | null) => void }

const taken = new Map<string, string | null>();
const waiting: Wanted[] = [];
let isTaking = false;

/** One at a time: a grid of clips asks for forty at once. */
async function takeAll() {
    if (isTaking) return;
    isTaking = true;
    for (let next = waiting.shift(); next; next = waiting.shift()) {
        const { key, path, size, at, tell } = next;
        const still = taken.get(key) ?? await takeStill(path, size, at);
        taken.delete(key);
        taken.set(key, still);
        if (taken.size > MOST_KEPT) taken.delete(taken.keys().next().value!);
        tell(still);
    }
    isTaking = false;
}

/** A frame of a video for an `<img>`, null until there is one; with no path, never. */
export function useVideoStill(path: string | null, size: number, at?: number): string | null {
    const key = path && `${size} ${at ?? ''} ${getFileUrl(path)}`;
    const [shown, setShown] = useState<{ key: string; still: string | null } | null>(null);
    useEffect(() => {
        if (!path || !key) return;
        const known = taken.get(key);
        if (known !== undefined) {
            setShown({ key, still: known });
            return;
        }
        const wanted: Wanted = { key, path, size, at, tell: still => setShown({ key, still }) };
        waiting.push(wanted);
        void takeAll();
        return () => {
            wanted.tell = () => { };
            const i = waiting.indexOf(wanted);
            if (i >= 0) waiting.splice(i, 1);
        };
    }, [key, path, size, at]);
    return shown && shown.key === key ? shown.still : null;
}
