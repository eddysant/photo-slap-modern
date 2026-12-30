import { useCallback, useState } from 'react';

const NONE: ReadonlySet<string> = new Set();

/**
 * Which slides' photos are on the page with their pixels, as `SlidePhoto`
 * reports them, or which videos' enlarged pictures, as `VideoUpscaler` does.
 * By path, because during a transition the slide before is there too.
 */
export function useShownPhotos() {
    const [shown, setShown] = useState(NONE);
    const onShown = useCallback((path: string) => {
        setShown(prev => (prev.has(path) ? prev : new Set(prev).add(path)));
    }, []);
    const onGone = useCallback((path: string) => {
        setShown(prev => (prev.has(path) ? new Set([...prev].filter(p => p !== path)) : prev));
    }, []);
    return { shown, onShown, onGone };
}
