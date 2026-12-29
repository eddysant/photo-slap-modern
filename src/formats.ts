/**
 * What main can do with a photo, by its extension. One list for both sides:
 * the renderer decides what to ask for by it and main what to answer, and a
 * format in one and not the other fails on every slide. `.bmp` did: both
 * sides listed it as something sharp could cut to size, sharp cannot read it,
 * and every BMP was skipped as undisplayable.
 *
 * Which formats are played at all is `electron/fileScanner.ts`.
 */

/** Main can make a smaller copy. Not GIF, which would stop moving, nor BMP, which Chromium shows and sharp cannot read. */
export const isScalableImage = (filePath: string) => /\.(jpe?g|jfif|png|webp|avif|heic|heif|tiff?)$/i.test(filePath);

export const isHeic = (filePath: string) => /\.(heic|heif)$/i.test(filePath);

/** Chromium has no decoder for it, so it is only ever sent as a JPEG main has made. */
export const needsTranscode = (filePath: string) => isHeic(filePath) || /\.tiff?$/i.test(filePath);

export const isVideo = (filePath: string) => /\.(mp4|m4v|mov|webm|mkv|ogg|gifv)$/i.test(filePath);
