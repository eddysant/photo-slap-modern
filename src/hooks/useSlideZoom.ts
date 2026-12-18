import { useCallback, useState } from 'react';

/**
 * Whether the slide on screen is zoomed in.
 *
 * Held as *which photo* is zoomed rather than a bare flag. Every slide has a
 * ZoomPan of its own (it lives inside the keyed slide wrapper), so moving on
 * throws the zoomed one away and mounts a fresh one at 1x; the old one never
 * got to say it had stopped, and a flag stayed true for the rest of the
 * session — every later slide then fetched the full-size 4096 variant the zoom
 * upgrade exists for, and Ken Burns stayed paused. Answering "is *this* photo
 * zoomed" cannot carry over to the next one, whatever order the reports
 * arrive in.
 */
export function useSlideZoom(path: string | null) {
    const [zoomedPath, setZoomedPath] = useState<string | null>(null);
    // A report about a photo that is no longer the zoomed one changes nothing:
    // a slide leaving (or a slide transition's outgoing copy) must not clear a
    // zoom made on the photo that replaced it.
    const onZoomChange = useCallback((zoomed: boolean, key: string) => {
        setZoomedPath(prev => (zoomed ? key : prev === key ? null : prev));
    }, []);
    return { isZoomed: path !== null && zoomedPath === path, onZoomChange };
}
