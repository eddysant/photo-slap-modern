import { isScalableImage } from './formats';
import { mediaVersion } from './mediaVersions';

/**
 * Build a media:// URL for a local file. The main process serves these via a
 * custom protocol that only allows files inside user-opened directories
 * (and turns HEIC and TIFF into JPEG). The "local" host is a required placeholder —
 * standard-scheme URLs must have a host or the first path segment would be
 * swallowed (and lowercased) as one.
 *
 * A file edited while the app has it open gets its version in the URL
 * (mediaVersions.ts); main ignores it.
 */
export function getFileUrl(filePath: string, version = mediaVersion(filePath)): string {
    return version ? `${plainUrl(filePath)}?v=${encodeURIComponent(version)}` : plainUrl(filePath);
}

function plainUrl(filePath: string): string {
    const normalized = filePath.replace(/\\/g, '/');
    const encoded = normalized.split('/').map(encodeURIComponent).join('/');
    return `media://local${encoded.startsWith('/') ? '' : '/'}${encoded}`;
}

/**
 * media:// URL for a display-sized variant of an image (longest side capped
 * at maxDim, downscaled and cached by the main process). Full-resolution
 * camera photos are enormous GPU textures — several alive at once during a
 * slide transition causes texture thrash and visible artifacts, so the
 * slideshow never paints originals. Non-scalable files (videos, GIFs, BMPs) get
 * their plain URL.
 */
export function getDisplayUrl(
    filePath: string, size: number | SlideBox = MAX_SLIDE_DIM, version = mediaVersion(filePath),
): string {
    if (!isScalableImage(filePath)) return getFileUrl(filePath, version);
    const sized = typeof size === 'number'
        ? `${plainUrl(filePath)}?w=${size}`
        : `${plainUrl(filePath)}?w=${Math.max(size.w, size.h)}&box=${size.w}x${size.h}`;
    return version ? `${sized}&v=${encodeURIComponent(version)}` : sized;
}

/** A model that was fetched rather than shipped (`electron/modelStore.ts`). */
export const modelUrl = (name: string) => `media://model/${name}`;

/** A variant to look at once, for a scan of the whole library: main does not keep it. */
export function getPassingUrl(filePath: string, dim: number): string {
    const url = getDisplayUrl(filePath, dim);
    return `${url}${url.includes('?') ? '&' : '?'}keep=no`;
}

/**
 * The enlarged copy of a small photo (`hooks/useUpscaled.ts`), `dim` on its
 * longest side. If main no longer has it, this is the photo as it is.
 */
export function getUpscaledUrl(filePath: string, dim: number): string {
    return `${getDisplayUrl(filePath)}&up=${dim}`;
}

/** Whether that is what this URL paints. */
export const isUpscaledUrl = (url: string | null) => url?.includes('&up=') ?? false;

/** Upper bound on any slide variant, and the size a zoomed slide upgrades to. */
export const MAX_SLIDE_DIM = 4096;
const MIN_SLIDE_DIM = 1024;
/** Variants are bucketed so a window resize doesn't re-derive on every pixel. */
const SLIDE_DIM_BUCKET = 512;

/**
 * The longest side a slide actually needs, in device pixels.
 *
 * A fixed 4096 was four times too wide for the 1080p panel a photo frame
 * usually hangs on, and the renderer paid for every one of those pixels:
 * the decoded bitmap, the GPU texture, and both again for the slide being
 * transitioned away from. The image is letterboxed, so the longest window
 * side is the most of it that can ever be shown — anything beyond that is
 * resolution nobody can see. Zooming is the exception, and upgrades to
 * `MAX_SLIDE_DIM` on demand.
 */
export function slideDisplayDim(
    width = window.innerWidth,
    height = window.innerHeight,
    dpr = window.devicePixelRatio || 1,
): number {
    const box = slideDisplayBox(width, height, dpr);
    return Math.max(box.w, box.h);
}

/**
 * The window a slide is fitted into, in device pixels, each side bucketed —
 * what the slideshow actually asks for. Sent alongside `?w=` (its longest
 * side, `slideDisplayDim`) so main can size the variant to the photo's own
 * shape inside it (`electron/displayFit.ts`): a portrait photo on a
 * landscape screen fills the height, and needs a fraction of the width.
 */
export interface SlideBox { w: number; h: number }

export function slideDisplayBox(
    width = window.innerWidth,
    height = window.innerHeight,
    dpr = window.devicePixelRatio || 1,
): SlideBox {
    const side = (n: number) => Math.min(MAX_SLIDE_DIM, Math.ceil((n * dpr) / SLIDE_DIM_BUCKET) * SLIDE_DIM_BUCKET);
    const w = side(width);
    const h = side(height);
    // The floor is on the longest side, so a tiny window still has
    // something to zoom into.
    return w >= h ? { w: Math.max(MIN_SLIDE_DIM, w), h } : { w, h: Math.max(MIN_SLIDE_DIM, h) };
}

export function sameBox(a: SlideBox, b: SlideBox): boolean {
    return a.w === b.w && a.h === b.h;
}

export function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unit = '';
    for (const u of units) {
        value /= 1024;
        unit = u;
        if (value < 1024) break;
    }
    return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

const MIN_THUMB_DIM = 128;
const MAX_THUMB_DIM = 512;
const THUMB_DIM_BUCKET = 128;

/**
 * The longest side a grid thumbnail needs, for a cell of `cellSize` CSS
 * pixels. A fixed 512 was most of a megabyte of decoded bitmap per cell,
 * and the grid keeps roughly fifty of them mounted; cells are rarely more
 * than 250px, so most of those pixels were never shown. Bucketed, so
 * dragging the window wider doesn't re-derive every visible thumbnail.
 */
export function thumbDisplayDim(cellSize: number, dpr = window.devicePixelRatio || 1): number {
    const needed = cellSize * dpr;
    const bucketed = Math.ceil(needed / THUMB_DIM_BUCKET) * THUMB_DIM_BUCKET;
    return Math.min(MAX_THUMB_DIM, Math.max(MIN_THUMB_DIM, bucketed));
}
