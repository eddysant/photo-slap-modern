import { app, BrowserWindow, ipcMain, dialog, shell, net, protocol, screen, powerSaveBlocker, session, Menu, MenuItemConstructorOptions } from 'electron'

import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import fs from 'node:fs/promises'
import { statSync, existsSync, createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import Store from 'electron-store'
import sharp from 'sharp'
import { scanDirectory } from './fileScanner'
import { EXIF_HEAD_BYTES, shouldReadWholeFile } from './exifRead'
import { DirectoryWatcher } from './dirWatcher'
import { ServedMedia } from './servedMedia'
import { createCoalescedStore } from './settingsStore'
import { findExactDuplicates, scanFiles } from './dedupe'
import { scanSpace } from './spaceReport'
import { appBundle, mediateStatus, openCleanup, withoutNested, type CleanupOptions } from './mediateCleanup'
import { loadLibraryMeta, saveLibraryMeta, removeOrphanedLibraryMeta, LibraryMeta } from './libraryMeta'
import {
  scanLibraryHealth, quarantineCorruptFiles, healthReportToCsv, LibraryHealthReport,
  listQuarantinedFiles, restoreQuarantinedFiles, type QuarantineFailure, permanentlyDeleteQuarantinedFiles, quarantineEntriesToCsv,
} from './libraryHealth'
import { createDeepVerifyCache, loadDeepVerifyCache, type DeepVerifyRecord } from './deepVerifyCache'
import { startRemoteServer, stopRemoteServer, getRemoteUrl, RemoteStatus } from './remoteServer'
import {
  allowRoot, isAllowedPath, assertAllowedPath, assertAllowedPaths, filterAllowedPaths, mediaUrlToPath, ownerRootOf,
} from './pathAccess'
import { availabilityOf, folderState, type Availability } from './libraryAvailability'
import { sanitizeUploadName, receiveUpload } from './guestUpload'
import { createImageDeriver } from './imageDeriver'
import { writeCacheEntry } from './imageCache'
import { createExitWork, createSerialQueue } from './exitWork'
import { fileStamp, openStampedCacheFile, LIBRARY_SIZED_MAX_ENTRIES, type StampedCacheFile } from './stampedCache'
import { lookupDates, DATE_CACHE_VERSION } from './dateTaken'
import { isFingerprint } from '../src/photoMatch'
import { lookupNotes, storeNotes } from './photoNotes'
import { readPlace } from './placeTaken'
import { createModelStore, isModelName, MODELS_URL } from './modelStore'
import { isFaces, isPeople, type Person } from '../src/people'
import { isSpot, type Spot } from '../src/places'
import { storeHashes, HASH_CACHE_VERSION, HASH_CACHE_FLUSH_MS } from './perceptualHashCache'
import { decodeHeicImage } from './lazyDeps'
import { inspectBmp } from './bmpStructure'
import { isHeic, isScalableImage, needsTranscode } from '../src/formats'
import { isLook } from '../src/describe'
import { isThings } from '../src/things'
import { isQuality } from '../src/quality'
import { inspectHeifStructure } from './heifStructure'
import { fittedDim, parseBox, type PhotoShape } from './displayFit'
import { createUpscaleStore } from './upscaled'
import { createAppLog } from './appLog'
import { sanitizeTrace } from '../src/slideTrace'
import { loadSession } from '../src/dedupeSession'
import { loadPlayedSearch } from '../src/playedSearch'
import { diagnoseTrashFailure, redactMessage } from './trashDiagnosis'
import { checkTrashable, unlockFile } from './trashCheck'
import { moveFileInto } from './moveFile'
import ExifReader from 'exifreader';

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// The built directory structure
process.env.APP_ROOT = path.join(__dirname, '..')




// 🚧 Use ['ENV_NAME'] avoid vite:define plugin - Vite@2.x
export const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL']
const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist')

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL ? path.join(process.env.APP_ROOT, 'public') : RENDERER_DIST

// Set App Name for macOS
if (process.platform === 'darwin') {
  app.setName('photo-slap');
}

// Store init
// --------- Test isolation ---------
// A test run gets a settings folder of its own (PHOTO_SLAP_USER_DATA), set
// before anything reads userData or takes the single-instance lock — the
// lock lives in that folder too. A run then cannot touch the user's
// settings and caches, and cannot hand its fixture to a photo-slap the user
// already has open. The scripts used to borrow the real folder and restore
// it afterwards, and a run killed before restoring left its seed in place:
// the user's app then ran on the test's settings without anyone choosing them.
if (process.env.PHOTO_SLAP_USER_DATA) {
  app.setPath('userData', process.env.PHOTO_SLAP_USER_DATA);
}

const store = new Store();
// Writes gathered into one rewrite of the file — see settingsStore.ts.
const settings = createCoalescedStore({
  get: key => store.get(key),
  set: values => store.set(values),
  delete: key => store.delete(key),
});

// The app's own log (appLog.ts), in its settings folder — so a test run's
// throwaway folder gets its own, and the user's is never written by a test.
const appLog = createAppLog(app.getPath('userData'));
appLog.write('app-start', {
  version: app.getVersion(), electron: process.versions.electron,
  platform: process.platform, arch: process.arch, packaged: app.isPackaged,
});
// Observed, not handled: the Monitor variant leaves what a crash does alone.
process.on('uncaughtExceptionMonitor', (err) => {
  appLog.write('main-uncaught', { name: err?.name, message: redactMessage(String(err?.message ?? err), '') });
});
// The window's renderer dying is what an e2e run once met overnight with no
// trace; and a helper process (GPU, network) going down can take it along.
app.on('render-process-gone', (_event, _contents, details) => {
  appLog.write('renderer-gone', { reason: details.reason, exitCode: details.exitCode });
});
app.on('child-process-gone', (_event, details) => {
  appLog.write('child-process-gone', { type: details.type, reason: details.reason, exitCode: details.exitCode, name: details.name ?? null });
});

// --------- media:// protocol ---------
// Media is served through a privileged custom scheme instead of file://
// with webSecurity disabled. Only files inside directories the user has
// explicitly opened via the folder picker are served.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    // corsEnabled + the Access-Control-Allow-Origin response header let
    // fetch() (used by the perceptual-hash worker) read media responses.
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
])

// CORS header so fetch() from the renderer and its workers can read media
// (plain <img>/<video> tags don't need it, the perceptual-hash worker does).
const MEDIA_CORS = { 'Access-Control-Allow-Origin': '*' };

const MIME_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.mkv': 'video/x-matroska', '.ogg': 'video/ogg', '.gifv': 'video/mp4',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
  '.jfif': 'image/jpeg', '.avif': 'image/avif',
};
const mimeFor = (p: string) => MIME_TYPES[path.extname(p).toLowerCase()] ?? 'application/octet-stream';

// libvips sizes its thread pool to the CPU and keeps an operation cache, and
// neither earns its memory here. Every derived image is already cached on
// disk keyed by path+mtime+size, so a second in-memory copy of the same
// result buys nothing; and each worker thread holds its own tile buffers for
// a photo that can be 48MP, multiplied again by every derive job running at
// once. One thread per pipeline keeps the aggregate parallelism, which
// `DERIVE_CONCURRENCY` supplies instead, at a fraction of the peak
// allocation: measured over 60 12MP downscales, one thread per pipeline is
// no slower than letting libvips thread each one, because the jobs already
// fill the cores. A photo frame runs for weeks; resident size beats a few
// milliseconds on a decode.
sharp.cache(false);
sharp.concurrency(1);

// Decoding originals is expensive (a 48MP JPEG is ~0.3s, HEIC more).
// Scrolling a fresh grid can request hundreds of thumbnails at once, so
// derivations are capped to a small concurrency (the rest queue) and
// identical in-flight requests are coalesced into one job.
// Each job decodes a whole photo — 36MB of raw pixels for a 12MP JPEG, more
// for a 48MP one — and the allocator does not hand that back to the OS when
// the job ends, so the resident set settles at roughly the high-water mark.
// The count was briefly two, on the untested assumption that half as many
// jobs would still keep a grid scroll ahead of the eye. It does not: over 60
// 12MP downscales, two jobs run at 54ms an image, three at 32ms and four at
// 25ms. Against main's resident set at rest, measured on the packaged app,
// two sits at 276MB, three at 295MB and four at 323MB. Three is the knee —
// 40% of the memory that four costs for 80% of the speed it buys — and the
// difference is what a dedupe scan, a health scan or a first grid open on a
// large library pays. Raising it to four is a one-line trade if throughput
// ever matters more than the ~30MB.
const DERIVE_CONCURRENCY = 3;
// Derived images (HEIC transcodes and display-sized downscales) are cached
// on disk, LRU-capped. Photo-frame installs run for weeks without a restart,
// so the sweep runs at startup and again every 50MB written.
const imageDeriver = createImageDeriver({
  decodeHeic: decodeHeicImage,
  concurrency: DERIVE_CONCURRENCY,
  maxBytes: 500 * 1024 * 1024,
  sweepIntervalBytes: 50 * 1024 * 1024,
});
const deriveImage = imageDeriver.derive;

