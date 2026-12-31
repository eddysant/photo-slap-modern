import { DESCRIBE_SIZE, packLook, toDescribeInput, type Look } from '../describe';
import { THING_FOUND, thingsIn, thingsInFrame } from '../things';
import { modelUrl } from '../utils';
import { createDetector } from './detector';
import { createPixels, openModel, readPhoto } from './model';

// What is in a photo, for the grid's search: the things in it, and its look
// for finding it by a description. The larger detector: three times the work
// of the one that finds a slide's subject, and it finds 84 dogs in 100 where
// that one finds 75. A search is only looked at once.

export interface Seen { things?: number[]; look?: Look }
/** A photo to fetch, or a frame of a video. */
export type ThingsRequest = { kinds: readonly (keyof Seen)[] } & ({ url: string } | { frame: ImageBitmap });
/** Null when the photo could not be read. */
export interface ThingsMessage { seen: Seen | null }

const detect = createDetector(modelUrl('things'), THING_FOUND);
const describe = openModel(modelUrl('looks'));
const pixels = createPixels(DESCRIBE_SIZE);

/** The middle of the photo, as the model was taught. */
async function lookOf(photo: ImageBitmap): Promise<Look> {
    const side = Math.min(photo.width, photo.height);
    pixels.ctx.drawImage(photo, (photo.width - side) / 2, (photo.height - side) / 2, side, side, 0, 0, DESCRIBE_SIZE, DESCRIBE_SIZE);
    return packLook(await describe(toDescribeInput(pixels.read()), [1, 3, DESCRIBE_SIZE, DESCRIBE_SIZE]));
}

async function see({ kinds, ...what }: ThingsRequest): Promise<Seen | null> {
    const photo = 'frame' in what ? what.frame : await readPhoto(what.url);
    if (!photo) return null;
    const seen: Seen = {};
    if (kinds.includes('things')) seen.things = ('frame' in what ? thingsInFrame : thingsIn)((await detect(photo)).detections);
    if (kinds.includes('look')) seen.look = await lookOf(photo);
    photo.close();
    return seen;
}

self.onmessage = async (e: MessageEvent<ThingsRequest>) => {
    const seen = await see(e.data).catch(() => null);
    (self as unknown as { postMessage(m: ThingsMessage): void }).postMessage({ seen });
};
