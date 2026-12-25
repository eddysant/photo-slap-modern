import { useCallback, useEffect, useRef, useState } from 'react';

/** One clip can meet a busy moment, or a GPU process on its way up; two in a row is the machine. */
const MAX_FAILURES = 2;

/**
 * Whether videos are being enlarged: the setting, until the machine turns out
 * not to be up to it. Then videos play as they are, it is said once, and
 * switching the setting off and on tries again.
 */
export function useVideoUpscaling(enabled: boolean, onUnavailable: () => void) {
    const [isAvailable, setIsAvailable] = useState(true);
    const failuresRef = useRef(0);
    const onUnavailableRef = useRef(onUnavailable);
    useEffect(() => { onUnavailableRef.current = onUnavailable; }, [onUnavailable]);

    useEffect(() => {
        if (enabled) return;
        failuresRef.current = 0;
        setIsAvailable(true);
    }, [enabled]);

    const onFailed = useCallback(() => {
        if (++failuresRef.current < MAX_FAILURES) return;
        setIsAvailable(false);
        onUnavailableRef.current();
    }, []);
    const onKeptUp = useCallback(() => { failuresRef.current = 0; }, []);

    return { isOn: enabled && isAvailable, onFailed, onKeptUp };
}