/**
 * Longest side and whether EXIF says the pixels still need rotating, read
 * from the file header rather than by decoding it.
 *
 * Memoised by path+mtime and bounded, the same shape as the ambient colour
 * cache: a pass-through answer has no disk cache behind it, so without this
 * every request for an already-small photo would re-open the file.
 */
const IMAGE_SHAPE_CACHE_MAX = 2000;
const imageShapeCache = new Map<string, { longest: number; rotated: boolean; shape: PhotoShape }>();

async function imageShape(filePath: string) {
  let key: string;
  try {
    const stat = await fs.stat(filePath);
    key = `${filePath}:${stat.mtimeMs}:${stat.size}`;
  } catch {
    return null;
  }
  const cached = imageShapeCache.get(key);
  if (cached) return cached;
  try {
    const { width, height, orientation } = await sharp(filePath).metadata();
    if (!width || !height) return null;
    const turned = orientation !== undefined && orientation >= 5;
    const shape = {
      longest: Math.max(width, height),
      rotated: orientation !== undefined && orientation > 1,
      shape: { w: turned ? height : width, h: turned ? width : height, orientationKnown: true },
    };
    if (imageShapeCache.size >= IMAGE_SHAPE_CACHE_MAX) {
      imageShapeCache.delete(imageShapeCache.keys().next().value!);
    }
    imageShapeCache.set(key, shape);
    return shape;
  } catch {
    return null;
  }
}

/**
 * A HEIC's size from its box tree, without a decode (`sharp` cannot read the
 * format), turned the way `irot` says — which is the way the decoder will
 * hand it back.
 */
const heicShapeCache = new Map<string, PhotoShape | null>();

async function heicShape(filePath: string): Promise<PhotoShape | null> {
  let key: string;
  let size: number;
  try {
    const stat = await fs.stat(filePath);
    key = `${filePath}:${stat.mtimeMs}:${stat.size}`;
    size = stat.size;
  } catch {
    return null;
  }
  if (heicShapeCache.has(key)) return heicShapeCache.get(key)!;
  const found = await inspectHeifStructure(filePath, size).catch(() => null);
  const shape = found?.kind !== 'intact' ? null
    : found.turned ? { w: found.height, h: found.width, orientationKnown: true }
    : { w: found.width, h: found.height, orientationKnown: true };
  if (heicShapeCache.size >= IMAGE_SHAPE_CACHE_MAX) {
    heicShapeCache.delete(heicShapeCache.keys().next().value!);
  }
  heicShapeCache.set(key, shape);
  return shape;
}

/** A photo's size as displayed, from its header; null for anything that is not a scalable image. */
async function photoShape(filePath: string): Promise<PhotoShape | null> {
  if (!isScalableImage(filePath)) return null;
  return isHeic(filePath) ? heicShape(filePath) : (await imageShape(filePath))?.shape ?? null;
}

const upscaled = createUpscaleStore({
  shapeOf: photoShape,
  readEntry: imageDeriver.readEntry,
  writeEntry: imageDeriver.writeEntry,
});

/** What the window was last given of each file, so the watcher can tell it of an edit. */
const servedMedia = new ServedMedia();

// Models fetched when a feature is first turned on (modelStore.ts). A test
// serves its own copy; whatever is served has to have the same checksum.
const modelStore = createModelStore({
  dir: () => path.join(app.getPath('userData'), 'models'),
  from: process.env.PHOTO_SLAP_MODELS_URL || MODELS_URL,
  fetch: url => net.fetch(url),
});

async function serveModel(name: string): Promise<Response> {
  const bytes = isModelName(name) ? await modelStore.read(name) : null;
  if (!bytes) return new Response('Not Found', { status: 404, headers: MEDIA_CORS });
  return new Response(new Uint8Array(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength), {
    headers: { 'Content-Type': 'application/octet-stream', ...MEDIA_CORS },
  });
}

async function handleMediaRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.host === 'model') return serveModel(url.pathname.slice(1));
  const filePath = mediaUrlToPath(url);

  if (!isAllowedPath(filePath)) {
    return new Response('Forbidden', { status: 403, headers: MEDIA_CORS });
  }

  // Before the file is read: an edit landing in between is then noticed once
  // too often, rather than never.
  await fs.stat(filePath)
    .then(stat => servedMedia.note(filePath, fileStamp(stat.size, stat.mtimeMs)))
    .catch(() => { /* answered below, as a missing file */ });

  // A small photo's enlarged copy. One that is gone (evicted, or the photo
  // edited) falls through to the photo itself rather than failing the slide.
  const enlargedDim = Number(url.searchParams.get('up')) || null;
  const enlarged = enlargedDim && await upscaled.read(filePath, enlargedDim);
  if (enlarged) {
    return new Response(new Uint8Array(enlarged.buffer as ArrayBuffer, enlarged.byteOffset, enlarged.byteLength), {
      headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-cache', ...MEDIA_CORS },
    });
  }

  // Derived variants: HEIC and TIFF always need transcoding (Chromium can't
  // decode them); any scalable image can request a display-sized version via ?w=.
  const requestedDim = Number(url.searchParams.get('w')) || null;
  let maxDim = requestedDim && isScalableImage(filePath) ? requestedDim : null;

  // Sized to the photo inside the window's box, not to the window's longest
  // side: a portrait photo on a landscape screen needs a fraction of that.
  const box = maxDim ? parseBox(url.searchParams.get('box')) : null;
  if (maxDim && box) {
    maxDim = fittedDim(maxDim, box, await photoShape(filePath));
  }

  // A photo already no larger than what was asked for has nothing to gain
  // from the pipeline: the downscale is a no-op, so all it does is decode
  // the file and re-encode it at quality 90 — often to a *bigger* file,
  // always at the cost of a full-resolution bitmap in main. Serving the
  // original bytes skips the decode entirely. Only when EXIF orientation is
  // a no-op too, since baking that in is the pipeline's other job.
  if (maxDim && !isHeic(filePath)) {
    const shape = await imageShape(filePath);
    if (shape && !shape.rotated && shape.longest <= maxDim) maxDim = null;
  }

  if (maxDim || needsTranscode(filePath)) {
    try {
      // A scan of the whole library asks for each photo once: kept, those would push out the slides.
      const { buffer, type } = await deriveImage(filePath, maxDim, url.searchParams.get('keep') !== 'no');
      // A view, not `new Uint8Array(buffer)`, which copies every byte.
      return new Response(new Uint8Array(buffer.buffer as ArrayBuffer, buffer.byteOffset, buffer.byteLength), {
        // Chromium keeps no HTTP cache for a custom scheme, and never sends a
        // conditional request on one, so an ETag would go unused. What it does
        // keep is the picture in memory, which it repaints without asking: an
        // edited photo is shown because its URL changes (mediaVersions.ts).
        headers: { 'Content-Type': type, 'Cache-Control': 'no-cache', ...MEDIA_CORS },
      });
    } catch (e) {
      console.error(`Failed to derive image for ${filePath}`, e);
      return new Response('Decode failed', { status: 500, headers: MEDIA_CORS });
    }
  }

  // Byte-range support so <video> can seek without downloading everything
  const rangeHeader = request.headers.get('range');
  const rangeMatch = rangeHeader && /bytes=(\d+)-(\d*)/.exec(rangeHeader);
  if (rangeMatch) {
    let size: number;
    try {
      size = (await fs.stat(filePath)).size;
    } catch {
      return new Response('Not Found', { status: 404, headers: MEDIA_CORS });
    }
    const start = Number(rangeMatch[1]);
    const end = rangeMatch[2] ? Math.min(Number(rangeMatch[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      return new Response('Range Not Satisfiable', {
        status: 416,
        headers: { 'Content-Range': `bytes */${size}`, ...MEDIA_CORS },
      });
    }
    const stream = Readable.toWeb(createReadStream(filePath, { start, end })) as unknown as ReadableStream;
    return new Response(stream, {
      status: 206,
      headers: {
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(end - start + 1),
        'Content-Type': mimeFor(filePath),
        ...MEDIA_CORS,
      },
    });
  }

  const res = await net.fetch(pathToFileURL(filePath).toString());
  const headers = new Headers(res.headers);
  headers.set('Accept-Ranges', 'bytes'); // invite the player to seek with ranges
  for (const [k, v] of Object.entries(MEDIA_CORS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

// Scan a directory and permit media:// to serve from it
async function scanAndAllow(dir: string) {
  const resolved = allowRoot(dir);
  const { files, errors } = await scanDirectory(resolved);
  return { paths: [resolved], files, errors };
}

// --------- Auto-open ---------
// A directory can be passed as a CLI argument (packaged app) or via the
// PHOTO_SLAP_DIR env var (dev, where electron's argv is taken by vite).
//
// An absolute path that does not exist is kept too. It may be a folder on a
// drive that has not mounted yet — a photo frame started at login, before
// its external drive — and the renderer asks `dir:state` whether to wait for
// it. Dropping it here, as this used to, left the app on its start screen.
function findDirectoryInArgs(args: string[]): string | null {
  for (const candidate of args) {
    if (!candidate || candidate.startsWith('-')) continue;
    try {
      if (statSync(candidate).isDirectory()) return path.resolve(candidate);
    } catch {
      if (path.isAbsolute(candidate)) return path.resolve(candidate);
    }
  }
  return null;
}

function resolveAutoOpenDir(): string | null {
  return findDirectoryInArgs([
    ...process.argv.slice(app.isPackaged ? 1 : 2),
    process.env.PHOTO_SLAP_DIR ?? '',
  ]);
}

function isDirectory(dir: string): boolean {
  try { return statSync(dir).isDirectory(); } catch { return false; }
}

// --------- Single instance ---------
// A second launch focuses the existing window; if it was given a directory,
// that directory opens in the running instance.
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

app.on('second-instance', async (_event, argv) => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
  // The renderer opens it, waiting for its drive if need be — the same road
  // as a folder given at first launch.
  const dir = findDirectoryInArgs(argv.slice(1));
  if (win) {
    if (dir) win.webContents.send('app:openDir', dir);
  } else if (app.isReady()) {
    // Running with its window closed (macOS): open one, on that folder.
    relaunchDir = dir;
    createWindow();
  }
});

// Expose the Chrome DevTools Protocol when explicitly requested (automation/debugging)
if (process.env.PHOTO_SLAP_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', process.env.PHOTO_SLAP_DEBUG_PORT);
}

let win: BrowserWindow | null = null
/** The folder a second launch named while no window was open. */
let relaunchDir: string | null = null

const exitWork = createExitWork();

// Media appearing in (or disappearing from) the folders on show while the
// app runs. The renderer registers the roots over `dir:watch`.
const mediaWatcher = new DirectoryWatcher(change => {
  win?.webContents.send('app:filesChanged', change);
}, servedMedia);

// --------- Update check ---------
// Unsigned macOS builds can't self-install updates (Squirrel requires a
// code signature), so this checks the GitHub Releases API and points the
// user at the download page instead.
const RELEASES_API = 'https://api.github.com/repos/eddysant/photo-slap-modern/releases/latest';

function isNewerVersion(latest: string, current: string): boolean {
  const a = latest.replace(/^v/, '').split('.').map(Number);
  const b = current.replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) > (b[i] ?? 0)) return true;
    if ((a[i] ?? 0) < (b[i] ?? 0)) return false;
  }
  return false;
}

