import type { Closeness, Share } from '../photoMatch';
import { pairsIn } from '../similarity';

// Finds which photos are the same picture, off the main thread: for a large
// library it is a good few seconds of work, shared between several of these
// (`findSimilar.ts`).

export interface GroupRequest {
    /** Fingerprints, in scan order. */
    prints: string[];
    closeness: Closeness;
    share: Share;
}

export type GroupMessage =
    /** 0 to 1. */
    | { type: 'progress'; done: number }
    /** Places in `prints`. */
    | { type: 'pairs'; pairs: [number, number][] };

const post = (message: GroupMessage) =>
    (self as unknown as { postMessage(m: GroupMessage): void }).postMessage(message);

self.onmessage = (e: MessageEvent<GroupRequest>) => {
    const { prints, closeness, share } = e.data;
    post({ type: 'pairs', pairs: pairsIn(prints, closeness, share, done => post({ type: 'progress', done })) });
};
