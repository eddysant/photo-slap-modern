/**
 * How large a slide variant really needs to be, once the photo's own shape
 * is known.
 *
 * The renderer asks for `?w=` the window's longest side, because that is the
 * most of a letterboxed photo that can ever show. But a photo is fitted into
 * the window, not stretched along its longest side: on a 16:10 screen a 4:3
 * landscape is limited by the height, and a portrait phone photo is limited
 * by it much more. Asking by the longest side alone fetched, decoded and
 * uploaded to the GPU up to three times the pixels anyone could see. The
 * renderer also sends the window's box (`&box=WxH`, device pixels), and this
 * works out the longest side the photo takes up inside it.
 */

/** Variants stay on the renderer's 512 buckets, so the disk cache is shared. */
const BUCKET = 512;
const MIN_DIM = 1024;
/** Nothing real is bigger than this; a larger box is a malformed request. */
const MAX_BOX_SIDE = 16384;

export interface DisplayBox { w: number; h: number }

export interface PhotoShape {
    /** As displayed, after EXIF orientation. */
    w: number;
    h: number;
    /**
     * Whether `w`/`h` are known to be the way round it is displayed. A HEIC's
     * rotation lives in an `irot` property the header reader does not apply,
     * so its sides are taken in whichever order needs more.
     */
    orientationKnown: boolean;
}

export function parseBox(value: string | null): DisplayBox | null {
    const m = value ? /^(\d{1,5})x(\d{1,5})$/.exec(value) : null;
    if (!m) return null;
    const w = Number(m[1]);
    const h = Number(m[2]);
    if (w < 1 || h < 1 || w > MAX_BOX_SIDE || h > MAX_BOX_SIDE) return null;
    return { w, h };
}

/** The longest side of `photo` when fitted inside `box`, never enlarged. */
function fittedLongest(pw: number, ph: number, box: DisplayBox): number {
    const scale = Math.min(1, box.w / pw, box.h / ph);
    return Math.max(pw, ph) * scale;
}

/**
 * The `maxDim` to derive at. Never more than was asked for, so an old URL or
 * a shape that cannot be read behaves exactly as before.
 */
export function fittedDim(requested: number, box: DisplayBox | null, photo: PhotoShape | null): number {
    if (!box || !photo || photo.w < 1 || photo.h < 1) return requested;
    const needed = photo.orientationKnown
        ? fittedLongest(photo.w, photo.h, box)
        : Math.max(fittedLongest(photo.w, photo.h, box), fittedLongest(photo.h, photo.w, box));
    const bucketed = Math.max(MIN_DIM, Math.ceil(needed / BUCKET) * BUCKET);
    return Math.min(requested, bucketed);
}