/** A message box, attached to the window when there is one. */
const showMessage = (options: Electron.MessageBoxOptions) =>
  win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options);

async function checkForUpdates(interactive: boolean) {
  const current = app.getVersion();
  try {
    const res = await net.fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error(`GitHub API responded ${res.status}`);
    const release = await res.json() as { tag_name: string; html_url: string };

    if (isNewerVersion(release.tag_name, current)) {
      const { response } = await showMessage({
        type: 'info',
        message: `photo-slap ${release.tag_name.replace(/^v/, '')} is available`,
        detail: `You have ${current}. Download the new version from GitHub Releases.`,
        buttons: ['Open Download Page', 'Later'],
        defaultId: 0,
      });
      if (response === 0) shell.openExternal(release.html_url);
    } else if (interactive) {
      await showMessage({
        type: 'info',
        message: "You're up to date",
        detail: `photo-slap ${current} is the latest version.`,
      });
    }
  } catch (e) {
    if (interactive) {
      await showMessage({
        type: 'warning',
        message: 'Update check failed',
        detail: String(e),
      });
    }
  }
}

// Move the slideshow fullscreen onto a given display. This is the "cast to
// TV" path: connect the TV via macOS Screen Mirroring (as an extended
// display) and it shows up here. Electron cannot initiate AirPlay streaming
// itself — that API is Safari/AVKit-only.
function sendToDisplay(displayId: number) {
  if (!win) return;
  const display = screen.getAllDisplays().find(d => d.id === displayId);
  if (!display) return;

  const move = () => {
    win?.setBounds(display.bounds);
    win?.setFullScreen(true);
  };

  if (win.isFullScreen()) {
    // Leave fullscreen on the current display first; the transition is
    // animated on macOS, so wait for it before moving.
    win.once('leave-full-screen', () => setTimeout(move, 150));
    win.setFullScreen(false);
  } else {
    move();
  }
}

function buildApplicationMenu() {
  const isMac = process.platform === 'darwin'

  // Renderer-handled shortcuts, surfaced in the menu so they're
  // discoverable. registerAccelerator: false (macOS) shows the key without
  // registering it — the renderer's keydown handler stays the one owner.
  const action = (label: string, accelerator: string, name: string): MenuItemConstructorOptions => ({
    label,
    accelerator,
    registerAccelerator: false,
    click: () => win?.webContents.send('menu:action', name),
  });

  const displayItems: MenuItemConstructorOptions[] = screen.getAllDisplays().map((d, i) => ({
    label: `${d.label || `Display ${i + 1}`} (${d.size.width}×${d.size.height})`,
    click: () => sendToDisplay(d.id),
  }));

  const template: MenuItemConstructorOptions[] = [
    // { role: 'appMenu' }
    ...(isMac
      ? [{
        label: app.name,
        submenu: [
          { role: 'about' },
          { label: 'Check for Updates…', click: () => checkForUpdates(true) },
          { label: 'Show Log File', click: () => shell.showItemInFolder(appLog.file) },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' }
        ]
      }] as MenuItemConstructorOptions[]
      : []),
    // { role: 'fileMenu' }
    {
      label: 'File',
      submenu: [
        {
          label: 'Open Folder...',
          accelerator: 'CmdOrCtrl+O',
          click: () => {
            win?.webContents.send('menu:open-directory');
          }
        },
        {
          label: 'Show in Finder',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => {
            win?.webContents.send('menu:show-in-finder');
          }
        },
        { type: 'separator' },
        {
          label: 'Settings...',
          accelerator: 'CmdOrCtrl+,',
          click: () => {
            win?.webContents.send('menu:open-settings');
          }
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' }
      ] as MenuItemConstructorOptions[]
    },
    // Undo lives where every Mac app keeps it. Like the Actions items, ⌘Z is
    // shown but not registered: the renderer owns the key, so ⌘Z in the tag
    // editor or the grid filter still edits the text. Copy and paste are
    // here because on macOS those keys only reach a text field through the
    // Edit menu.
    {
      label: 'Edit',
      submenu: [
        action('Undo Delete or Move', 'CmdOrCtrl+Z', 'undo-delete'),
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ] as MenuItemConstructorOptions[]
    },
    // All slideshow shortcuts, discoverable in one place
    {
      label: 'Actions',
      submenu: [
        action('Next Slide', 'Right', 'next'),
        action('Previous Slide', 'Left', 'prev'),
        action('Play / Pause Slideshow', 'Space', 'toggle-play'),
        action('Grid View', 'G', 'grid'),
        action('Photo Frame Overlay', 'P', 'frame'),
        { type: 'separator' },
        action('Toggle Favorite', 'H', 'favorite'),
        action('Edit Tags', 'T', 'tags'),
        // These mirror the K/X keys, which record a non-destructive decision
        // in the sidecar. They deliberately do NOT trash anything — 'Move File
        // to Trash' below is the destructive action.
        action('Culling: Keep & Next', 'K', 'culling-keep'),
        action('Culling: Reject & Next', 'X', 'culling-reject'),
        { type: 'separator' },
        action('Video: Skip Forward 10s', 'M', 'seek-forward'),
        action('Video: Skip Back 10s', 'N', 'seek-back'),
        { type: 'separator' },
        action('Reveal in Finder', 'F', 'reveal'),
        action('Move File to Trash', 'Backspace', 'delete'),
        { type: 'separator' },
        action('Keyboard Shortcuts', 'Shift+/', 'shortcuts'),
      ]
    },
    // { role: 'viewMenu' }
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ] as MenuItemConstructorOptions[]
    },
    // { role: 'windowMenu' }
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        {
          label: 'Send to Display',
          submenu: displayItems,
        },
        ...(isMac
          ? [
            { type: 'separator' },
            { role: 'front' },
            { type: 'separator' },
            { role: 'window' }
          ]
          : [
            { role: 'close' }
          ])
      ] as MenuItemConstructorOptions[]
    },
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/**
 * Content Security Policy for the renderer. Without one, any HTML that ends
 * up in the window may pull and run remote code — in a renderer that holds
 * the window.api IPC bridge.
 *
 * The policy is set as a response header rather than a <meta> tag so the
 * packaged app can be strict while the Vite dev server still gets the inline
 * script and websocket that HMR needs.
 */
