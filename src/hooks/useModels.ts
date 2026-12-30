import { useCallback, useEffect, useState } from 'react';

export type ModelState = { is: 'fetching'; share: number } | { is: 'ready' } | { is: 'failed'; reason?: string };

const WAITING: ModelState = { is: 'fetching', share: 0 };

/**
 * Sees to it that these models are here (`electron/modelStore.ts`), fetching
 * the ones that are not. `names` is a list that does not change.
 */
export function useModels(names: readonly string[], isOn: boolean): { state: ModelState; tryAgain: () => void } {
    const [state, setState] = useState<ModelState>(WAITING);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        setState(WAITING);
        if (!isOn) return;
        let isGone = false;
        // An install without a connection takes it up when there is one.
        const again = () => setAttempt(n => n + 1);
        let isWaiting = false;
        let isSettled = false;
        const got = new Map<string, number>();
        const tell = (name: string, share: number) => {
            got.set(name, share);
            // Word of how far it is can come after word that it is done.
            if (!isGone && !isSettled) setState({ is: 'fetching', share: [...got.values()].reduce((a, b) => a + b, 0) / names.length });
        };
        const stopHearing = window.api.onModelProgress(p => { if (names.includes(p.name)) tell(p.name, p.share); });
        void (async () => {
            for (const name of names) {
                const answer = await window.api.ensureModel(name).catch(() => ({ ok: false, reason: undefined }));
                if (isGone) return;
                if (!answer.ok) {
                    isWaiting = isSettled = true;
                    window.addEventListener('online', again);
                    return setState({ is: 'failed', reason: answer.reason });
                }
                tell(name, 1);
            }
            isSettled = true;
            setState({ is: 'ready' });
        })();
        return () => {
            isGone = true;
            stopHearing();
            if (isWaiting) window.removeEventListener('online', again);
        };
    }, [names, isOn, attempt]);

    return { state, tryAgain: useCallback(() => setAttempt(n => n + 1), []) };
}
