import type { Share } from '../photoMatch';
import { linksIn, type Link } from '../similarity';

// Finds which photos are the same picture, off the main thread: for a large
// library it is a good few seconds of work, shared between several of these
// (`findSimilar.ts`).

export interface GroupRequest {
    /** Fingerprints, in scan order. */
    prints: string[];
    /** The loosest level of the slider that may be asked about. */
    loosest: number;
    share: Share;
}

export type GroupMessage =
    /** 0 to 1. */
    | { type: 'progress'; done: number }
    /** Between places in `prints`. */
    | { type: 'links'; links: Link[] };

const post = (message: GroupMessage) =>
    (self as unknown as { postMessage(m: GroupMessage): void }).postMessage(message);

self.onmessage = (e: MessageEvent<GroupRequest>) => {
    const { prints, loosest, share } = e.data;
    post({ type: 'links', links: linksIn(prints, loosest, share, done => post({ type: 'progress', done })) });
};