function applyContentSecurityPolicy() {
  const devServer = process.env.VITE_DEV_SERVER_URL;

  const policy = [
    "default-src 'none'",
    // Inline styles: React style={{…}} attributes are inline styles.
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'", // Silkscreen is bundled, no external font CDN
    // media: is the app's own protocol; data:/blob: cover the QR code and
    // the canvases the perceptual-hash worker produces.
    "img-src 'self' media: data: blob:",
    "media-src 'self' media: blob:",
    "connect-src 'self' media:" + (devServer ? ' ws: http://localhost:* http://127.0.0.1:*' : ''),
    "worker-src 'self' blob:",
    // Nothing in the app submits a form, embeds a frame, or is framed.
    "form-action 'none'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    devServer
      ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'" // Vite HMR preamble
      : "script-src 'self' 'wasm-unsafe-eval'", // WebAssembly only: the subject finder's and the upscaler's runtime
  ].join('; ');

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [policy],
      },
    });
  });
}

/**
 * Keep a test run out of the user's way (`PHOTO_SLAP_UNOBTRUSIVE=1`).
 *
 * `test:smoke` and `test:e2e` launch the real app, and a window taking over
 * the screen and the keyboard in the middle of someone else's work is not a
 * cost worth paying for a check they did not initiate. With this set the app
 * claims no dock slot (on macOS that makes it an accessory, so it never
 * becomes the front application), the window is shown *inactive* so focus
 * stays where it was, and it is parked off-screen so nothing appears.
 *
 * It is deliberately shown rather than hidden: a window created with
 * `show: false` gives Chromium no surface to composite, and the transition
 * checks read interpolated clip-path values off real frames. Off-screen and
 * inactive keeps the frames coming while staying invisible.
 *
 * `test:memory` does NOT set this. Its numbers are quoted against a
 * 1200x800 @2x window, and changing what the compositor is asked to do
 * would make them incomparable to every figure already recorded.
 */
const UNOBTRUSIVE = process.env.PHOTO_SLAP_UNOBTRUSIVE === '1';

function createWindow() {
  const iconPath = path.join(process.env.VITE_PUBLIC, 'icon.png');

  win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: 'photo-slap',
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
      nodeIntegration: false,
      contextIsolation: true,
      // A slideshow keeps playing while occluded (e.g. shown on a TV via
      // Send to Display); don't let Chromium throttle timers/animations.
      backgroundThrottling: false,
    },
    show: !UNOBTRUSIVE,
    titleBarStyle: 'hiddenInset',
    vibrancy: 'under-window', // macos blur effect
    visualEffectState: 'active',
  })

  // On macOS the app outlives its window. Left pointing at the destroyed one,
  // the next menu click — or the next photo copied into the folder that was
  // open — threw "Object has been destroyed" in main. And what the window had
  // asked for goes with it: the display was kept awake, and the remote's
  // address kept answering, for a show that was no longer there.
  const opened = win;
  opened.on('closed', () => {
    if (win !== opened) return;
    win = null;
    mediaWatcher.close();
    setDisplayAwake(false);
    stopRemote();
  });

  if (UNOBTRUSIVE) {
    app.dock?.hide();
    win.once('ready-to-show', () => {
      // Far enough out that no arrangement of displays can show it.
      win?.setPosition(-8000, -8000);
      win?.showInactive();
    });
  }

  // Set dock icon explicitly for macOS dev
  if (process.platform === 'darwin' && VITE_DEV_SERVER_URL) {
    app.dock?.setIcon(iconPath);
  }

  buildApplicationMenu();

  // The preload exposes window.api to whatever document lives in this
  // renderer, so nothing but the app's own page is allowed to load in it.
  // A dropped link or an <a href> would otherwise navigate the window to
  // arbitrary web content that still holds the IPC bridge.
  const appOrigin = process.env.VITE_DEV_SERVER_URL
    ? new URL(process.env.VITE_DEV_SERVER_URL).origin
    : null;

  win.webContents.on('will-navigate', (event, url) => {
    const isAppPage = appOrigin
      ? new URL(url).origin === appOrigin
      : url.startsWith('file://');
    if (!isAppPage) {
      event.preventDefault();
      shell.openExternal(url); // external links go to the real browser
    }
  });

  // Same for window.open / target=_blank: never a second privileged renderer.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // Nothing in this app needs a camera, mic, or geolocation.
  win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));

  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    // win.loadFile('dist/index.html')
    win.loadFile(path.join(__dirname, '../dist/index.html'))
  }
}

// IPC Handlers
ipcMain.handle('dialog:openDirectory', async () => {
  if (!win) return null;

  const result = await dialog.showOpenDialog(win, {
    properties: ['openDirectory', 'multiSelections']
  });

  if (result.canceled) {

    return null;
  }

  const allFiles: Awaited<ReturnType<typeof scanDirectory>>['files'] = [];
  const allErrors: string[] = [];
  for (const dirPath of result.filePaths) {
    allowRoot(dirPath); // permit media:// to serve from here
    const { files, errors } = await scanDirectory(dirPath);
    allFiles.push(...files);
    allErrors.push(...errors);
  }

  return { paths: result.filePaths, files: allFiles, errors: allErrors };
});

// Renderer asks on startup whether a directory was passed on launch
ipcMain.handle('app:getAutoOpen', async () => {
  const dir = resolveAutoOpenDir();
  return dir && isDirectory(dir) ? await scanAndAllow(dir) : null;
});

// The folder the app was launched with, whether or not it is there yet.
ipcMain.handle('app:getLaunchDir', () => {
  const dir = relaunchDir;
  relaunchDir = null;
  return dir ?? resolveAutoOpenDir();
});

/*
 * Whether each folder about to be opened is there, and if not, whether its
 * drive is merely not connected (libraryAvailability.ts). A stat per folder
 * and per ancestor, nothing read and nothing allowlisted: these are folders
 * the user chose (a launch argument, the last folders opened), not yet open,
 * and `dir:scan` already accepts any folder by path.
 */
ipcMain.handle('dir:state', async (_event, dirs: string[]): Promise<Record<string, Availability>> => {
  const states: Record<string, Availability> = {};
  for (const dir of (Array.isArray(dirs) ? dirs : []).filter(d => typeof d === 'string').slice(0, 64)) {
    states[dir] = await folderState(dir);
  }
  return states;
});

// Pick a directory without scanning it (used by the duplicate finder,
// which does its own scans). Registers it with media:// for previews.
ipcMain.handle('dialog:pickDirectory', async () => {
  if (!win) return null;
  const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  if (result.canceled || result.filePaths.length === 0) return null;
  return allowRoot(result.filePaths[0]);
});

// Scan an arbitrary directory (drag-and-drop, "resume last folder")
ipcMain.handle('dir:scan', async (_event, dirPath: string) => {
  try {
    if (!statSync(dirPath).isDirectory()) return null;
  } catch {
    return null;
  }
  return await scanAndAllow(dirPath);
});

// Keep the folders on show in sync with what is actually on disk. The
// renderer names the roots (it owns which scan it ingested); they still have
// to be inside the allowlist like every other path that arrives over IPC.
ipcMain.handle('dir:watch', async (_event, dirs: string[]) => {
  await mediaWatcher.watch(assertAllowedPaths(dirs ?? []));
});

