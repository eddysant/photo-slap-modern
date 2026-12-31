/**
 * Which frame of a video stands for it in the similar-photo scan.
 *
 * A video is hashed from one frame, and the frame used to be whatever was
 * on screen about a second in. For two different videos that both open on
 * black — a fade-in, a screen recording, a clip shot with a finger over the
 * lens — that frame is the same flat field; a recording with no picture at
 * all (an audio-only `.mp4`) gives another. Either way every such file
 * matched every other one exactly, and the
 * review pre-picked one to keep and the rest for the Trash. Measured: two
 * unrelated fade-in clips, and two unrelated audio-only files, each came back
 * as a group at Strict. A photo tile shows the photo, so a user can see that
 * a pair is wrong; a video tile cannot show the difference.
 *
 * So a flat frame is not used: the sampler tries later points, and a video
 * that is flat at every one of them, or has no picture, is left out of the
 * comparison — there is nothing in it to compare.
 */

/** Seconds to try, in order: about a second in, then further through. */
export function samplePoints(duration: number): number[] {
    if (!Number.isFinite(duration) || duration <= 0) return [0];
    const points = [Math.min(1, duration / 2), duration * 0.25, duration * 0.5, duration * 0.75];
    return points.filter((t, i) => points.findIndex(u => Math.abs(u - t) < 0.05) === i);
}

const LOOK_EVERY = 5;
const FEWEST_LOOKS = 3;
const MOST_LOOKS = 20;

/** Seconds at which the searches look at a video: evenly through it, every five for the first hundred. */
export function lookPoints(duration: number): number[] {
    if (!Number.isFinite(duration) || duration <= 0) return [0];
    const looks = Math.min(MOST_LOOKS, Math.max(FEWEST_LOOKS, Math.round(duration / LOOK_EVERY)));
    return Array.from({ length: looks }, (_, i) => (i + 0.5) / looks * duration);
}

/**
 * Whether a frame, read back as RGBA, holds nothing to compare: every pixel
 * transparent (nothing was drawn), or every pixel within a few levels of the
 * same brightness. The tolerance covers compression noise on a black frame;
 * a real picture spans far more than that even at 16x16.
 */
export function isFlatFrame(data: ArrayLike<number>, tolerance = 12): boolean {
    let lo = 255;
    let hi = 0;
    for (let i = 0; i + 3 < data.length; i += 4) {
        if (data[i + 3] === 0) continue;
        const luma = (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
        if (luma < lo) lo = luma;
        if (luma > hi) hi = luma;
        if (hi - lo > tolerance) return false;
    }
    return true; // all transparent, or all one brightness
}
