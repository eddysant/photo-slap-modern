import { DETECT_SIZE, readDetections, toModelInput, type Detection } from '../subject';
import { createPixels, openModel } from './model';

/** Returns a function that finds the things in one photo with a detector. For a worker. */
export function createDetector(modelUrl: string, atLeast?: number) {
    const run = openModel(modelUrl);
    const { ctx, read } = createPixels(DETECT_SIZE);

    return async (photo: ImageBitmap): Promise<{ detections: Detection[]; aspect: number }> => {
        const aspect = photo.width / photo.height;
        const fit = DETECT_SIZE / Math.max(photo.width, photo.height);
        const w = Math.max(1, Math.round(photo.width * fit));
        const h = Math.max(1, Math.round(photo.height * fit));
        ctx.fillStyle = 'rgb(114, 114, 114)';
        ctx.fillRect(0, 0, DETECT_SIZE, DETECT_SIZE);
        ctx.drawImage(photo, 0, 0, w, h);
        const output = await run(toModelInput(read()), [1, 3, DETECT_SIZE, DETECT_SIZE]);
        return { detections: readDetections(output, w, h, atLeast), aspect };
    };
}