// Whether these files can go to the Trash at all, asked when the delete is
// pressed rather than discovered when the undo window ends (trashCheck.ts).
ipcMain.handle('file:checkTrash', async (_event, filePaths: string[]) => {
  const checks = await checkTrashable(assertAllowedPaths(filePaths ?? []));
  // The first few refusals go into the log with the full diagnosis, so the
  // log says why even though nothing was attempted. A batch of a thousand
  // locked files is one cause, not a thousand lines.
  const blocked = checks.filter(c => c.block);
  for (const c of blocked.slice(0, 3)) {
    try {
      appLog.write('trash-refused', { block: c.block, ...(await diagnoseTrashFailure(c.path, new Error(c.block!))) });
    } catch { /* the log never stands in the way */ }
  }
  if (blocked.length > 3) appLog.write('trash-refused-more', { count: blocked.length - 3 });
  return checks;
});

// Clear Finder's Locked flag: the "Unlock and Trash" action, only ever on a
// file the user has just asked to delete.
ipcMain.handle('file:unlock', async (_event, filePath: string) => {
  const result = await unlockFile(assertAllowedPath(filePath));
  appLog.write('file-unlock', { ok: result.ok, ext: path.extname(filePath).toLowerCase(), ...(result.reason ? { reason: result.reason } : {}) });
  return result;
});

ipcMain.handle('file:delete', (_event, filePath: string) => exitWork.track(trashFile(filePath)));

async function trashFile(filePath: string): Promise<{ ok: boolean; reason?: string }> {
  try {
    await shell.trashItem(assertAllowedPath(filePath));
    return { ok: true };
  } catch (e) {
    console.error('Failed to delete file', e);
    // Into the log with everything that tells the causes apart — the drive's
    // format and mount, its Trash folder, ownership and permissions — and
    // without the file's name or folders (trashDiagnosis.ts).
    let flags: string | null = null;
    try {
      const diagnosis = await diagnoseTrashFailure(filePath, e);
      flags = diagnosis.fileFlags;
      appLog.write('trash-failed', { ...diagnosis });
    } catch {
      appLog.write('trash-failed', { message: redactMessage((e as Error)?.message ?? String(e), filePath) });
    }
    // macOS answers a locked file with "you don't have permission", which
    // sends the user looking at folder permissions. Say what it is.
    if (flags && /\b(uchg|schg)\b/.test(flags)) {
      return { ok: false, reason: 'the file is locked (Get Info › Locked in Finder)' };
    }
    // The reason is the whole value of the message the user ends up seeing:
    // "permission denied" and "this volume has no Trash" call for completely
    // different actions, and a bare "it did not work" calls for none.
    return { ok: false, reason: (e as Error)?.message ?? 'unknown error' };
  }
}

// Quick-move: relocate a file into one of the configured target folders
ipcMain.handle('file:move', async (_event, filePath: string, destDir: string) => {
  try {
    const source = assertAllowedPath(filePath);
    // The destination is user-chosen in Settings rather than opened as a
    // library root, so it is allowlisted here on first use.
    const target = allowRoot(destDir);
    // Across drives this is a copy, and moveFile.ts keeps it from leaving
    // the file in two places or dated today.
    const result = await moveFileInto(source, target);
    if (!result.ok) {
      appLog.write('move-failed', { code: result.code, crossVolume: result.crossVolume ?? false, ext: path.extname(source).toLowerCase() });
      return { ok: false, error: result.error };
    }
    // The user filed this photo away; if the target sits inside the library
    // the watcher must not hand it straight back as new media.
    mediaWatcher.acknowledge(result.dest!);
    // The renderer needs the new path to carry the file's favorite, tags,
    // rating and culling decision across with it.
    return { ok: true, dest: result.dest };
  } catch (e) {
    console.error('Failed to move file', e);
    return { ok: false, error: 'the move failed' };
  }
});

// --------- Phone remote ---------
let remoteStatus: RemoteStatus = {
  name: null, index: null, total: 0, playing: false, favorite: false, queued: 0, path: null, root: null,
};

// What moved the slideshow, written only when the renderer saw something
// wrong (src/slideTrace.ts). Checked again here: positions, causes and
// kinds only, never a name.
ipcMain.on('log:slide-trace', (_event, payload: unknown) => {
  const clean = sanitizeTrace(payload);
  if (clean) appLog.write('slide-trace', clean);
});

ipcMain.on('remote:status', (_event, status: RemoteStatus) => {
  remoteStatus = status;
});

/**
 * The playable list, mirrored here so the remote can offer a browse grid.
 * Paths stay in this process: clients address slides by index only, exactly
 * as they do for the current-slide thumbnail.
 */
let remoteLibrary: { name: string; path: string; type: 'image' | 'video' }[] = [];

ipcMain.on('remote:library', (_event, files: typeof remoteLibrary) => {
  remoteLibrary = Array.isArray(files) ? files : [];
});

const fileExists = (p: string) => fs.access(p).then(() => true, () => false);

async function saveGuestUpload(name: string, body: AsyncIterable<Buffer>, limit: number): Promise<{ ok: boolean; error?: string; status?: number; bytes?: number }> {
  const root = remoteStatus.root;
  if (!root || !isAllowedPath(root)) {
    return { ok: false, error: 'Open a folder in photo-slap first' };
  }

  const sanitized = sanitizeUploadName(name);
  if (!sanitized.ok) return { ok: false, error: sanitized.error };

  const guestsDir = path.join(root, 'guests');
  await fs.mkdir(guestsDir, { recursive: true });

  // Streamed to a hidden temp file and renamed to a free name once whole
  // (guestUpload.ts): never overwrites, never in memory, never half-written.
  const received = await receiveUpload(body, guestsDir, sanitized.stem, sanitized.ext, limit, fileExists);
  if (!received.ok) return { ok: false, error: received.error, status: received.status };
  const dest = received.dest;
  // Announced on its own channel below, so the watcher stays quiet about it.
  mediaWatcher.acknowledge(dest);
  win?.webContents.send('remote:uploaded', {
    name: path.basename(dest),
    path: dest,
    type: sanitized.type,
  });
  return { ok: true, bytes: received.bytes };
}

/** 512px derive for a path we own, or null when it has no still frame. */
async function thumbnailFor(filePath: string | null) {
  if (!filePath || !isAllowedPath(filePath) || !isScalableImage(filePath)) return null;
  try {
    return await deriveImage(filePath, 512);
  } catch {
    return null;
  }
}

function stopRemote() {
  stopRemoteServer();
  // Nothing can read the mirror once the server is down, and a
  // library-sized copy of the list has no business outliving it.
  remoteLibrary = [];
}

ipcMain.handle('remote:setEnabled', async (_event, enabled: boolean) => {
  if (!enabled) {
    stopRemote();
    return null;
  }
  try {
    return await startRemoteServer({
      getStatus: () => remoteStatus,
      dispatchAction: (action) => win?.webContents.send('menu:action', action),
      sendReaction: (emoji) => win?.webContents.send('remote:reaction', emoji),
      getThumb: async () => thumbnailFor(remoteStatus.path),
      getThumbAt: async (index) => thumbnailFor(remoteLibrary[index]?.path ?? null),
      getLibrary: (offset, limit) => ({
        total: remoteLibrary.length,
        // Names and indices only — never a path.
        items: remoteLibrary.slice(offset, offset + limit).map((file, n) => ({
          i: offset + n,
          name: file.name,
          type: file.type,
        })),
      }),
      queueSlide: (index) => {
        if (index >= remoteLibrary.length) return false;
        win?.webContents.send('remote:queue', index);
        return true;
      },
      saveUpload: saveGuestUpload,
    });
  } catch (e) {
    console.error('Failed to start remote server', e);
    return null;
  }
});

ipcMain.handle('remote:getUrl', () => getRemoteUrl());

// Keep the display awake while a slideshow or video is playing
let powerBlockerId: number | null = null;
function setDisplayAwake(blocked: boolean) {
  if (blocked && powerBlockerId === null) {
    powerBlockerId = powerSaveBlocker.start('prevent-display-sleep');
  } else if (!blocked && powerBlockerId !== null) {
    powerSaveBlocker.stop(powerBlockerId);
    powerBlockerId = null;
  }
}
ipcMain.handle('power:setBlocked', (_event, blocked: boolean) => setDisplayAwake(blocked));

/**
 * Whether a file the slideshow failed to show is gone, or its library is
 * (libraryAvailability.ts). Asked once per failed slide, and every couple of
 * seconds while the show waits for a drive to come back. The log records an
 * outage starting and ending — not the path — so a show that sat waiting
 * overnight can be explained afterwards.
 */
