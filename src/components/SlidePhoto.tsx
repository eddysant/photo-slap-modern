import { useEffect, type ImgHTMLAttributes } from 'react';

interface SlidePhotoProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, 'onLoad'> {
    path: string;
    /** This photo's pixels are on the page. Must be stable. */
    onShown: (path: string) => void;
    /** And no longer are: the slide was unmounted. Must be stable. */
    onGone: (path: string) => void;
}

/**
 * A slide's photo, which says when it can really be seen.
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
export function SlidePhoto({ path, onShown, onGone, ...img }: SlidePhotoProps) {
    useEffect(() => () => onGone(path), [path, onGone]);
    return <img {...img} onLoad={() => onShown(path)} />;
}
