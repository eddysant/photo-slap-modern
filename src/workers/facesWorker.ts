import finderUrl from '../assets/yunet.onnx?url';
import { FACE_FIND_SIZE, FACE_NARROWEST, FACE_SIZE, readFaces, toFaceFindInput, toFaceInput, uprightFace } from '../faces';
import { MOST_FACES, packFace, type Face } from '../people';
import { modelUrl } from '../utils';
import { createPixels, openModel, readPhoto } from './model';

// The faces in a photo, for finding photos of a person: where each one is, and
// 128 numbers that come out alike for the same person.

/** A photo to fetch, or a frame of a video. */
export type FacesRequest = { url: string } | { frame: ImageBitmap };
/** Null when the photo could not be read. */
export interface FacesMessage { seen: { faces: Face[] } | null }

const find = openModel(finderUrl);
const tell = openModel(modelUrl('faces'));
const whole = createPixels(FACE_FIND_SIZE);
const one = createPixels(FACE_SIZE);

async function facesIn(photo: ImageBitmap): Promise<Face[]> {
    const fit = FACE_FIND_SIZE / Math.max(photo.width, photo.height);
    whole.ctx.fillStyle = 'black';
    whole.ctx.fillRect(0, 0, FACE_FIND_SIZE, FACE_FIND_SIZE);
    whole.ctx.drawImage(photo, 0, 0, photo.width * fit, photo.height * fit);
    const found = readFaces(await find(toFaceFindInput(whole.read()), [1, 3, FACE_FIND_SIZE, FACE_FIND_SIZE]));
    const faces: Face[] = [];
    for (const { box: [x, y, w, h], points } of found.slice(0, MOST_FACES)) {
        if (w / fit < FACE_NARROWEST) continue;
        one.ctx.resetTransform();
        one.ctx.fillStyle = 'black';
        one.ctx.fillRect(0, 0, FACE_SIZE, FACE_SIZE);
        one.ctx.setTransform(...uprightFace(points.map(p => p / fit)));
        one.ctx.drawImage(photo, 0, 0);
        const look = packFace(await tell(toFaceInput(one.read()), [1, 3, FACE_SIZE, FACE_SIZE]));
        const across = photo.width * fit / 1000;
        const down = photo.height * fit / 1000;
        faces.push({ at: [Math.round(x / across), Math.round(y / down), Math.round(w / across), Math.round(h / down)], look });
    }
    return faces;
}

self.onmessage = async (e: MessageEvent<FacesRequest>) => {
    const photo = 'frame' in e.data ? e.data.frame : await readPhoto(e.data.url);
    const faces = photo && await facesIn(photo).catch(() => null);
    photo?.close();
    (self as unknown as { postMessage(m: FacesMessage): void }).postMessage({ seen: faces && { faces } });
};