const unavailableRoots = new Set<string>();
ipcMain.handle('file:availability', async (_event, filePath: string): Promise<Availability> => {
  if (typeof filePath !== 'string' || !isAllowedPath(filePath)) return 'missing';
  const root = ownerRootOf(filePath);
  const verdict = await availabilityOf(path.resolve(filePath), root);
  if (root) {
    const wasUnavailable = unavailableRoots.has(root);
    if (verdict === 'unavailable' && !wasUnavailable) {
      unavailableRoots.add(root);
      appLog.write('library-unavailable', { rootExists: existsSync(root) });
    } else if (verdict !== 'unavailable' && wasUnavailable) {
      unavailableRoots.delete(root);
      appLog.write('library-available', {});
    }
  }
  return verdict;
});

ipcMain.handle('file:showInFolder', async (_event, filePath: string) => {
  shell.showItemInFolder(assertAllowedPath(filePath));
});

ipcMain.handle('store:get', (_event, key) => {
  return settings.get(key);
});

ipcMain.handle('store:set', (_event, key, value) => {
  settings.set(key, value);
});

ipcMain.handle('dedupe:scan:exact', async (_event, dirPaths: string[], includeVideos: boolean = true) => {
  return await findExactDuplicates(assertAllowedPaths(dirPaths), includeVideos);
});

ipcMain.handle('dedupe:scan:files', async (_event, dirPaths: string[], kind: 'images' | 'videos' = 'images') => {
  return await scanFiles(assertAllowedPaths(dirPaths), kind);
});

/** Answers that followed a renamed file are worth a write of their own: no `put` need come after. */
const askNotes = async <T,>(file: StampedCacheFile<T>, paths: string[]) => {
  const cache = await file.cache();
  const before = cache.followed;
  const notes = await lookupNotes(filterAllowedPaths(paths), cache);
  if (cache.followed !== before) file.scheduleFlush();
  return notes;
};

// Perceptual hashes from earlier duplicate scans, so a re-scan hashes only
// what is new or edited. See perceptualHashCache.ts.
const hashCacheFile = openStampedCacheFile<string>(
  () => path.join(app.getPath('userData'), 'phash-cache.json'),
  HASH_CACHE_VERSION,
  isFingerprint,
  { max: LIBRARY_SIZED_MAX_ENTRIES, flushDelayMs: HASH_CACHE_FLUSH_MS },
);

ipcMain.handle('dedupe:hashes:get', async (_event, paths: string[]) => {
  return await askNotes(hashCacheFile, paths);
});

ipcMain.handle('dedupe:hashes:put', async (_event, entries: unknown) => {
  const stored = storeHashes(entries, await hashCacheFile.cache(), isAllowedPath);
  if (stored > 0) hashCacheFile.scheduleFlush();
  return stored;
});

// What looking at each photo has told us, one file for each kind of question.
// Bump a version when what is asked, or what is asked with, changes.
const openNotes = <T,>(name: string, version: number, isValue: (value: unknown) => value is T, flushDelayMs = HASH_CACHE_FLUSH_MS) => {
  const file = openStampedCacheFile<T>(() => path.join(app.getPath('userData'), name), version, isValue,
    { max: LIBRARY_SIZED_MAX_ENTRIES, flushDelayMs });
  return {
    file,
    get: async (paths: string[]) => askNotes(file, paths),
    put: async (entries: unknown) => {
      const stored = storeNotes(entries, await file.cache(), isValue, isAllowedPath);
      if (stored > 0) file.scheduleFlush();
      return stored;
    },
  };
};
const photoNotes = new Map<string, ReturnType<typeof openNotes>>([
  ['things', openNotes('things.json', 1, isThings)],
  // 700 bytes a photo, so 35MB at 50,000: not for rewriting every few seconds through the hours a first look takes.
  ['look', openNotes('looks.json', 1, isLook, 5 * 60_000)],
  ['quality', openNotes('quality.json', 1, isQuality)],
  ['kept', openNotes('kept-shots.json', 1, value => typeof value === 'boolean')],
  ['faces', openNotes('faces.json', 1, isFaces, 60_000)],
  ['where', openNotes('places.json', 1, isSpot, 60_000)],
]);

ipcMain.handle('notes:get', (_event, kind: string, paths: string[]) =>
  photoNotes.get(kind)?.get(paths) ?? { known: {}, stamps: {} });
// Who the user has named (src/people.ts): faces and names, so in the app's own
// folder and never beside the photos, whatever the setting for tags says.
let areFacesKept = true;
const peopleFile = () => path.join(app.getPath('userData'), 'people.json');
const inPeopleOrder = createSerialQueue();

ipcMain.handle('notes:put', (_event, kind: string, entries: unknown) => {
  // A scan stopped by "Forget everyone" still hands over what it had.
  if (kind === 'faces' && !areFacesKept) return 0;
  return photoNotes.get(kind)?.put(entries) ?? 0;
});

ipcMain.handle('people:get', () => inPeopleOrder(async (): Promise<Person[]> => {
  const raw = await fs.readFile(peopleFile(), 'utf8').then(JSON.parse).catch(() => null);
  return isPeople(raw?.people) ? raw.people : [];
}));

ipcMain.handle('people:put', (_event, people: unknown) => exitWork.track(inPeopleOrder(async () => {
  if (isPeople(people) && areFacesKept) await writeCacheEntry(peopleFile(), Buffer.from(JSON.stringify({ version: 1, people })));
})));

/** Every face, every name, and the model. */
ipcMain.handle('people:forget', () => {
  areFacesKept = false;
  return exitWork.track(inPeopleOrder(async () => {
    await photoNotes.get('faces')!.file.clear();
    await fs.rm(peopleFile(), { force: true });
    await modelStore.remove('faces');
  }));
});

ipcMain.handle('model:ensure', async (event, name: unknown): Promise<{ ok: boolean; reason?: string }> => {
  if (!isModelName(name)) return { ok: false };
  if (name === 'faces') {
    // Turned on again while everything was still being deleted.
    await inPeopleOrder(async () => { });
    areFacesKept = true;
  }
  let told = -1;
  try {
    await modelStore.ensure(name, share => {
      const percent = Math.floor(share * 100);
      if (percent === told || event.sender.isDestroyed()) return;
      told = percent;
      event.sender.send('model:progress', { name, share });
    });
    return { ok: true };
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    appLog.write('model-failed', { model: name, reason });
    return { ok: false, reason };
  }
});

// The duplicate review as it was last left (src/dedupeSession.ts). In a file of
// its own: thousands of groups of paths would weigh on every settings write.
const sessionFile = () => path.join(app.getPath('userData'), 'dedupe-session.json');
const inSessionOrder = createSerialQueue();
const readSession = async () =>
  loadSession(await fs.readFile(sessionFile(), 'utf8').then(JSON.parse).catch(() => null));

ipcMain.handle('dedupe:session:get', () => inSessionOrder(readSession));

// Its folders are ones that were open when it was saved, so taking the review
// up again opens them, as Resume does for the slideshow.
ipcMain.handle('dedupe:session:open', () => inSessionOrder(async () => {
  (await readSession())?.roots.forEach(root => allowRoot(root));
}));

ipcMain.handle('dedupe:session:put', (_event, raw: unknown) => exitWork.track(inSessionOrder(async () => {
  if (raw === null) return await fs.rm(sessionFile(), { force: true });
  const session = loadSession(raw);
  if (!session) return;
  assertAllowedPaths(session.roots);
  await writeCacheEntry(sessionFile(), Buffer.from(JSON.stringify(session)));
})));

// The search that was playing (src/playedSearch.ts), for the next launch. Of its
// own for the same reason: it holds the path of every photo it found.
const playedSearchFile = () => path.join(app.getPath('userData'), 'played-search.json');
const inPlayedOrder = createSerialQueue();

ipcMain.handle('played-search:get', () => inPlayedOrder(async () =>
  loadPlayedSearch(await fs.readFile(playedSearchFile(), 'utf8').then(JSON.parse).catch(() => null))));

ipcMain.handle('played-search:put', (_event, raw: unknown) => exitWork.track(inPlayedOrder(async () => {
  if (raw === null) return await fs.rm(playedSearchFile(), { force: true });
  const search = loadPlayedSearch(raw);
  if (!search) return;
  assertAllowedPaths(search.dirs);
  await writeCacheEntry(playedSearchFile(), Buffer.from(JSON.stringify(search)));
})));

// --------- Library metadata (favorites & tags, stored with the photos) ---------
// One at a time, in the order asked: two saves overlapping could land the
// older one last, and a load overlapping a save could read the file before it.
const inLibraryOrder = createSerialQueue();

