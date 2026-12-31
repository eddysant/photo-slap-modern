import { useEffect, useRef, useState } from 'react';
import { toDescribe } from '../describe';
import { sendLooks, startDescriber } from '../describePhotos';
import { getFileUrl } from '../utils';
import type { DescribeMessage, DescribeRequest } from '../workers/describeWorker';

/** Between the last key and the search. */
export const SEARCH_AFTER_MS = 350;

/**
 * The photos a description fits, and the videos when they are looked in, likeliest first; null when the search is not
 * one, or is not answered yet. The words' model is loaded by the first
 * description and goes when the grid does.
 *
 * `isLooking` is whether photos are still being looked at for the first time.
 */
export function useDescribed(query: string, files: readonly MediaFile[], isOn: boolean, withVideos: boolean, isLooking: boolean): { paths: readonly string[] | null; isSearching: boolean } {
    const [answer, setAnswer] = useState<DescribeMessage | null>(null);
    const wanted = isOn ? toDescribe(query) : null;
    const workerRef = useRef<Worker | null>(null);
    /** The photos whose looks the worker has, as they were then. */
    const sentRef = useRef(new Map<string, string>());

    useEffect(() => () => {
        workerRef.current?.terminate();
        workerRef.current = null;
        sentRef.current = new Map();
    }, []);

    useEffect(() => {
        if (wanted === null) return;
        let isStale = false;
        const search = async () => {
            if (!workerRef.current) {
                const worker = startDescriber();
                worker.onmessage = (e: MessageEvent<DescribeMessage>) => setAnswer(e.data);
                worker.onerror = e => {
                    console.error('Photos cannot be searched by description:', e.message);
                    setAnswer({ query: wanted, paths: [] });
                };
                workerRef.current = worker;
            }
            const sent = sentRef.current;
            const missing = files.filter(f => (f.type === 'image' || withVideos) && sent.get(f.path) !== getFileUrl(f.path)).map(f => f.path);
            await sendLooks(() => workerRef.current, missing, () => isStale, path => sent.set(path, getFileUrl(path)));
            if (!isStale) workerRef.current?.postMessage({ looks: [], query: wanted } satisfies DescribeRequest);
        };
        const timer = setTimeout(() => void search(), SEARCH_AFTER_MS);
        return () => {
            isStale = true;
            clearTimeout(timer);
        };
    }, [wanted, files, withVideos, isLooking]);

    const isAnswered = wanted !== null && answer?.query === wanted;
    return { paths: isAnswered ? answer.paths : null, isSearching: wanted !== null && !isAnswered };
}
