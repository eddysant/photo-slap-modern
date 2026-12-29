import { measureQuality, toGrey, type Quality } from '../quality';

// How sharp and how bright a photo is, for the page of bad shots.

export interface QualityRequest { id: number; url: string }
/** Null when the photo could not be read. */
export interface QualityMessage { id: number; quality: Quality | null }

async function look(url: string): Promise<Quality | null> {
    const res = await fetch(url);
    if (!res.ok) return null;
    const bitmap = await createImageBitmap(await res.blob());
    const { width, height } = bitmap;
    const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    // On white: a drawing with a see-through background is not a black photo.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    return measureQuality(toGrey(ctx.getImageData(0, 0, width, height).data), width, height);
}

self.onmessage = async (e: MessageEvent<QualityRequest>) => {
    const { id, url } = e.data;
    const quality = await look(url).catch(() => null);
    (self as unknown as { postMessage(m: QualityMessage): void }).postMessage({ id, quality });
};