ipcMain.handle('library:load', (_event, roots: string[]) =>
  inLibraryOrder(async () => loadLibraryMeta(assertAllowedPaths(roots))));

ipcMain.handle('library:save', (_event, roots: string[], meta: LibraryMeta) =>
  exitWork.track(inLibraryOrder(async () => saveLibraryMeta(assertAllowedPaths(roots), meta))));

/**
 * A cancel is matched to the scan it was meant for.
 *
 * A bare boolean would let a cancel arriving just as one scan finished abort
 * the next one — and since a repair kicks off a fresh scan, that is a
 * sequence the health panel produces on its own.
 */
let healthScanGeneration = 0;
let cancelledScanGeneration = -1;

ipcMain.handle('library:health:cancel', () => {
  cancelledScanGeneration = healthScanGeneration;
});

/**
 * Where the deep scan's "these pixels decoded" verdicts live between runs.
 *
 * Deliberately a file in userData rather than electron-store: the store
 * holds settings and is read whole at startup, while this can reach a couple
 * of megabytes on a large library. It is read once per deep scan and written
 * once at the end of one.
 */
const deepVerifyPath = () => path.join(app.getPath('userData'), 'deep-verify.json');

async function readDeepVerified(): Promise<DeepVerifyRecord> {
  try {
    return loadDeepVerifyCache(JSON.parse(await fs.readFile(deepVerifyPath(), 'utf8')));
  } catch {
    // No file yet, or one we cannot make sense of. Either way the scan just
    // does the work — a resume cache is never worth failing a scan over.
    return {};
  }
}

ipcMain.handle('library:health', async (_event, roots: string[], options?: { deep?: boolean }) => {
  // `deep` is read as a plain boolean rather than passed through, so nothing
  // the renderer sends can reach sharp or libheif as anything but a flag.
  const deep = options?.deep === true;
  const generation = ++healthScanGeneration;
  // Only a deep scan has anything to remember or to skip.
  const verified = deep ? createDeepVerifyCache(await readDeepVerified()) : undefined;

  const report = await scanLibraryHealth(assertAllowedPaths(roots), {
    deep,
    verified,
    isCancelled: () => cancelledScanGeneration === generation,
    onProgress: (done, total) => win?.webContents.send('library:health:progress', { done, total }),
  });

  // Written after a cancelled scan too — that is the whole point, since
  // discarding what a stopped scan had decoded is what made resuming cost
  // the full price again.
  if (verified?.dirty) {
    try {
      // By rename, like every other cache: cut off mid-write it was half a
      // file, and the next deep scan decoded the whole library again.
      await writeCacheEntry(deepVerifyPath(), Buffer.from(JSON.stringify(verified.entries())));
    } catch (err) {
      console.error('Could not save the deep-scan cache:', err);
    }
  }
  return report;
});

ipcMain.handle('library:health:repair', async (_event, roots: string[], action: 'remove-orphans' | 'quarantine-corrupt', paths: string[] = []) => {
  const safeRoots = assertAllowedPaths(roots);
  if (action === 'remove-orphans') {
    return { removed: await inLibraryOrder(() => removeOrphanedLibraryMeta(safeRoots)), quarantined: [], failed: [] };
  }
  if (action === 'quarantine-corrupt') {
    const failed: QuarantineFailure[] = [];
    const quarantined = await quarantineCorruptFiles(safeRoots, paths, f => failed.push(f));
    const removed = quarantined.length > 0 ? await inLibraryOrder(() => removeOrphanedLibraryMeta(safeRoots)) : [];
    logQuarantineFailures('quarantine-failed', failed);
    return { removed, quarantined, failed };
  }
  throw new Error('Unknown health repair action');
});

/** How many, and why — never which: the log carries no names. */
function logQuarantineFailures(event: string, failed: QuarantineFailure[]) {
  if (failed.length === 0) return;
  const reasons: Record<string, number> = {};
  for (const f of failed) reasons[f.reason] = (reasons[f.reason] ?? 0) + 1;
  appLog.write(event, { count: failed.length, reasons });
}

ipcMain.handle('library:health:export', async (_event, report: LibraryHealthReport) => {
  if (!win) return null;
  const result = await dialog.showSaveDialog(win, {
    title: 'Export Library Health Report',
    defaultPath: `photo-slap-health-${new Date().toISOString().slice(0, 10)}.csv`,
    filters: [{ name: 'CSV Report', extensions: ['csv'] }],
  });
  if (result.canceled || !result.filePath) return null;
  await fs.writeFile(result.filePath, healthReportToCsv(report), 'utf8');
  return result.filePath;
});

ipcMain.handle('quarantine:list', async (_event, roots: string[]) => {
  return await listQuarantinedFiles(assertAllowedPaths(roots));
});

ipcMain.handle('quarantine:restore', async (_event, roots: string[], paths: string[]) => {
  const failed: QuarantineFailure[] = [];
  const restored = await restoreQuarantinedFiles(assertAllowedPaths(roots), paths, f => failed.push(f));
  logQuarantineFailures('quarantine-restore-failed', failed);
  return { restored, failed };
});

ipcMain.handle('quarantine:delete', async (_event, roots: string[], paths: string[]) => {
  return await permanentlyDeleteQuarantinedFiles(assertAllowedPaths(roots), paths);
});

ipcMain.handle('quarantine:export', async (_event, roots: string[]) => {
  if (!win) return null;
  const entries = await listQuarantinedFiles(assertAllowedPaths(roots));
  const result = await dialog.showSaveDialog(win, {
    title: 'Export Quarantine Manifest',
    defaultPath: `photo-slap-quarantine-${new Date().toISOString().slice(0, 10)}.csv`,
    filters: [{ name: 'CSV Manifest', extensions: ['csv'] }],
  });
  if (result.canceled || !result.filePath) return null;
  await fs.writeFile(result.filePath, quarantineEntriesToCsv(entries), 'utf8');
  return result.filePath;
});

// --------- Space report: where a library's space goes ---------
// Every file under the roots, media or not, one stat each (spaceReport.ts).
// The roots go through the allowlist like every other path from the renderer.
ipcMain.handle('library:space', async (_event, roots: string[]) => {
  return await scanSpace(assertAllowedPaths(roots));
});

// --------- Clean up with mediate (mediateCleanup.ts) ---------
ipcMain.handle('mediate:status', () => mediateStatus());

// Quits once Terminal has the script: mediate will not start while this
// process holds the library's favorites and tags in memory. The quit flushes
// them like any other. Resolves to why it did not happen, when it did not.
ipcMain.handle('mediate:cleanup', async (_event, roots: string[], options: CleanupOptions): Promise<string | null> => {
  const folders = withoutNested(assertAllowedPaths(roots));
  const mediate = await mediateStatus();
  if (mediate.state !== 'ready') return 'mediate is not installed, or too old.';
  const chosen = {
    convert: options?.convert === true, rename: options?.rename === true, skipRejected: options?.skipRejected === true,
  };
  const failure = await openCleanup({
    command: mediate.command, folders, options: chosen, pid: process.pid,
    app: app.isPackaged ? appBundle(process.execPath) : null,
  }, app.getPath('userData'), file => shell.openPath(file));
  appLog.write('mediate-cleanup', { ...chosen, folders: folders.length, opened: failure === null });
  if (failure === null) app.quit();
  return failure;
});

// Basic file stats for the dedupe compare cards
ipcMain.handle('files:getInfo', async (_event, paths: string[]) => {
  const result: Record<string, { size: number; mtimeMs: number }> = {};
  await Promise.all(filterAllowedPaths(paths).map(async (p) => {
    try {
      const stat = await fs.stat(p);
      result[p] = { size: stat.size, mtimeMs: stat.mtimeMs };
    } catch {
      // unreadable — leave out
    }
  }));
  return result;
});

