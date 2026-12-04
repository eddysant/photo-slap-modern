import { groupSimilar } from '../similarity';

// The similarity grouping, off the main thread. Even bucketed it is about a
// second for 50,000 photos at the loosest setting, and more when much of a
// library hashes alike (dark or blank frames all land in the same buckets) —
// long enough to freeze the window mid-scan if it ran in the page.

export interface GroupRequest {
    hashes: { path: string; hash: string }[];
    threshold: number;
}

export interface GroupResult {
    groups: string[][];
}

self.onmessage = (e: MessageEvent<GroupRequest>) => {
    const groups = groupSimilar(e.data.hashes, e.data.threshold);
    (self as unknown as { postMessage(m: GroupResult): void }).postMessage({ groups });
};
