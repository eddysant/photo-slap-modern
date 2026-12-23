import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ImgHTMLAttributes } from 'react';
import { moveTo, type Move, type SubjectBox } from '../subject';

interface SlidePhotoProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, 'onLoad'> {
    path: string;
    /** This photo's pixels are on the page. Must be stable. */
    onShown: (path: string) => void;
    /** And no longer are: the slide was unmounted. Must be stable. */
    onGone: (path: string) => void;
    /** Move in on this, over `zoomMs`, once the photo is there. */
    zoomTo?: SubjectBox | null;
    zoomMs?: number;
    isZoomPaused?: boolean;
}

/** The photo as it is drawn, and what it is drawn in; layout sizes, so a transform under way does not count. */
function measure(img: HTMLImageElement) {
    const frame = img.closest<HTMLElement>('.slide-frame') ?? img.parentElement!;
    const fit = Math.min(img.offsetWidth / img.naturalWidth, img.offsetHeight / img.naturalHeight);
    return {
        photo: { w: img.naturalWidth * fit, h: img.naturalHeight * fit },
        frame: { w: frame.offsetWidth, h: frame.offsetHeight },
    };
}

/**
 * A slide's photo, which says when it can really be seen, and can move in on
 * its subject.
 *
 * The slide changes when the counter does; its photo arrives when it has
 * been read, decoded and handed over, which for a large HEIC can be seconds
 * later. The slide timer needs the second of those (see
 * `useSlideshowPlayback`), and only the element knows it.
 *
 * Reported per element rather than per slide change, because a slide on its
 * way out can be called back — next, then previous — and its `<img>` is then
 * the same one, which has loaded already and will not say so again.
 */
export function SlidePhoto({
    path, onShown, onGone, zoomTo = null, zoomMs = 0, isZoomPaused = false, className = '', style, ...img
}: SlidePhotoProps) {
    const ref = useRef<HTMLImageElement>(null);
    const [isLoaded, setIsLoaded] = useState(false);
    const [move, setMove] = useState<Move | null>(null);

    // StrictMode runs this twice over one element, and a photo that is ready
    // can load before the first run: said again, or the second run's cleanup
    // is the last word and the slide never plays.
    const loadedPath = useRef<string | null>(null);
    useEffect(() => {
        if (loadedPath.current === path) onShown(path);
        return () => onGone(path);
    }, [path, onShown, onGone]);

    useLayoutEffect(() => {
        const el = ref.current;
        if (!zoomTo || !isLoaded || !el?.naturalWidth || !el.offsetWidth) {
            setMove(null);
            return;
        }
        const { photo, frame } = measure(el);
        const { scale, x, y } = moveTo(zoomTo, photo, frame);
        // In percent of the element, so a window resized mid-zoom stays right.
        setMove({ scale, x: (x / el.offsetWidth) * 100, y: (y / el.offsetHeight) * 100 });
    }, [zoomTo, isLoaded]);

    return (
        <img
            {...img}
            ref={ref}
            onLoad={() => { loadedPath.current = path; setIsLoaded(true); onShown(path); }}
            className={`${className} ${move ? 'subject-zoom' : ''}`}
            style={move ? {
                ...style,
                '--subject-move': `translate(${move.x.toFixed(2)}%, ${move.y.toFixed(2)}%) scale(${move.scale.toFixed(3)})`,
                animationDuration: `${zoomMs}ms`,
                animationPlayState: isZoomPaused ? 'paused' : 'running',
            } as CSSProperties : style}
        />
    );
}