// --------- Original dimensions (the duplicate review's best pick) ---------
// From headers, never a decode: the grid asks this for a whole group at once,
// and the thumbnails it shows are display-sized variants whose dimensions say
// nothing about the original. A HEIC goes through the box reader, since the
// prebuilt sharp cannot open one; a file neither can read is left out, and the
// pick then falls through to file size.
ipcMain.handle('files:getDimensions', async (_event, paths: string[]) => {
  const result: Record<string, { w: number; h: number }> = {};
  await Promise.all(filterAllowedPaths(paths).map(async (p) => {
    try {
      if (isHeic(p)) {
        const structure = await inspectHeifStructure(p, (await fs.stat(p)).size);
        if (structure.kind === 'intact') result[p] = { w: structure.width, h: structure.height };
        return;
      }
      if (/\.bmp$/i.test(p)) {
        const structure = await inspectBmp(p);
        if (structure.kind === 'intact') result[p] = { w: structure.width, h: structure.height };
        return;
      }
      if (!isScalableImage(p) && !/\.gif$/i.test(p)) return;
      const { width, height, orientation } = await sharp(p).metadata();
      if (!width || !height) return;
      // Orientations 5-8 turn the photo on its side: shown as it will look.
      result[p] = orientation !== undefined && orientation >= 5 ? { w: height, h: width } : { w: width, h: height };
    } catch {
      // unreadable — leave out
    }
  }));
  return result;
});

// --------- Date-taken lookup (for date sorting) ---------
// Remembered across launches against each file's size:mtime, so a date sort
// reads a file's head once rather than at every start. See dateTaken.ts.
const dateCacheFile = openStampedCacheFile<number>(
  () => path.join(app.getPath('userData'), 'date-taken.json'),
  DATE_CACHE_VERSION,
  (value): value is number => typeof value === 'number' && Number.isFinite(value),
  { max: LIBRARY_SIZED_MAX_ENTRIES },
);

ipcMain.handle('files:getDates', async (_event, paths: string[]) => {
  const cache = await dateCacheFile.cache();
  const result = await lookupDates(filterAllowedPaths(paths), { cache });
  if (cache.dirty) dateCacheFile.scheduleFlush();
  return result;
});

// Where one was taken, for the grid's search. The date is in the same bytes, so it is remembered as well.
ipcMain.handle('file:readPlace', async (_event, filePath: string): Promise<Spot | null> => {
  if (!isAllowedPath(filePath)) return null;
  const dates = await dateCacheFile.cache();
  const spot = await readPlace(filePath, dates);
  // Megabytes for a large library, which is being read one file at a time.
  if (dates.dirty) dateCacheFile.scheduleFlush(60_000);
  return spot;
});

ipcMain.handle('upscale:plan', (_event, filePath: string, box: { w: number; h: number }) => {
  const checked = parseBox(`${box?.w}x${box?.h}`);
  return checked ? upscaled.plan(assertAllowedPath(filePath), checked) : { state: 'no' };
});

ipcMain.handle('upscale:save', (_event, filePath: string, key: string, dim: number, jpeg: Uint8Array) =>
  jpeg instanceof Uint8Array && upscaled.save(assertAllowedPath(filePath), key, dim, jpeg));

/**
 * Average colour of an image, for the ambient letterbox. Derived from the
 * existing 64px variant so HEIC decoding, the disk cache and the concurrency
 * cap all come for free; the 1x1 resize is then the arithmetic mean.
 *
 * Cached in memory keyed by path+mtime — three bytes per entry, so a large
 * library costs nothing and a re-edited file re-derives.
 */
const ambientColorCache = new Map<string, string>();
const AMBIENT_COLOR_CACHE_MAX = 20000;

ipcMain.handle('file:getAmbientColor', async (_event, filePath: string) => {
  try {
    const resolved = assertAllowedPath(filePath);
    const stat = await fs.stat(resolved);
    const key = `${resolved}:${stat.mtimeMs}`;
    const cached = ambientColorCache.get(key);
    if (cached) return cached;

    const { buffer } = await deriveImage(resolved, 64);
    const [r, g, b] = await sharp(buffer)
      .resize(1, 1, { fit: 'cover' })
      .removeAlpha()
      .raw()
      .toBuffer();
    const hex = `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`;

    if (ambientColorCache.size >= AMBIENT_COLOR_CACHE_MAX) {
      ambientColorCache.delete(ambientColorCache.keys().next().value!);
    }
    ambientColorCache.set(key, hex);
    return hex;
  } catch {
    return null; // undecodable or not allowlisted — caller falls back to black
  }
});

/**
 * EXIF for the info panel, without reading the whole photo to get it.
 *
 * This used to `readFile` the entire file — a 12 MP HEIC or a RAW-sized JPEG
 * allocated in full so a few dozen tags could be read off the front of it.
 * Every container puts its metadata ahead of the pixel data, and 256 KB is
 * the same window `fileDateTaken` has always read dates through: measured on
 * a 12 MB JPEG and a 6.5 MB HEIC, the head yields byte-identical tags.
 *
 * A format that trails its metadata would yield nothing, so an empty or
 * failed head parse falls back to the whole file rather than reporting a
 * photo as having no EXIF.
 */
type ExifTags = ReturnType<typeof ExifReader.load>;
/** A file with no EXIF; the handler turns this into the `null` it promises. */
const NO_EXIF = {} as ExifTags;

async function readExifTags(resolved: string): Promise<ExifTags> {
  const fh = await fs.open(resolved, 'r');
  let head: Buffer;
  let size: number;
  try {
    size = (await fh.stat()).size;
    const buf = Buffer.alloc(EXIF_HEAD_BYTES);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    head = buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }

  try {
    const tags = ExifReader.load(head);
    if (Object.keys(tags).length > 0) return tags;
  } catch {
    // fall through to the whole file
  }

  // Nothing in the head. Reading the rest is only worth it for a file that
  // could carry EXIF there at all, and only while it fits in main.
  if (!shouldReadWholeFile(resolved, size)) return NO_EXIF;
  return ExifReader.load(await fs.readFile(resolved));
}

ipcMain.handle('file:getExif', async (_event, filePath: string) => {
  try {
    const tags = await readExifTags(assertAllowedPath(filePath));
    // console.log('EXIF Tags for', filePath, Object.keys(tags)); // Debug log

    // Helper to get clean string
    const getString = (tag: any) => {
      if (!tag) return '';
      if (tag.description) return tag.description;
      if (tag.value) return Array.isArray(tag.value) ? tag.value.join(' ') : tag.value;
      return '';
    }

    const data = {
      make: getString(tags['Make']),
      model: getString(tags['Model']),
      lens: getString(tags['LensModel']) || getString(tags['Lens']) || getString(tags['LensInfo']),
      iso: getString(tags['ISOSpeedRatings']) || getString(tags['ISO']),
      aperture: getString(tags['FNumber']) || getString(tags['ApertureValue']),
      shutter: getString(tags['ExposureTime']) || getString(tags['ShutterSpeedValue']),
      focalLength: getString(tags['FocalLength']),
      date: getString(tags['DateTimeOriginal']) || getString(tags['CreateDate']),
    };

    // Only return if we have at least some data
    const hasData = Object.values(data).some(val => val !== '');
    return hasData ? data : null;
  } catch (e) {
    console.warn(`Failed to read EXIF for ${filePath}`, e);
    return null;
  }
});


// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
    win = null
  }
})

// What a quit must not cut off: a sidecar being written, a file on its way to
// the Trash. Held for that alone and briefly — usually milliseconds.
const EXIT_WORK_LIMIT_MS = 3000;
let exitWaited = false;

app.on('will-quit', event => {
  settings.close()
  mediaWatcher.close()
  // The delay may still be holding the last batch of a scan.
  for (const cache of [dateCacheFile, hashCacheFile, ...[...photoNotes.values()].map(n => n.file)]) {
    if (cache.pending) void exitWork.track(cache.flush())
  }
  if (exitWork.pending > 0 && !exitWaited) {
    exitWaited = true;
    event.preventDefault();
    void exitWork.settled(EXIT_WORK_LIMIT_MS).then(() => app.quit());
  }
})

app.on('activate', () => {
  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow()
  }
})

app.whenReady().then(async () => {
  protocol.handle('media', handleMediaRequest);
  applyContentSecurityPolicy();

  try {
    const imageCacheDir = path.join(app.getPath('userData'), 'image-cache');
    await fs.mkdir(imageCacheDir, { recursive: true });
    void imageDeriver.useCacheDir(imageCacheDir); // index what is there, then sweep
    // remove the pre-1.1.1 cache directory (superseded by image-cache)
    fs.rm(path.join(app.getPath('userData'), 'heic-cache'), { recursive: true, force: true }).catch(() => { });
  } catch {
    // cache disabled, transcoding still works
  }

  createWindow();

  // Quiet update check shortly after launch (packaged builds only)
  if (app.isPackaged) {
    setTimeout(() => checkForUpdates(false), 5000);
  }

  // Keep the "Send to Display" submenu in sync as displays (e.g. an
  // AirPlay-mirrored TV) come and go.
  screen.on('display-added', buildApplicationMenu);
  screen.on('display-removed', buildApplicationMenu);
});
