import { useEffect, useState } from 'react';
import { createDelayedWrite } from '../delayedWrite';

/**
 * Where each folder set was left off, for Resume and for reopening at launch.
 *
 * Held in memory and written at most once a minute. It used to be written
 * 500ms after every slide change, and the settings store rewrites its whole
 * file on every write — with the duplicate review's history and the shuffle
 * history in it, that file is hundreds of kilobytes to a few megabytes,
 * rewritten every three seconds by a show that runs for weeks: tens of
 * gigabytes a day written to the Mac's own disk, to keep a number nobody
 * reads until the next launch. A minute is the most a power cut can cost.
 */
export const RESUME_WRITE_DELAY_MS = 60_000;

const STORE_KEY = 'resumePositions';

export interface ResumePositions {
    record(key: string, index: number): void;
    positionFor(key: string): Promise<number | undefined>;
    flush(): void;
}

export function createResumePositions(delayMs = RESUME_WRITE_DELAY_MS): ResumePositions {
    let positions: Record<string, number> = {};
    const loaded = window.api.getStore(STORE_KEY)
        .then(saved => {
            if (saved && typeof saved === 'object') {
                // Anything recorded before the load finished is newer than what was saved.
                positions = { ...(saved as Record<string, number>), ...positions };
            }
        })
        .catch(() => { /* nothing saved, or unreadable: start empty */ });
    const writer = createDelayedWrite(() => window.api.setStore(STORE_KEY, positions), delayMs);
    return {
        record(key, index) {
            if (positions[key] === index) return;
            positions = { ...positions, [key]: index };
            // A write before the load lands would replace every other folder
            // set's position with this one alone.
            void loaded.then(() => writer.request());
        },
        async positionFor(key) {
            await loaded;
            return positions[key];
        },
        flush: () => writer.flush(),
    };
}

export function useResumePositions(): ResumePositions {
    const [positions] = useState(createResumePositions);
    useEffect(() => {
        const flush = () => positions.flush();
        window.addEventListener('beforeunload', flush);
        return () => {
            window.removeEventListener('beforeunload', flush);
            flush();
        };
    }, [positions]);
    return positions;
}
