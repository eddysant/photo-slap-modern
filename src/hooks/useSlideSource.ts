import { useEffect, useState } from 'react';
import { MAX_SLIDE_DIM, getDisplayUrl, sameBox, slideDisplayBox, type SlideBox } from '../utils';

/**
 * How big a slide should be fetched. A slide is never fetched larger than the window can show, which
 * on a 1080p photo frame is a quarter of the pixels the old fixed 4096 cost,
 * in the decoded bitmap and again in the GPU texture. The same object until
 * the size changes.
 */
export function useSlideBox(): SlideBox {
    const [box, setBox] = useState(() => slideDisplayBox());

    // A window moved to a bigger display, or made fullscreen, needs more
    // pixels than it did; the bucket keeps this from firing on every frame
    // of a drag-resize.
    useEffect(() => {
        // Same buckets, same object: the preloader keys its effect on this.
        const onResize = () => setBox(prev => {
            const next = slideDisplayBox();
            return sameBox(prev, next) ? prev : next;
        });
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, []);

    return box;
}

/**
 * The URL to paint for the slide on screen: the variant that fits the window,
 * or something better once there is something better. Zooming is the one
 * thing that can show more detail than the window holds, so it upgrades to
 * the full-size variant — decoded first and swapped in only once it is ready,
 * because setting `src` on a visible `<img>` blanks it until the new bitmap
 * arrives. The upgrade is dropped on the next slide, which is what releases
 * the larger texture again.
 *
 * `enlarged` is a small photo's enlarged copy once there is one
 * (`useUpscaled`). One that is there when the slide lands is shown from the
 * start; one that arrives later is swapped in the same way as the zoom's.
 */
export function useSlideSource(
    path: string | null, type: string | undefined, isZoomed: boolean, dim: SlideBox, enlarged: string | null = null,
): string | null {
    // Remembered with the photo it is of. Cleared by an effect on the next
    // slide, it was still in place for that slide's first render, which then
    // asked for the previous photo's full-size variant.
    const [upgraded, setUpgraded] = useState<{ path: string; url: string } | null>(null);

    // The enlarged copy it landed with, and the one swapped in since.
    const [swapped, setSwapped] = useState<{ path: string; url: string } | null>(null);
    const [atStart, setAtStart] = useState({ path, enlarged });
    if (atStart.path !== path) setAtStart({ path, enlarged });

    useEffect(() => {
        if (!enlarged || !path) return;
        let cancelled = false;
        const img = new Image();
        img.src = enlarged;
        img.decode()
            .then(() => { if (!cancelled) setSwapped({ path, url: enlarged }); })
            .catch(() => { /* leave the photo as it is */ });
        return () => { cancelled = true; };
    }, [enlarged, path]);

    useEffect(() => {
        if (enlarged) return; // it is as good as this photo gets
        if (!isZoomed || !path || type !== 'image' || Math.max(dim.w, dim.h) >= MAX_SLIDE_DIM) return;
        const url = getDisplayUrl(path, MAX_SLIDE_DIM);
        if (url === getDisplayUrl(path, dim)) return; // not a scalable image
        let cancelled = false;
        const img = new Image();
        img.src = url;
        img.decode()
            .then(() => { if (!cancelled) setUpgraded({ path, url }); })
            .catch(() => { /* leave the window-sized variant in place */ });
        return () => { cancelled = true; };
    }, [isZoomed, path, type, dim, enlarged]);

    // A new slide starts from the window-sized variant again, which is also
    // what releases the larger texture.
    useEffect(() => { setUpgraded(null); setSwapped(null); }, [path]);

    if (path === null) return null;
    const copy = enlarged === null ? null
        : swapped?.path === path ? swapped.url
        : atStart.path === path ? atStart.enlarged : enlarged;
    return copy ?? (upgraded?.path === path ? upgraded.url : getDisplayUrl(path, dim));
}
