import { getFileUrl } from './utils';
import { isFlatFrame, lookPoints, samplePoints } from './videoSample';

/**
 * Pictures out of a video, by way of a `<video>` that is never on the page:
 * Chromium decodes video nowhere else. One of these is a few dozen megabytes
 * while it is open, so there is one at a time and it is always closed.
 *
 * Where Chromium has no GPU at all it never gives back the memory of a frame
 * it has converted, whichever way it is asked for one: 4MB for 720p. A Mac
 * always has one, and the e2e holds it to that.
 */

/** For opening one, and for each seek: a file that never answers must not hold up a scan. */
export const STEP_LIMIT_MS = 15_000;

export interface OpenVideo {
    /** Showing the frame last asked for. Without a picture (an audio-only file) its `videoWidth` is 0. */
    video: HTMLVideoElement;
    /** Whether the frame that many seconds in is there now. */
    seek: (seconds: number) => Promise<boolean>;
    close: () => void;
}

/** Null when it cannot be played here, or is not there. */
export async function openVideo(path: string): Promise<OpenVideo | null> {
    const video = document.createElement('video');
    const step = (done: 'loadeddata' | 'seeked', start: () => void) => new Promise<boolean>(resolve => {
        const finish = (isDone: boolean) => {
            clearTimeout(timer);
            video.removeEventListener(done, onDone);
            video.removeEventListener('error', onError);
            resolve(isDone);
        };
        const onDone = () => finish(true);
        const onError = () => finish(false);
        const timer = setTimeout(() => finish(false), STEP_LIMIT_MS);
        video.addEventListener(done, onDone);
        video.addEventListener('error', onError);
        start();
    });
    const close = () => {
        video.removeAttribute('src');
        video.load();
    };
    video.muted = true;
    video.preload = 'auto';
    // media:// is another origin than the app's page: without this its pixels cannot be read.
    video.crossOrigin = 'anonymous';
    if (await step('loadeddata', () => { video.src = getFileUrl(path); })) {
        return { video, seek: to => step('seeked', () => { video.currentTime = to; }), close };
    }
    close();
    return null;
}

/** Enough to tell a frame with nothing in it. */
const GLANCE = 16;

/** Tells whether there is nothing in a frame. */
function createGlance(): (frame: CanvasImageSource) => boolean {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = GLANCE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    return frame => {
        ctx.drawImage(frame, 0, 0, GLANCE, GLANCE);
        return isFlatFrame(ctx.getImageData(0, 0, GLANCE, GLANCE).data);
    };
}

/** A video's own shape, `size` on its longest side if it is larger. */
function fitted({ videoWidth: w, videoHeight: h }: HTMLVideoElement, size: number): [number, number] {
    const fit = Math.min(1, size / Math.max(w, h));
    return [Math.max(1, Math.round(w * fit)), Math.max(1, Math.round(h * fit))];
}

/**
 * Hands over the frames a search looks at, `size` on their longest side. One
 * with nothing in it is passed over. False when the video could not be read to
 * the end, or was not wanted that long.
 */
export async function eachFrame(
    path: string, size: number, isWanted: () => boolean, look: (frame: ImageBitmap, at: number) => Promise<void>,
): Promise<boolean> {
    const clip = await openVideo(path);
    if (!clip) return false;
    const { video } = clip;
    try {
        if (video.videoWidth === 0) return true;
        const [resizeWidth, resizeHeight] = fitted(video, size);
        const isEmpty = createGlance();
        for (const at of lookPoints(video.duration)) {
            if (!isWanted() || !await clip.seek(at)) return false;
            // The small one is what is glanced at: reading a 4K frame twice held the window up for longer.
            const frame = await createImageBitmap(video, { resizeWidth, resizeHeight, resizeQuality: 'medium' });
            if (!isWanted()) { frame.close(); return false; }
            if (isEmpty(frame)) { frame.close(); continue; }
            await look(frame, at);
        }
        return true;
    } catch {
        return false;
    } finally {
        clip.close();
    }
}

/** One frame as an image's `src`: that many seconds in, or the first with something in it. Null when there is none. */
export async function takeStill(path: string, size: number, at?: number): Promise<string | null> {
    const clip = await openVideo(path);
    if (!clip) return null;
    const { video } = clip;
    try {
        if (video.videoWidth === 0) return null;
        const isEmpty = createGlance();
        for (const point of at === undefined ? samplePoints(video.duration) : [at]) {
            if (!await clip.seek(point)) return null;
            if (at === undefined && isEmpty(video)) continue;
            const canvas = document.createElement('canvas');
            [canvas.width, canvas.height] = fitted(video, size);
            canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
            return canvas.toDataURL('image/jpeg', 0.85);
        }
        return null;
    } catch {
        return null;
    } finally {
        clip.close();
    }
}
