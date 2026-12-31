import { useEffect, useMemo, useRef, useState } from 'react';
import { lookOfVideo } from '../describe';
import { createLooker, searchedIn } from '../photoLooker';
import { DETECT_SIZE } from '../subject';
import { thingsOfVideo, type FoundThings } from '../things';
import { useModels, type ModelState } from './useModels';
import type { Seen } from '../workers/thingsWorker';

const NOTHING: FoundThings = new Map();
/** The last is for searching by a description (`useDescribed.ts`): fetched with the others, so that it is there when it is asked for. */
const MODELS = ['things', 'looks', 'words'];

/**
 * What is in each photo of the open library (`things.ts`), and in each video
 * if they are looked in, as far as that has got. With it off nothing is loaded
 * and nothing is looked at.
 */
export function useThings(files: MediaFile[], isOn: boolean, withVideos: boolean): { found: FoundThings; progress: number | null; model: ModelState; tryAgain: () => void } | null {
    const { state: model, tryAgain } = useModels(MODELS, isOn);
    const isReady = isOn && model.is === 'ready';
    const [found, setFound] = useState(NOTHING);
    const [progress, setProgress] = useState<number | null>(null);
    const lookerRef = useRef<ReturnType<typeof createLooker<Required<Seen>>> | null>(null);

    useEffect(() => {
        if (!isReady) return;
        const looker = createLooker<Required<Seen>>({
            kinds: ['things', 'look'],
            size: DETECT_SIZE,
            ofVideo: frames => ({ things: thingsOfVideo(frames), look: lookOfVideo(frames) }),
            startWorker: () => new Worker(new URL('../workers/thingsWorker.ts', import.meta.url), { type: 'module' }),
            failed: 'Photos cannot be searched by what is in them:',
            // The looks stay in main's file until the grid is searched by one (`useDescribed.ts`).
            onFound: more => setFound(prev => new Map([...prev, ...[...more].flatMap(([path, { things }]) => (things ? [[path, things] as const] : []))])),
            // Whole percents: more would render the app for every photo.
            onProgress: share => setProgress(share === null ? null : Math.floor(share * 100) / 100),
        });
        lookerRef.current = looker;
        return () => {
            looker.stop();
            lookerRef.current = null;
            setFound(NOTHING);
        };
    }, [isReady, withVideos]);

    useEffect(() => { lookerRef.current?.want(searchedIn(files, withVideos)); }, [files, isReady, withVideos]);

    return useMemo(() => (isOn ? { found, progress, model, tryAgain } : null), [isOn, found, progress, model, tryAgain]);
}
