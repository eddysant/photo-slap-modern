import modelUrl from '../assets/yolox_nano.onnx?url';
import { chooseSubject, DETECT_SIZE, type SubjectBox } from '../subject';
import { getDisplayUrl } from '../utils';
import { createDetector } from './detector';
import { readPhoto } from './model';

// Finds a photo's subject off the main thread, one photo at a time, from the
// small variant main derives for it. Everything it needs ships with the app.

export interface SubjectRequest { path: string }
/** `box` is null when there is no subject, or the photo could not be read. */
export interface SubjectMessage { path: string; box: SubjectBox | null }

const look = createDetector(modelUrl);

let queue = Promise.resolve();
self.onmessage = (e: MessageEvent<SubjectRequest>) => {
    const { path } = e.data;
    queue = queue.then(async () => {
        const photo = await readPhoto(getDisplayUrl(path, DETECT_SIZE));
        const seen = photo && await look(photo).catch(() => null);
        photo?.close();
        const box = seen && chooseSubject(seen.detections, seen.aspect);
        (self as unknown as { postMessage(m: SubjectMessage): void }).postMessage({ path, box });
    });
};
