import modelUrl from '../assets/yolox_tiny.onnx?url';
import { THING_FOUND, thingsIn } from '../things';
import { createDetector } from './detector';

// What is in a photo, for the grid's search. The larger model: three times the
// work of the one that finds a slide's subject, and it finds 84 dogs in 100
// where that one finds 75. A search is only looked at once.

export interface ThingsRequest { url: string }
/** Null when the photo could not be read. */
export interface ThingsMessage { things: number[] | null }

const look = createDetector(modelUrl, THING_FOUND);

self.onmessage = async (e: MessageEvent<ThingsRequest>) => {
    const seen = await look(e.data.url).catch(() => null);
    (self as unknown as { postMessage(m: ThingsMessage): void }).postMessage({ things: seen && thingsIn(seen.detections) });
};
