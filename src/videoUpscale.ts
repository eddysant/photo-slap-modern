/**
 * Which videos are enlarged as they play, to what size, and whether the
 * machine is keeping up. The drawing is `videoScaler.ts`; no GPU in here.
 */

interface Size { w: number; h: number }

/** Less than this and the video's own pixels very nearly do; the photos' rule (electron/upscaled.ts). */
const MIN_SCALE = 1.5;
/**
 * Up to 1280x960. A 1080p video on a laptop screen is just past `MIN_SCALE`,
 * and enlarging it is the most work for the least difference.
 */
const MAX_SOURCE_PIXELS = 1_320_000;
/** Past this there is nothing left in the video to find, only more pixels to fill. */
const MAX_SCALE = 4;

/** The size to draw `video` at to fill `box` (device pixels), or null when it should be left as it is. */
export function videoUpscaleSize(video: Size, box: Size): Size | null {
    if (video.w < 1 || video.h < 1 || video.w * video.h > MAX_SOURCE_PIXELS) return null;
    const scale = Math.min(box.w / video.w, box.h / video.h, MAX_SCALE);
    if (scale < MIN_SCALE) return null;
    return { w: Math.round(video.w * scale), h: Math.round(video.h * scale) };
}

/** Long enough that a transition or a busy moment does not decide it. */
const WINDOW_MS = 2000;
/** Drawing this many a second is keeping up, whatever the video's own rate. */
const SMOOTH_FPS = 22;
/** And so is drawing nearly all there are: an old clip may only have 12. */
const ENOUGH = 0.7;
/** Bad windows in a row before it counts. */
const BAD_WINDOWS = 2;

/**
 * Whether the frames are being drawn as fast as they come. `drew` is told of
 * each one drawn, with the video's own count of frames so far, dropped ones
 * included, and answers false once the machine has clearly fallen behind.
 */
export function createPace() {
    let start: { at: number; total: number } | null = null;
    let drawn = 0;
    let bad = 0;
    return {
        drew(at: number, total: number): boolean {
            if (!start) {
                start = { at, total };
                drawn = 0;
                return true;
            }
            drawn++;
            const ms = at - start.at;
            if (ms < WINDOW_MS) return true;
            const isKeepingUp = (drawn / ms) * 1000 >= SMOOTH_FPS || drawn >= (total - start.total) * ENOUGH;
            bad = isKeepingUp ? 0 : bad + 1;
            start = { at, total };
            drawn = 0;
            return bad < BAD_WINDOWS;
        },
        /** After a pause, a seek or a hidden window, whose gap is nobody's fault. */
        restart() { start = null; },
    };
}
