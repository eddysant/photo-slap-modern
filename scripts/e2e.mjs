#!/usr/bin/env node
// End-to-end test: launches the real app against a generated fixture folder
// and drives the renderer over the Chrome DevTools Protocol.
//
//   npm run test:e2e
//
// Notes:
// - NOT headless: an app window opens briefly on screen.
// - The app is single-instance; close any running photo-slap first.
// - Your settings are backed up and restored (the test forces the star wipe).
// - Requires Node >= 21 (built-in WebSocket).

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isolatedUserData } from './testUserData.mjs';
import sharp from 'sharp';

const PORT = 9333;
// Mirrors UNDO_WINDOW_MS in src/hooks/usePendingDeletes.ts
const UNDO_WINDOW_MS = 7000;
const PROJECT_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HEIC_SAMPLE_URL = 'https://nokiatech.github.io/heif/content/images/autumn_1440x960.heic';
const HEIC_W = 1440;
const HEIC_H = 960;

let failures = 0;
const check = (name, cond, detail = '') => {
    console.log(`  ${cond ? '✓' : '✗ FAIL:'} ${name}${detail ? ` — ${detail}` : ''}`);
    if (!cond) failures++;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
/**
 * Page-side: the smallest font size of any visible element that holds text
 * of its own, under `root`. The type scale floors at 10px (index.css); this
 * is the check that the floor holds on screen, not just in the stylesheet.
 */
const SMALLEST_TEXT = `(root => {
    let min = Infinity, what = '';
    for (const el of root.querySelectorAll('*')) {
        if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
        if (el.offsetParent === null) continue;
        const px = parseFloat(getComputedStyle(el).fontSize);
        if (px < min) { min = px; what = (el.className || el.tagName) + ': ' + el.textContent.trim().slice(0, 30); }
    }
    return { min, what };
})`;

// ---------- fixture ----------
/**
 * Every fixture lives on a throwaway disk image, not in the system temp
 * folder. The run deletes files for real — that is what it is checking — and
 * a file deleted from the startup disk goes to the user's own Trash, where
 * every run left a handful of generated photos for them to find. A file on
 * another volume goes to that volume's `.Trashes`, which disappears with the
 * image when it is detached. `-nobrowse` keeps it out of Finder and off the
 * desktop, and `-owners on` makes permissions real, which the read-only
 * folder checks depend on. Not macOS: the temp folder, as before.
 */
let fixtureVolume = null;
async function makeFixtureVolume() {
    if (process.platform !== 'darwin') return os.tmpdir();
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-e2e-volume-'));
    const image = path.join(base, 'fixtures.sparseimage');
    const mount = path.join(base, 'mnt');
    await fs.mkdir(mount);
    const made = spawnSync('hdiutil', ['create', '-quiet', '-size', '1g', '-type', 'SPARSE', '-fs', 'APFS', '-volname', 'photo-slap-e2e', image]);
    const attached = made.status === 0 && spawnSync('hdiutil', ['attach', '-quiet', '-nobrowse', '-owners', 'on', '-mountpoint', mount, image]).status === 0;
    if (!attached) {
        console.warn('Could not make a disk image for the fixtures; using the temp folder, so deleted fixtures will land in your Trash');
        await fs.rm(base, { recursive: true, force: true });
        return os.tmpdir();
    }
    fixtureVolume = { base, mount };
    // A run that dies still lets go of the image; the folder it was in is
    // temp space either way.
    process.on('exit', () => {
        spawnSync('hdiutil', ['detach', '-quiet', '-force', mount]);
    });
    return mount;
}
const FIXTURE_ROOT = await makeFixtureVolume();

/** Regular files under a Trash folder, one per inode. */
async function countTrash(dir) {
    const seen = new Set();
    const walk = async d => {
        let list;
        try { list = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
        for (const e of list) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) await walk(p);
            else if (e.isFile() && e.name !== '.DS_Store') { const st = await fs.lstat(p); seen.add(`${st.dev}:${st.ino}`); }
        }
    };
    await walk(dir);
    return seen.size;
}

async function makeFixture() {
    const dir = await fs.mkdtemp(path.join(FIXTURE_ROOT, 'photo-slap-e2e-'));

    const svg = (grad, shape) => `<svg width="800" height="600" xmlns="http://www.w3.org/2000/svg">
      <defs><linearGradient id="g" ${grad}><stop offset="0" stop-color="#ff004c"/><stop offset="1" stop-color="#001122"/></linearGradient></defs>
      <rect width="800" height="600" fill="url(#g)"/>${shape}</svg>`;

    // Structured images: a solid color has nothing in it to compare.
    const a = svg('x1="0" y1="0" x2="1" y2="1"', '<circle cx="250" cy="200" r="120" fill="#fff"/><rect x="450" y="350" width="250" height="180" fill="#000"/>');
    const b = svg('x1="1" y1="0" x2="0" y2="1"', '<polygon points="400,80 550,500 250,500" fill="#ff0"/>');

    await sharp(Buffer.from(a)).jpeg({ quality: 92 }).toFile(path.join(dir, 'a.jpg'));
    await fs.copyFile(path.join(dir, 'a.jpg'), path.join(dir, 'a-copy.jpg')); // exact duplicate
    await sharp(path.join(dir, 'a.jpg')).resize(400, 300).jpeg({ quality: 85 }).toFile(path.join(dir, 'a-small.jpg')); // similar
    await sharp(Buffer.from(b)).png().toFile(path.join(dir, 'b.png'));

    // Deterministic mtimes for the date-sort checks (none of these carry EXIF)
    await fs.utimes(path.join(dir, 'a.jpg'), new Date('2000-01-01'), new Date('2000-01-01'));
    await fs.utimes(path.join(dir, 'a-copy.jpg'), new Date('2001-01-01'), new Date('2001-01-01'));
    await fs.utimes(path.join(dir, 'a-small.jpg'), new Date('2002-01-01'), new Date('2002-01-01'));
    await fs.utimes(path.join(dir, 'b.png'), new Date('2099-01-01'), new Date('2099-01-01'));

    // HEIC sample. Generated locally with `sips` where that exists, because
    // the remote sample has gone 404 once already and took the HEIC checks
    // with it silently — the one path in the app Chromium cannot decode by
    // itself deserves better than coverage that depends on someone else's
    // web server.
    let heicPath = null;
    const localHeic = path.join(dir, 'autumn.heic');
    if (process.platform === 'darwin') {
        const seed = path.join(dir, '.heic-seed.jpg');
        await sharp({ create: { width: HEIC_W, height: HEIC_H, channels: 3, background: { r: 200, g: 90, b: 40 } } })
            .jpeg().toFile(seed);
        const conv = spawnSync('sips', ['-s', 'format', 'heic', seed, '--out', localHeic]);
        await fs.rm(seed, { force: true });
        if (conv.status === 0) heicPath = localHeic;
    }
    if (!heicPath) {
        try {
            const res = await fetch(HEIC_SAMPLE_URL, { signal: AbortSignal.timeout(15000) });
            if (res.ok) {
                heicPath = localHeic;
                await fs.writeFile(heicPath, Buffer.from(await res.arrayBuffer()));
            }
        } catch { /* offline */ }
    }
    if (!heicPath) console.log('  (no HEIC sample — skipping HEIC checks)');

    // Two encodes of the same clip, for video frame-matching (optional — needs ffmpeg)
    let hasVideos = false;
    const clip = path.join(dir, 'clip.mp4');
    const gen = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=10', '-pix_fmt', 'yuv420p', clip]);
    if (gen.status === 0) {
        const re = spawnSync('ffmpeg', ['-v', 'error', '-i', clip, '-vf', 'scale=160:120', '-b:v', '100k', path.join(dir, 'clip-small.mp4')]);
        hasVideos = re.status === 0;
    }
    if (!hasVideos) console.log('  (no ffmpeg — skipping video-similarity checks)');

    return { dir, heicPath, hasVideos };
}

/**
 * A separate library for the "the show must keep moving" checks, opened via a
 * second app launch so it can't perturb the counts every other check uses.
 * The middle file is an .mp4 the decoder cannot possibly play.
 */
async function makeResilienceFixture() {
    const dir = await fs.mkdtemp(path.join(FIXTURE_ROOT, 'photo-slap-e2e-broken-'));
    const tile = (color) => `<svg width="400" height="300" xmlns="http://www.w3.org/2000/svg"><rect width="400" height="300" fill="${color}"/></svg>`;
    await sharp(Buffer.from(tile('#0af'))).jpeg().toFile(path.join(dir, '1-first.jpg'));
    // Valid extension, garbage bytes: exactly the corrupt/undecodable video
    // that used to leave the slideshow parked forever.
    await fs.writeFile(path.join(dir, '2-broken.mp4'), Buffer.alloc(4096, 0x41));
    await sharp(Buffer.from(tile('#fa0'))).jpeg().toFile(path.join(dir, '3-last.jpg'));
    // Valid extension, garbage bytes. Unlike a deleted file this can never be
    // served from a cache, so the "skip what cannot be displayed" check is
    // never satisfied by a stale decode.
    await fs.writeFile(path.join(dir, '9-corrupt.jpg'), Buffer.alloc(3072, 0x5a));
    // A playable clip, for the re-render/listener-churn measurement. Video
    // timeupdate events are the app's highest-frequency render driver.
    const playable = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi',
        '-i', 'testsrc=duration=6:size=320x240:rate=10', '-pix_fmt', 'yuv420p',
        path.join(dir, '4-playable.mp4')]);
    // A QuickTime container, the format an iPhone shares. H.264 rather than
    // HEVC on purpose: HEVC decoding is hardware-dependent, and this check
    // should answer "is .mov wired up" on every machine rather than "does
    // this machine have an HEVC decoder".
    const phone = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi',
        '-i', 'testsrc=duration=4:size=320x240:rate=10', '-c:v', 'libx264',
        '-pix_fmt', 'yuv420p', path.join(dir, '5-phone.mov')]);
    return { dir, hasPlayable: playable.status === 0, hasMov: phone.status === 0 };
}

// ---------- CDP ----------
async function waitForPage(timeoutMs = 60000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
            const page = targets.find(t => t.type === 'page' && !t.url.startsWith('devtools'));
            if (page) return page;
        } catch { /* not up yet */ }
        await sleep(500);
    }
    throw new Error('App page never appeared on the debug port (is another photo-slap instance holding the single-instance lock?)');
}

/**
 * A step that waits on the page longer than this has hung, and fails. A run
 * once sat for ten hours on one evaluate after the renderer died: the
 * websocket stayed open, the promise never settled, and nothing said so.
 * (CDP's own `timeout` only bounds synchronous evaluation, not an awaited
 * promise.) The slowest real step — a deep health scan — is well inside it.
 */
const STEP_TIMEOUT_MS = 120_000;

/**
 * Unplug a disk image. Judged by whether the volume went, not by hdiutil's
 * exit code: on a loaded hosted Mac it reported failure for a volume the app
 * had already seen disappear.
 */
async function unplugVolume(mount, inside) {
    for (let attempt = 0; attempt < 3; attempt++) {
        spawnSync('hdiutil', ['detach', '-quiet', '-force', mount]);
        for (let i = 0; i < 20; i++) {
            if (!fsSync.existsSync(inside)) return true;
            await sleep(100);
        }
    }
    return false;
}

function connect(page) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        const pending = new Map();
        let msgId = 0;
        // Settle every waiting step at once, with the reason, when the page
        // goes away underneath them.
        const failAll = reason => {
            for (const [id, settle] of pending) { pending.delete(id); settle({ failed: reason }); }
        };
        ws.onopen = () => {
            // Chromium tells us when the renderer dies; ask it to.
            ws.send(JSON.stringify({ id: ++msgId, method: 'Inspector.enable' }));
            resolve({
                evaluate: expression => new Promise((res, rej) => {
                    const id = ++msgId;
                    const timer = setTimeout(() => {
                        if (!pending.has(id)) return;
                        pending.delete(id);
                        rej(new Error(`a step waited on the page for ${STEP_TIMEOUT_MS / 1000}s and never finished (hung, or the renderer is gone)`));
                    }, STEP_TIMEOUT_MS);
                    pending.set(id, msg => {
                        clearTimeout(timer);
                        if (msg.failed) rej(new Error(msg.failed));
                        else if (msg.result?.exceptionDetails) rej(new Error(JSON.stringify(msg.result.exceptionDetails)));
                        else res(msg.result?.result?.value);
                    });
                    ws.send(JSON.stringify({
                        id, method: 'Runtime.evaluate',
                        params: { expression, awaitPromise: true, returnByValue: true, timeout: 60000 },
                    }));
                }),
                /** Any other CDP command — screenshots, for the checks that need real pixels. */
                send: (method, params = {}) => new Promise((res, rej) => {
                    const id = ++msgId;
                    const timer = setTimeout(() => {
                        if (!pending.has(id)) return;
                        pending.delete(id);
                        rej(new Error(`${method} never answered`));
                    }, STEP_TIMEOUT_MS);
                    pending.set(id, msg => {
                        clearTimeout(timer);
                        if (msg.failed) rej(new Error(msg.failed));
                        else if (msg.error) rej(new Error(JSON.stringify(msg.error)));
                        else res(msg.result);
                    });
                    ws.send(JSON.stringify({ id, method, params }));
                }),
                close: () => ws.close(),
            });
        };
        ws.onerror = reject;
        ws.onclose = () => failAll('the connection to the page closed mid-step');
        ws.onmessage = ev => {
            const msg = JSON.parse(ev.data);
            if (msg.method === 'Inspector.targetCrashed') {
                failAll('the renderer crashed (Inspector.targetCrashed)');
                return;
            }
            if (msg.id && pending.has(msg.id)) {
                pending.get(msg.id)(msg);
                pending.delete(msg.id);
            }
        };
    });
}

// ---------- main ----------
const { dir: fixture, heicPath, hasVideos } = await makeFixture();
const fixtureCount = (await fs.readdir(fixture)).length;

// A settings folder of this run's own (testUserData.mjs): the user's real
// settings and caches are never touched, and their own photo-slap can stay
// open — the single-instance lock lives in the settings folder too.
const userData = isolatedUserData('e2e');
const cfg = userData.cfg;
await fs.mkdir(path.dirname(cfg), { recursive: true });
/**
 * A quick-move target inside the library, which is where they usually are.
 * Pressing `1` has to carry the photo's favorite and tags across with it —
 * a quick-move is not a delete, and the sidecar write that follows is what
 * made getting this wrong permanent. Only a filesystem read can say so.
 */
const quickMoveDir = path.join(fixture, 'Keep');
await fs.mkdir(quickMoveDir, { recursive: true });
/**
 * And one on another drive. The fixture lives on a disk image, so a folder
 * on the startup disk is a real cross-drive move: a copy, not a rename.
 */
const offDriveDir = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-e2e-offdrive-'));
process.on('exit', () => { try { fsSync.rmSync(offDriveDir, { recursive: true, force: true }); } catch { /* best effort */ } });
await fs.writeFile(cfg, JSON.stringify({
    shortcutsHintSeen: true, // the first-run hint has its own check, in the last launch
    transitionStyle: 'star', isShuffle: false, mediaFilter: 'both', sortOrder: 'name',
    isKenBurns: false, isExifEnabled: false, isSmart: false, slideDuration: 3000,
    quickMoveFolders: [quickMoveDir, offDriveDir, null],
    // Stated rather than left to the default. The remote check *toggles* the
    // checkbox, so it only passes from off — seeded on, the click would stop
    // the server and the check would sit waiting for a URL that never comes.
    remoteEnabled: false,
}));

let appLog = '';
let child;

// The app is single-instance, so opening a different library means a full
// relaunch rather than a second process.
function launchApp(dir, env = {}) {
    const proc = spawn('npm', ['run', 'dev'], {
        cwd: PROJECT_ROOT,
        // Off-screen and never focused: these runs take minutes and the
        // window has no business interrupting whatever the user is doing.
        env: {
            ...process.env,
            // No folder: a launch the way a login item makes one, with no arguments.
            PHOTO_SLAP_DIR: dir ?? '',
            PHOTO_SLAP_DEBUG_PORT: String(PORT),
            PHOTO_SLAP_UNOBTRUSIVE: '1',
            ...userData.env,
            ...env,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
    });
    proc.stdout.on('data', d => { appLog += d; });
    proc.stderr.on('data', d => { appLog += d; });
    return proc;
}

/** Electron's main process, among everything a launch started. */
function mainPidOf(proc) {
    return Number(spawnSync('pgrep', ['-g', String(proc.pid), '-f', 'MacOS/Electron '], { encoding: 'utf8' })
        .stdout.trim().split('\n')[0]) || null;
}

async function shutdownApp(proc) {
    if (!proc) return;
    // Wait for every process in the launch's group to be gone, not for the
    // debug port to go quiet. An app in the middle of quitting stops
    // answering the port well before it exits, and still holds the port and
    // the single-instance lock — so the next launch started inside that
    // window, failed to bind the port, and was left running in the
    // background with nothing attached to it.
    const groupAlive = () => {
        try { process.kill(-proc.pid, 0); return true; } catch { return false; }
    };
    const waitFor = async (gone, ms) => {
        for (let t = 0; t < ms; t += 250) { if (gone()) return true; await sleep(250); }
        return gone();
    };
    // Signal Electron's main process alone, the way ⌘Q, a logout or a
    // `kill` would. Signalling the whole group also killed the renderer and
    // GPU helpers mid-quit, and Electron 45 then abandons the quit: the
    // window is gone, and on macOS a windowless app stays running by design.
    // A stack sample showed exactly that — an idle event loop, nothing
    // stuck. The group (npm, Vite) is cleared up once the app is gone.
    const mainPid = mainPidOf(proc);
    if (mainPid) {
        try { process.kill(mainPid, 'SIGTERM'); } catch { /* already gone */ }
        await waitFor(() => { try { process.kill(mainPid, 0); return false; } catch { return true; } }, 15000);
    }
    try { process.kill(-proc.pid, 'SIGTERM'); } catch { return; }
    if (await waitFor(() => !groupAlive(), 10000)) return;
    // Still there: the app ignored the signal. Kill it so the run can carry
    // on — and fail, because an app that will not quit is a bug.
    try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* gone after all */ }
    await sleep(500);
    throw new Error('the app was still running after SIGTERM');
}

/**
 * Wait for the app to open its folder: for a file counter, ending in `total`
 * if one is given. Returns the counter it last saw. Until then every file is
 * still a 403, so a check that goes ahead fails on something else entirely.
 * It took a hosted Mac 18 seconds once, and past the 20 allowed another time.
 */
const SHOW_TIMEOUT_MS = 90_000;
async function waitForShow(conn, total = '') {
    const deadline = Date.now() + SHOW_TIMEOUT_MS;
    let counter;
    do {
        // Nothing comes back from a page that is just reloading.
        counter = (await conn.evaluate(`document.querySelector('.file-info')?.textContent ?? ''`) ?? '').trim();
        if (counter && counter.includes(total)) return counter;
        await sleep(500);
    } while (Date.now() < deadline);
    if (!counter) throw new Error(`the app did not open its folder within ${SHOW_TIMEOUT_MS / 1000}s`);
    return counter;
}

/** Connect and wait for the slideshow to show a file counter. */
async function attach() {
    const cdpConn = await connect(await waitForPage());
    await waitForShow(cdpConn);
    return cdpConn;
}

console.log('Launching app against', fixture);
child = launchApp(fixture);

let cdp = null;
let brokenFixture = null;
let shuffleFixture = null;
let sidecarFixture = null;
let deepFixture = null;
let trashFailFixture = null;
let exactFixture = null;
let placeFixture = null;
let bulkFixture = null;
let wipeFixture = null;
let autoplayFixture = null;
let jumpFixture = null;
let shotsFixture = null;
let mediateFixture = null;
let realFixture = null;
let dropoutBase = null;
let blankVideoFixture = null;
let lateBase = null;
let lateVolume = null;
try {
    const page = await waitForPage();
    cdp = await connect(page);

    await waitForShow(cdp);

    console.log('media:// protocol');
    const jpgUrl = `media://local${path.join(fixture, 'a.jpg').split('/').map(encodeURIComponent).join('/')}`;
    const base = await cdp.evaluate(`(async () => {
        const img = document.querySelector('img.media-element');
        let forbidden = 0;
        try { forbidden = (await fetch('media://local/definitely/not/allowed.jpg')).status; } catch { forbidden = -1; }
        const ranged = await fetch(${JSON.stringify(jpgUrl)}, { headers: { Range: 'bytes=0-99' } });
        const scaledBmp = await createImageBitmap(await (await fetch(${JSON.stringify(jpgUrl)} + '?w=512')).blob());
        return JSON.stringify({
            counter: document.querySelector('.file-info')?.textContent ?? '',
            naturalWidth: img?.naturalWidth ?? 0,
            slideUsesDisplayVariant: (img?.src ?? '').includes('?w='),
            forbidden,
            range: { status: ranged.status, length: (await ranged.arrayBuffer()).byteLength, contentRange: ranged.headers.get('content-range') },
            scaled: { w: scaledBmp.width, h: scaledBmp.height },
        });
    })()`).then(JSON.parse);
    check('slideshow auto-opened the fixture', base.counter === `1 / ${fixtureCount}`, base.counter);
    check('image rendered through media://', base.naturalWidth > 0, `naturalWidth=${base.naturalWidth}`);
    check('path outside allowed roots is 403', base.forbidden === 403, `status=${base.forbidden}`);

    // A symlink inside the opened folder is the other way out of it, and
    // `resolve()` alone never caught it. Unit tests cover isAllowedPath;
    // this is the protocol the renderer actually goes through.
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-e2e-outside-'));
    try {
        await fs.writeFile(path.join(outsideDir, 'secret.jpg'), 'not yours');
        await fs.symlink(path.join(outsideDir, 'secret.jpg'), path.join(fixture, 'escape.jpg'));
        await fs.symlink(outsideDir, path.join(fixture, 'elsewhere'));
        const url = p => `media://local${p.split('/').map(encodeURIComponent).join('/')}`;
        const linked = await cdp.evaluate(`(async () => {
            const status = async u => { try { return (await fetch(u)).status; } catch { return -1; } };
            return JSON.stringify({
                viaFileLink: await status(${JSON.stringify(url(path.join(fixture, 'escape.jpg')))}),
                viaDirLink: await status(${JSON.stringify(url(path.join(fixture, 'elsewhere', 'secret.jpg')))}),
                real: await status(${JSON.stringify(jpgUrl)}),
            });
        })()`).then(JSON.parse);
        check('a file linked out of the opened folder is 403', linked.viaFileLink === 403, `status=${linked.viaFileLink}`);
        check('a directory linked out of the opened folder is 403', linked.viaDirLink === 403, `status=${linked.viaDirLink}`);
        check('and real files are still served', linked.real === 200, `status=${linked.real}`);
    } finally {
        await fs.rm(path.join(fixture, 'escape.jpg'), { force: true });
        await fs.rm(path.join(fixture, 'elsewhere'), { force: true });
        await fs.rm(outsideDir, { recursive: true, force: true });
    }
    check('byte-range requests get 206 partial content',
        base.range.status === 206 && base.range.length === 100 && /^bytes 0-99\//.test(base.range.contentRange ?? ''),
        `${base.range.status} ${base.range.contentRange}`);
    check('?w=512 serves a downscaled variant', base.scaled.w === 512 && base.scaled.h === 384, `${base.scaled.w}x${base.scaled.h}`);
    check('slideshow paints display-sized images', base.slideUsesDisplayVariant === true);

    // A slide is sized to the photo inside the window, not to the window's
    // longest side: a portrait photo on a landscape screen fills the height
    // and needs a fraction of the width. Two portraits — one stored upright,
    // one stored landscape and turned by EXIF, the way a phone writes it —
    // asked for in a wide, short box. Dot-named so the scanner and the
    // watcher leave them out of the show.
    {
        const upright = path.join(fixture, '.fit-upright.jpg');
        const turned = path.join(fixture, '.fit-turned.jpg');
        await sharp({ create: { width: 1800, height: 2400, channels: 3, background: '#3a6ea5' } }).jpeg().toFile(upright);
        await sharp({ create: { width: 2400, height: 1800, channels: 3, background: '#a53a6e' } }).jpeg().withMetadata({ orientation: 6 }).toFile(turned);
        // The same photo as a HEIC: Apple's encoder stores it landscape with an
        // `irot` to turn it, as an iPhone does, and the decoder turns it back.
        const turnedHeic = path.join(fixture, '.fit-turned.heic');
        let heicMade = false;
        if (process.platform === 'darwin') {
            heicMade = spawnSync('sips', ['-s', 'format', 'heic', turned, '--out', turnedHeic], { stdio: 'ignore' }).status === 0;
        }
        try {
            const url = p => `media://local${p.split('/').map(encodeURIComponent).join('/')}`;
            const fit = await cdp.evaluate(`(async () => {
                const size = async u => { const b = await createImageBitmap(await (await fetch(u)).blob()); return b.width + 'x' + b.height; };
                return JSON.stringify({
                    slideSrc: document.querySelector('img.media-element')?.src ?? '',
                    upright: await size(${JSON.stringify(url(upright))} + '?w=4096&box=4096x1024'),
                    turned: await size(${JSON.stringify(url(turned))} + '?w=4096&box=4096x1024'),
                    noBox: await size(${JSON.stringify(url(upright))} + '?w=2048'),
                    heic: ${heicMade} ? await size(${JSON.stringify(url(turnedHeic))} + '?w=4096&box=4096x1024') : null,
                });
            })()`).then(JSON.parse);
            check('a slide asks for the window box as well as its longest side', /[?&]w=\d+&box=\d+x\d+$/.test(fit.slideSrc), fit.slideSrc.split('?')[1] ?? fit.slideSrc);
            check('a portrait photo in a wide box is sized by the height it fills', fit.upright === '768x1024', fit.upright);
            check('and so is one turned upright by EXIF', fit.turned === '768x1024', fit.turned);
            check('a request without a box is sized as before', fit.noBox === '1536x2048', fit.noBox);
            if (process.platform === 'darwin') {
                check('and so is a HEIC turned upright by irot', fit.heic === '768x1024', fit.heic ?? 'sips made no HEIC');
            }
        } finally {
            await fs.rm(upright, { force: true });
            await fs.rm(turned, { force: true });
            await fs.rm(turnedHeic, { force: true });
        }
    }

    if (heicPath) {
        console.log('HEIC transcoding');
        const heic = await cdp.evaluate(`(async () => {
            const res = await fetch(${JSON.stringify(`media://local${heicPath.split('/').map(encodeURIComponent).join('/')}`)});
            const blob = await res.blob();
            const bmp = await createImageBitmap(blob);
            return JSON.stringify({ status: res.status, type: res.headers.get('content-type'), w: bmp.width, h: bmp.height });
        })()`).then(JSON.parse);
        check('HEIC served as JPEG', heic.status === 200 && heic.type === 'image/jpeg', `${heic.status} ${heic.type}`);
        check('HEIC decodes to full-size image', heic.w === HEIC_W && heic.h === HEIC_H, `${heic.w}x${heic.h}`);
    }

    console.log('star wipe');
    const wipe = await cdp.evaluate(`(async () => {
        // The settings drawer is now sectioned and animated. Open it once and
        // wait for the persisted transition control to confirm hydration.
        document.querySelector('button[title="Settings"]').click();
        let configured = false;
        for (let i = 0; i < 20; i++) {
            const select = [...document.querySelectorAll('select')]
                .find(s => [...s.options].some(o => o.value === 'star'));
            if (select?.value === 'star') { configured = true; break; }
            await new Promise(r => setTimeout(r, 100));
        }
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await new Promise(r => setTimeout(r, 400));
        // Warm-up transition: the very first slide mounted under the default
        // transition (settings hydrate async), so it has no star clip yet.
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
        await new Promise(r => setTimeout(r, 1000));
        // Until it is over: pressed again mid-wipe, the slide it was replacing
        // is still there too, which is three and not the two asked about.
        for (let i = 0; i < 100 && document.querySelectorAll('.viewer-container > div').length > 1; i++) await new Promise(r => setTimeout(r, 100));
        let drawn = 0, counting = true;
        const count = () => { drawn++; if (counting) requestAnimationFrame(count); };
        count();
        // A hosted Mac can stop drawing for half a second, and a wipe it drew
        // nothing of says nothing about the wipe: go back and take it again.
        let samples = [], frames = 0, takes = 0;
        while (takes < 4 && frames < 7) {
            if (takes++ > 0) {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
                await new Promise(r => setTimeout(r, 1000));
                for (let i = 0; i < 100 && document.querySelectorAll('.viewer-container > div').length > 1; i++) await new Promise(r => setTimeout(r, 100));
            }
            samples = [];
            const drawnAt = new Set();
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
            for (let i = 0; i < 9; i++) {
                await new Promise(r => setTimeout(r, 60));
                const slides = document.querySelectorAll('.viewer-container > div');
                drawnAt.add(drawn);
                samples.push({
                    at: Math.round(performance.now()), mounted: slides.length, clips: [...slides].map(el => getComputedStyle(el).clipPath),
                    photos: [...slides].map(el => el.querySelector('.media-element')?.alt ?? '?').join('+'),
                });
            }
            frames = drawnAt.size;
        }
        counting = false;
        return JSON.stringify({ configured, samples, frames, takes });
    })()`).then(JSON.parse);
    check('star transition setting hydrated', wipe.configured);
    const midWipe = wipe.samples.filter(s => s.mounted === 2);
    const incoming = midWipe.map(s => s.clips[1]).filter(c => c?.startsWith('polygon'));
    check('both slides mounted during the wipe', midWipe.length >= 5, `${midWipe.length}/9 samples${midWipe.length >= 5 ? '' : `: ${wipe.samples.map(s => `${s.at}ms ${s.photos}`).join(', ')}`}`);
    check('incoming clip-path interpolates', new Set(incoming).size >= 4, `${new Set(incoming).size} distinct shapes; ${wipe.frames} of 9 samples on a new frame, take ${wipe.takes}`);
    check('outgoing slide keeps full-star clip', midWipe.every(s => s.clips[0]?.includes('-150%')));

    console.log('transition speed');
    // The pure scaling is unit-tested; what that cannot show is that the
    // setting reaches framer-motion at all. Time a real star wipe from the
    // keypress until the outgoing slide unmounts, at Normal and then at the
    // fastest setting, driving the same <select> a user would.
    const speed = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const wipeMs = async (key = 'ArrowRight') => {
            const t0 = performance.now();
            window.dispatchEvent(new KeyboardEvent('keydown', { key }));
            // Wait for the second slide to appear, then for it to go again.
            let both = false;
            for (let i = 0; i < 400; i++) {
                await sleep(10);
                const slides = document.querySelectorAll('.viewer-container > div').length;
                if (slides > 1) both = true;
                else if (both) break;
            }
            return performance.now() - t0;
        };
        // The quickest of three: a hosted Mac can stop for half a second, which
        // makes a fast wipe look slow, and nothing makes a slow one look fast.
        // Forward, back and forward, to end up one slide on.
        const quickest = async () => {
            const takes = [];
            for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowRight']) takes.push(Math.round(await wipeMs(key)));
            return { ms: Math.min(...takes), takes };
        };
        const setSpeed = async (value) => {
            document.querySelector('button[title="Settings"]').click();
            await sleep(400);
            const select = [...document.querySelectorAll('select')]
                .find(s => [...s.options].some(o => o.value === 'instant'));
            if (!select) return false;
            Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set.call(select, value);
            select.dispatchEvent(new Event('change', { bubbles: true }));
            await sleep(200);
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
            await sleep(400);
            return true;
        };
        const found = await setSpeed('normal');
        await wipeMs();                       // warm up
        const normal = await quickest();
        if (!await setSpeed('instant')) return JSON.stringify({ found: false });
        await wipeMs();
        const instant = await quickest();
        await setSpeed('normal');             // leave the show as later checks expect
        return JSON.stringify({ found, normal, instant });
    })()`).then(JSON.parse);
    check('the options panel offers a transition speed', speed.found);
    check(
        'the fastest setting really does run the wipe faster',
        speed.instant?.ms < speed.normal?.ms * 0.6,
        `normal ${speed.normal?.takes.join('/')}ms -> instant ${speed.instant?.takes.join('/')}ms`,
    );

    console.log('directional slide transition');
    const dir = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        // Switch the transition style to "slide"
        document.querySelector('button[title="Settings"]').click();
        await sleep(400);
        const select = [...document.querySelectorAll('select')]
            .find(s => [...s.options].some(o => o.value === 'star'));
        Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set.call(select, 'slide');
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(200);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await sleep(400);

        // Sample the outgoing slide's translateX right after a nav keypress:
        // forward should move left (negative), backward should move right.
        const waitIdle = async () => {
            for (let i = 0; i < 40; i++) {
                const els = document.querySelectorAll('.viewer-container > div');
                if (els.length === 1) {
                    const t = getComputedStyle(els[0]).transform;
                    if (t === 'none' || Math.abs(new DOMMatrix(t).m41) < 1) return;
                }
                await sleep(100);
            }
        };
        let drawn = 0, counting = true;
        const count = () => { drawn++; if (counting) requestAnimationFrame(count); };
        count();
        const sampleExitX = async (key, back) => {
            // As with the star wipe: taken again if the machine drew too little.
            let xs = [], frames = 0;
            for (let take = 0; take < 4 && frames < 4; take++) {
                if (take > 0) {
                    await waitIdle();
                    window.dispatchEvent(new KeyboardEvent('keydown', { key: back }));
                    await sleep(1000);
                }
                await waitIdle(); // don't dispatch mid-transition
                window.dispatchEvent(new KeyboardEvent('keydown', { key }));
                xs = [];
                const drawnAt = new Set();
                for (let i = 0; i < 6; i++) {
                    await sleep(45);
                    drawnAt.add(drawn);
                    const els = document.querySelectorAll('.viewer-container > div');
                    for (const el of els) xs.push(new DOMMatrix(getComputedStyle(el).transform).m41);
                }
                frames = drawnAt.size;
            }
            return xs;
        };
        const forward = await sampleExitX('ArrowRight', 'ArrowLeft');
        const backward = await sampleExitX('ArrowLeft', 'ArrowRight');
        counting = false;
        return JSON.stringify({ forward, backward });
    })()`).then(JSON.parse);
    check('forward exit slides left', Math.min(...dir.forward) < -50, `min x=${Math.min(...dir.forward).toFixed(0)}`);
    check('backward exit slides right (reversed)', Math.max(...dir.backward) > 50, `max x=${Math.max(...dir.backward).toFixed(0)}`);

    console.log('the newer transitions');
    /*
     * Measured on real frames, not trusted from the variants: framer-motion
     * does not tween `filter` here, and these lean on what it does tween —
     * clip-path shapes, transforms, and a CSS variable feeding a layer. Each
     * style gets a forward step to arm it (the style applies to the *next*
     * change) and a sampled step back, so the slideshow ends where it began.
     */
    const transitionsSeen = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const choose = async style => {
            document.querySelector('button[title="Settings"]').click();
            await sleep(400);
            const select = [...document.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'star'));
            Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set.call(select, style);
            select.dispatchEvent(new Event('change', { bubbles: true }));
            await sleep(200);
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
            await sleep(400);
        };
        let drawn = 0;
        const count = () => { drawn++; requestAnimationFrame(count); };
        count();
        const out = {};
        for (const style of ['iris', 'blinds', 'crtOff', 'vhs', 'crt']) {
            await choose(style);
            // A hosted Mac can stop drawing for half a second, and a change it
            // drew nothing of says nothing about the style: take that one again.
            let samples = [], frames = 0, takes = 0;
            while (takes < 4 && frames < 8) {
                takes++;
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
                await sleep(1400);
                samples = [];
                const drawnAt = new Set();
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
                for (let i = 0; i < 30; i++) {
                    await sleep(30);
                    const slides = [...document.querySelectorAll('.viewer-container > .slide-frame')];
                    if (i < 15) drawnAt.add(drawn); // while the change is on screen
                    samples.push(slides.map(el => ({
                        clip: getComputedStyle(el).clipPath,
                        tf: getComputedStyle(el).transform,
                        sy: new DOMMatrix(getComputedStyle(el).transform).d,
                        flash: parseFloat(getComputedStyle(el, '::after').opacity),
                        glow: parseFloat(getComputedStyle(el, '::before').opacity),
                        shadow: getComputedStyle(el).boxShadow,
                    })));
                }
                await sleep(800);
                frames = drawnAt.size;
            }
            const rest = [...document.querySelectorAll('.viewer-container > .slide-frame')]
                .map(el => ({ clip: getComputedStyle(el).clipPath, tf: getComputedStyle(el).transform, flash: getComputedStyle(el, '::after').opacity, glow: getComputedStyle(el, '::before').opacity }));
            out[style] = { samples, rest, frames, takes };
        }
        // Its opacity can animate perfectly while the photo paints over it —
        // measured at 0.77 in a frame that showed no white at all. Painting
        // order is the other half of the claim.
        const frame = document.querySelector('.viewer-container > .slide-frame');
        out.layering = {
            layer: parseInt(getComputedStyle(frame, '::after').zIndex, 10),
            photo: parseInt(getComputedStyle(frame.querySelector('.media-element')).zIndex, 10),
        };
        await choose('slide'); // as the directional check left it
        return JSON.stringify(out);
    })()`).then(JSON.parse);
    for (const style of ['iris', 'blinds']) {
        const both = transitionsSeen[style].samples.filter(s => s.length === 2);
        const shapes = new Set(both.map(s => s[1].clip));
        check(`${style}: the new slide is revealed over the old one`, both.length >= 5, `${both.length}/30 samples with both mounted`);
        check(`${style}: the reveal is animated, not a cut`, shapes.size >= 5,
            `${shapes.size} distinct shapes; ${transitionsSeen[style].frames} of the first 15 samples on a new frame, take ${transitionsSeen[style].takes}`);
        check(`${style}: the old slide is gone afterwards`, transitionsSeen[style].rest.length === 1, JSON.stringify(transitionsSeen[style].rest));
    }
    const off = transitionsSeen.crtOff.samples.flat();
    const offFlash = off.map(s => s.flash);
    const offScaleY = off.map(s => s.sy);
    check('CRT power-off burns the picture out to white', Math.max(...offFlash) > 0.9 && new Set(offFlash.map(f => f.toFixed(2))).size >= 4,
        `peak ${Math.max(...offFlash).toFixed(2)}, ${new Set(offFlash.map(f => f.toFixed(2))).size} levels`);
    check('and collapses it to a line', Math.min(...offScaleY) < 0.05, `min scaleY ${Math.min(...offScaleY).toFixed(3)}`);
    check('and the next slide arrives with no white on it', transitionsSeen.crtOff.rest.every(r => r.flash === '0'), JSON.stringify(transitionsSeen.crtOff.rest));
    const vhsClips = new Set(transitionsSeen.vhs.samples.flat().map(s => s.clip));
    check('VHS glitch tears the picture into moving bands', vhsClips.size >= 5, `${vhsClips.size} distinct bands`);
    check('and locks on cleanly — no skew or band left behind',
        transitionsSeen.vhs.rest.length === 1 && transitionsSeen.vhs.rest[0].tf === 'none' && /^inset\(0(%|px)?\)$/.test(transitionsSeen.vhs.rest[0].clip),
        JSON.stringify(transitionsSeen.vhs.rest));
    check('and the white paints over the photo, not under it',
        transitionsSeen.layering.layer > transitionsSeen.layering.photo, JSON.stringify(transitionsSeen.layering));
    // The burn-out layer is on every slide; nothing but the power-off may light it.
    // The power-on's glow fades a layer of its own. It used to animate the
    // slide's own box-shadow, which repainted the whole slide every frame and
    // cost ~115MB of GPU memory for as long as the show ran.
    const on = transitionsSeen.crt.samples.flat();
    const glowLevels = new Set(on.map(s => s.glow.toFixed(2)));
    check('CRT power-on glows as the picture comes on', Math.max(...on.map(s => s.glow)) > 0.5 && glowLevels.size >= 3,
        `peak ${Math.max(...on.map(s => s.glow)).toFixed(2)}, ${glowLevels.size} levels`);
    check('from a layer of its own — the slide itself is never given a shadow to repaint',
        on.every(s => s.shadow === 'none'), [...new Set(on.map(s => s.shadow))].join(' | '));
    check('and the glow is out once the picture is on', transitionsSeen.crt.rest.every(r => r.glow === '0'), JSON.stringify(transitionsSeen.crt.rest));
    check('the CRT power-on is untouched by the burn-out layer',
        transitionsSeen.crt.samples.flat().every(s => s.flash === 0), `peak ${Math.max(...transitionsSeen.crt.samples.flat().map(s => s.flash))}`);

    console.log('type and title effects');
    // The effect is off for anyone who asks for less motion, and a machine may
    // ask. So both answers are given here, not inherited.
    const asksForLess = await cdp.evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`);
    const motion = value => cdp.send('Emulation.setEmulatedMedia', { features: value ? [{ name: 'prefers-reduced-motion', value }] : [] });
    const openTitle = () => cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        // Wait for the panel to be really gone. Reopened while its slide-out
        // is still running, framer-motion reuses the same panel instead of
        // mounting a new one, and a once-per-open effect rightly does not
        // replay — which made this check read one frame and fail.
        for (let i = 0; i < 40 && document.querySelector('.settings-menu'); i++) await sleep(100);
        document.querySelector('button[title="Settings"]').click();
        // The title glitches in once as the panel opens: sample it doing so.
        const samples = [], times = [], drawnAt = new Set();
        let drawn = 0, counting = true;
        const count = () => { drawn++; if (counting) requestAnimationFrame(count); };
        count();
        for (let i = 0; i < 14; i++) {
            await sleep(35);
            drawnAt.add(drawn);
            const t = document.querySelector('.settings-header > div > span');
            if (t) samples.push(getComputedStyle(t).transform + ' | ' + getComputedStyle(t).textShadow);
            times.push(Math.round(performance.now()) + (t ? ':' + (t.getAnimations().map(a => a.playState + Math.round(a.currentTime)).join() || 'still') : ':none'));
        }
        counting = false;
        await sleep(600);
        const title = getComputedStyle(document.querySelector('.settings-header > div > span'));
        const smallest = (${SMALLEST_TEXT})(document.querySelector('.settings-menu'));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await sleep(500);
        return JSON.stringify({
            glitchFrames: new Set(samples).size, times, frames: drawnAt.size,
            settled: { tf: title.transform, font: title.fontFamily, size: title.fontSize, shadow: title.textShadow },
            smallest,
        });
    })()`).then(JSON.parse);
    await motion('no-preference');
    // Opened again if the machine drew too little of it to judge.
    let look = await openTitle();
    for (let take = 1; take < 4 && look.frames < 8; take++) look = await openTitle();
    await motion('reduce');
    const calm = await openTitle();
    await motion(null);
    check('and holds still for someone who asks for less motion', calm.glitchFrames === 1 && calm.settled.tf === 'none', `${calm.glitchFrames} distinct frames; this machine ${asksForLess ? 'asks for less' : 'does not ask'}`);
    check('a window title glitches in as its window opens', look.glitchFrames >= 3, `${look.glitchFrames} distinct frames${look.glitchFrames >= 3 ? '' : `: ${look.times.join(' ')}`}`);
    check('and settles into the title screen\'s colour split',
        look.settled.tf === 'none' && /Silkscreen/.test(look.settled.font) && look.settled.size === '24px'
            && /255, 0, 76/.test(look.settled.shadow) && /0, 170, 255/.test(look.settled.shadow),
        JSON.stringify(look.settled));
    check('no text in the options panel is smaller than 10px', look.smallest.min >= 10, JSON.stringify(look.smallest));

    console.log('date sort');
    const sortResult = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const setSort = async (value) => {
            const select = [...document.querySelectorAll('select')]
                .find(s => [...s.options].some(o => o.value === 'date-desc'));
            Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set.call(select, value);
            select.dispatchEvent(new Event('change', { bubbles: true }));
            await sleep(1500); // date lookup + re-sort
            return document.title;
        };
        document.querySelector('button[title="Settings"]').click();
        await sleep(500);
        const newestFirst = await setSort('date-desc');
        const oldestFirst = await setSort('date-asc');
        const byName = await setSort('name');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await sleep(300);
        return JSON.stringify({ newestFirst, oldestFirst, byName });
    })()`).then(JSON.parse);
    check('newest-first puts b.png (2099) first', sortResult.newestFirst === 'b.png', sortResult.newestFirst);
    check('oldest-first puts a.jpg (2000) first', sortResult.oldestFirst === 'a.jpg', sortResult.oldestFirst);
    check('name sort restores a-copy.jpg first', sortResult.byName === 'a-copy.jpg', sortResult.byName);

    console.log('zoom & pan');
    const zoom = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const zp = document.querySelector('.zoom-pan');
        const rect = zp.getBoundingClientRect();
        const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
        zp.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, clientX: cx, clientY: cy, bubbles: true, cancelable: true }));
        await sleep(100);
        const zoomedTransform = document.querySelector('.zoom-pan-content').style.transform;
        zp.dispatchEvent(new MouseEvent('dblclick', { clientX: cx, clientY: cy, bubbles: true }));
        await sleep(100);
        const resetTransform = document.querySelector('.zoom-pan-content').style.transform;
        return JSON.stringify({ zoomedTransform, resetTransform });
    })()`).then(JSON.parse);
    const zoomScale = parseFloat(zoom.zoomedTransform.match(/scale\(([\d.]+)\)/)?.[1] ?? '1');
    check('wheel zooms in', zoomScale > 1.5, zoom.zoomedTransform);
    check('double-click resets zoom', /scale\(1\)/.test(zoom.resetTransform), zoom.resetTransform);

    console.log('pinch zoom');
    const pinchTransform = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const zp = document.querySelector('.zoom-pan');
        const r = zp.getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const pe = (type, id, x, y) => zp.dispatchEvent(new PointerEvent(type, {
            pointerId: id, pointerType: 'touch', isPrimary: id === 1,
            clientX: x, clientY: y, bubbles: true,
        }));
        // Two fingers 80px apart spread to 320px apart = 4x pinch
        pe('pointerdown', 1, cx - 40, cy);
        pe('pointerdown', 2, cx + 40, cy);
        pe('pointermove', 1, cx - 160, cy);
        pe('pointermove', 2, cx + 160, cy);
        pe('pointerup', 1, cx - 160, cy);
        pe('pointerup', 2, cx + 160, cy);
        await sleep(100);
        const transform = document.querySelector('.zoom-pan-content').style.transform;
        zp.dispatchEvent(new MouseEvent('dblclick', { clientX: cx, clientY: cy, bubbles: true }));
        return transform;
    })()`);
    const pinchScale = parseFloat(pinchTransform.match(/scale\(([\d.]+)\)/)?.[1] ?? '1');
    check('two-finger pinch zooms ~4x', pinchScale > 2.5 && pinchScale < 6, pinchTransform);

    // A zoom fetches the full-size variant, and must stop doing so once the
    // show moves on. Each slide has its own ZoomPan, and the zoomed one was
    // thrown away without saying so: every later slide asked for w=4096 for
    // the rest of the session, a texture several times the window's size.
    console.log('zoom does not outlive its slide');
    const zoomCarry = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const img = () => [...document.querySelectorAll('.slide-frame img.media-element')].at(-1);
        const zp = document.querySelector('.zoom-pan');
        const r = zp.getBoundingClientRect();
        zp.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true }));
        let zoomedSrc = '';
        for (let i = 0; i < 40 && !/w=4096/.test(zoomedSrc); i++) { await sleep(100); zoomedSrc = img()?.getAttribute('src') ?? ''; }
        const before = img()?.alt;
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
        for (let i = 0; i < 40 && (img()?.alt === before || document.querySelectorAll('.slide-frame').length > 1); i++) await sleep(100);
        await sleep(600);
        const next = img();
        const nextSrc = next?.getAttribute('src') ?? '', after = next?.alt;
        // Back to where the checks after this one expect to be, which is also
        // the photo that was zoomed: it comes back at 1x, and window-sized.
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
        for (let i = 0; i < 40 && (img()?.alt !== before || document.querySelectorAll('.slide-frame').length > 1); i++) await sleep(100);
        await sleep(600);
        return JSON.stringify({ zoomedSrc, before, after, nextSrc, back: img()?.alt, backSrc: img()?.getAttribute('src') ?? '' });
    })()`).then(JSON.parse);
    check('a zoom upgrades the slide to the full-size variant', /w=4096/.test(zoomCarry.zoomedSrc), zoomCarry.zoomedSrc.slice(-60));
    check('the next slide is fetched at window size, not full size',
        zoomCarry.after && zoomCarry.after !== zoomCarry.before && !/w=4096/.test(zoomCarry.nextSrc) && /box=/.test(zoomCarry.nextSrc),
        `${zoomCarry.before} -> ${zoomCarry.after}: ${zoomCarry.nextSrc.slice(-60)}`);
    check('the zoomed photo, come back to, is at window size again',
        zoomCarry.back === zoomCarry.before && !/w=4096/.test(zoomCarry.backSrc), `${zoomCarry.back}: ${zoomCarry.backSrc.slice(-60)}`);

    console.log('slide timer, favorites, tags');
    const extras = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const out = {};
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
        await sleep(300);
        out.timerVisible = !!document.querySelector('.slide-timer');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
        await sleep(200);
        out.timerGoneWhenPaused = !document.querySelector('.slide-timer');

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h' }));
        await sleep(200);
        out.heart = !!document.querySelector('.fav-indicator');

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }));
        await sleep(200);
        out.tagEditor = !!document.querySelector('.tag-editor');
        const input = document.querySelector('.tag-add-form input');
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, 'beach');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await sleep(200);
        out.chipOn = !!document.querySelector('.tag-chip.on');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await sleep(1200); // wait out the sidecar save debounce
        return JSON.stringify(out);
    })()`).then(JSON.parse);
    check('slide timer bar shows while playing, hides when paused', extras.timerVisible && extras.timerGoneWhenPaused);
    check('H favorites the slide (heart indicator)', extras.heart);
    check('tag editor adds and applies a tag', extras.tagEditor && extras.chipOn);
    try {
        const sidecar = JSON.parse(await fs.readFile(path.join(fixture, '.photo-slap.json'), 'utf8'));
        check('sidecar file saved next to the photos',
            sidecar.favorites.length === 1 && sidecar.tagNames.includes('beach'),
            `favorites=${JSON.stringify(sidecar.favorites)} tagNames=${JSON.stringify(sidecar.tagNames)}`);
    } catch (e) {
        check('sidecar file saved next to the photos', false, e.message);
    }

    console.log('grid view');
    const grid = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const setInput = (el, v) => {
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, v);
            el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g' }));
        await sleep(400);
        const count = document.querySelectorAll('.grid-cell').length;

        // Filename filter narrows the grid
        const filter = document.querySelector('.grid-filter');
        setInput(filter, 'b.png');
        await sleep(300);
        const filteredCount = document.querySelectorAll('.grid-cell').length;
        setInput(filter, '');
        await sleep(300);

        document.querySelectorAll('.grid-cell')[1]?.click(); // jump to the second file
        await sleep(700);
        const counter = document.querySelector('.file-info')?.textContent;
        const closed = !document.querySelector('.grid-overlay');
        // return to the first slide so later assertions start from 1 / N
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
        await sleep(900);
        return JSON.stringify({ count, filteredCount, counter, closed });
    })()`).then(JSON.parse);
    check('grid shows every file', grid.count === fixtureCount, `${grid.count} cells`);
    check('filename filter narrows the grid', grid.filteredCount === 1, `${grid.filteredCount} cell(s) for "b.png"`);
    check('clicking a cell jumps and closes the grid', grid.closed && grid.counter === `2 / ${fixtureCount}`, grid.counter);

    console.log('grid keys and thumbnail size');
    const gridKeys = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const pos = () => (document.querySelector('.file-info')?.textContent ?? '').trim().split(/\\s+/).slice(0, 3).join(' ');
        const before = pos();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g' }));
        await sleep(500);
        const cursorName = () => document.querySelector('.grid-cell.cursor')?.getAttribute('title') ?? null;
        // Off the filter field first. The slideshow ignores keys typed into a
        // field, so with the filter focused the slide behind could never move
        // and this check passed with the grid's key capture switched off. The
        // case that matters is a key with nothing focused — after a click on
        // the toolbar, say — which App's handler would otherwise act on.
        document.activeElement?.blur?.();
        await sleep(100);
        const key = k => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        const start = cursorName();
        key('ArrowRight');
        await sleep(200);
        const afterRight = cursorName();
        const behind = pos();
        const width = () => document.querySelector('.grid-cell')?.getBoundingClientRect().width ?? 0;
        const mediumWidth = width();
        const size = document.querySelector('.grid-size-select');
        const setSize = v => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(size, v); size.dispatchEvent(new Event('change', { bubbles: true })); };
        setSize('large');
        await sleep(400);
        const largeWidth = width();
        setSize('medium');
        await sleep(300);
        key('Enter');
        await sleep(900);
        const opened = { closed: !document.querySelector('.grid-overlay'), title: document.querySelector('.title-bar')?.textContent ?? '' };
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })); // back to slide 1
        await sleep(900);
        return JSON.stringify({ before, start, afterRight, behind, mediumWidth, largeWidth, opened });
    })()`).then(JSON.parse);
    check('the grid highlights the slide showing', gridKeys.start !== null, JSON.stringify(gridKeys));
    check('an arrow key moves the highlight, not the slideshow behind the grid',
        gridKeys.afterRight !== null && gridKeys.afterRight !== gridKeys.start && gridKeys.behind === gridKeys.before,
        `${gridKeys.start} -> ${gridKeys.afterRight}; behind: ${gridKeys.before} -> ${gridKeys.behind}`);
    check('Enter opens the highlighted photo', gridKeys.opened.closed && gridKeys.opened.title === gridKeys.afterRight,
        JSON.stringify(gridKeys.opened));
    check('Large thumbnails are larger', gridKeys.largeWidth > gridKeys.mediumWidth * 1.2,
        `${gridKeys.mediumWidth.toFixed(0)}px -> ${gridKeys.largeWidth.toFixed(0)}px`);

    console.log('controls hide once the pointer leaves them');
    const controls = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const visible = () => document.querySelector('.controls-overlay')?.classList.contains('visible') ?? false;
        const bar = document.querySelector('.control-bar');
        window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
        await sleep(200);
        bar.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
        await sleep(3500);
        const whileOver = visible();
        // Leave, and do not move the mouse again.
        bar.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
        await sleep(3600);
        return JSON.stringify({ whileOver, afterLeaving: visible() });
    })()`).then(JSON.parse);
    check('the controls stay up while the pointer is over them', controls.whileOver, JSON.stringify(controls));
    check('and hide once it leaves, with no further mouse movement — they used to stay up for good',
        !controls.afterLeaving, JSON.stringify(controls));

    console.log('keyboard focus is visible');
    await cdp.evaluate(`(async () => {
        document.querySelector('button[title="Settings"]').click();
        await new Promise(r => setTimeout(r, 900));
    })()`);
    // Real key presses: :focus-visible is drawn for the keyboard, never for a click.
    for (let i = 0; i < 2; i++) {
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 48 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 48 });
        await sleep(150);
    }
    const focus = await cdp.evaluate(`(async () => {
        const el = document.activeElement;
        const cs = el ? getComputedStyle(el) : null;
        const out = { tag: el?.tagName, cls: String(el?.className ?? '').slice(0, 40), style: cs?.outlineStyle, color: cs?.outlineColor, width: cs?.outlineWidth };
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await new Promise(r => setTimeout(r, 500));
        return JSON.stringify(out);
    })()`).then(JSON.parse);
    check('tabbing shows where the keyboard is', focus.tag !== 'BODY' && focus.style === 'solid' && /0, 170, 255/.test(focus.color ?? ''),
        JSON.stringify(focus));

    console.log('grid batch operations + filters');
    const gridBatch = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g' }));
        await sleep(400);
        const heartsBefore = document.querySelectorAll('.grid-heart').length;
        // select two cells and batch-favorite them
        document.querySelector('.grid-select-toggle').click();
        await sleep(150);
        const cells = document.querySelectorAll('.grid-cell');
        cells[1].click();
        cells[2].click();
        await sleep(150);
        const selCount = document.querySelector('.grid-batch-count')?.textContent ?? '';
        document.querySelector('.batch-fav').click();
        await sleep(300);
        const heartsAfter = document.querySelectorAll('.grid-heart').length;
        // favorites-only filter
        document.querySelector('.grid-select-toggle').click();
        await sleep(100);
        [...document.querySelectorAll('.grid-chip')].find(b => b.textContent.includes('Favs')).click();
        await sleep(200);
        const favCells = document.querySelectorAll('.grid-cell').length;
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g' }));
        await sleep(1200); // let the sidecar save debounce flush
        return JSON.stringify({ heartsBefore, selCount, heartsAfter, favCells });
    })()`).then(JSON.parse);
    check('batch select shows a count', gridBatch.selCount === '2 selected', gridBatch.selCount);
    check('batch favorite hearts the selection',
        gridBatch.heartsAfter === gridBatch.heartsBefore + 2, `${gridBatch.heartsBefore} -> ${gridBatch.heartsAfter}`);
    check('grid favorites-only filter narrows to favorites',
        gridBatch.favCells === gridBatch.heartsAfter, `${gridBatch.favCells} cells`);

    console.log('photo frame');
    const frame = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p' }));
        await sleep(500);
        const clock = document.querySelector('.frame-clock')?.textContent ?? '';
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p' }));
        await sleep(200);
        const gone = !document.querySelector('.frame-overlay');
        return JSON.stringify({ clock, gone });
    })()`).then(JSON.parse);
    check('photo-frame overlay shows a clock', /\d{1,2}:\d{2}/.test(frame.clock), frame.clock);
    check('P toggles the overlay off', frame.gone);

    console.log('phone remote');
    const remote = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        document.querySelector('button[title="Settings"]').click();
        await sleep(400);
        const label = [...document.querySelectorAll('.checkbox-control')].find(l => l.textContent.toLowerCase().includes('phone remote'));
        label.querySelector('input').click();
        for (let i = 0; i < 25 && !document.querySelector('.remote-url'); i++) await sleep(200);
        const url = document.querySelector('.remote-url')?.textContent ?? '';
        const qr = !!document.querySelector('.remote-qr');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await sleep(300);
        return JSON.stringify({ url, qr });
    })()`).then(JSON.parse);
    check('remote URL displayed with token', /^http:\/\/.+\?t=[0-9a-f]+$/.test(remote.url), remote.url);
    check('remote QR code rendered', remote.qr === true);
    let remoteApi = null;
    if (remote.url.startsWith('http')) {
        const remoteBase = new URL(remote.url);
        const token = remoteBase.searchParams.get('t');
        remoteApi = { origin: remoteBase.origin, token };
        const statusUrl = `${remoteBase.origin}/api/status?t=${token}`;
        const status = await (await fetch(statusUrl)).json();
        check('remote status reports the current file', typeof status.name === 'string' && status.total > 0, JSON.stringify(status));
        await fetch(`${remoteBase.origin}/api/action?t=${token}`, { method: 'POST', body: JSON.stringify({ action: 'next' }) });
        await sleep(1300);
        const after = await (await fetch(statusUrl)).json();
        check('remote "next" advances the slideshow', after.index === status.index + 1, `${status.index} -> ${after.index}`);
        const unauth = await fetch(`${remoteBase.origin}/api/status`);
        check('remote rejects requests without the token', unauth.status === 403, String(unauth.status));

        const thumb = await fetch(`${remoteBase.origin}/api/thumb?t=${token}`);
        check('remote thumbnail serves the current slide',
            thumb.status === 200 && (thumb.headers.get('content-type') ?? '').startsWith('image/'),
            `${thumb.status} ${thumb.headers.get('content-type')}`);

        await fetch(`${remoteBase.origin}/api/react?t=${token}`, { method: 'POST', body: JSON.stringify({ emoji: '🎉' }) });
        await sleep(500);
        const floating = await cdp.evaluate(`document.querySelectorAll('.reaction-float').length`);
        check('reaction floats over the show', floating >= 1, `${floating} floating`);

        // Two requests for the next slide arriving together is what a skipped
        // slide looks like from inside, and the app's log keeps what moved the
        // show when it happens (src/slideTrace.ts). Through the real remote,
        // preload and main's check, and with no file name in what is written.
        //
        // The app writes at most one of these every 30s, and re-sorting the
        // show twice in a row, as the checks above do, is one.
        const traceLines = async () => (await fs.readFile(path.join(userData.dir, 'photo-slap.log'), 'utf8').catch(() => ''))
            .split('\n').filter(l => l.includes('"slide-trace"'));
        await sleep(2500); // one already on its way is written 2s after its cause
        const before = await traceLines();
        if (before.length) await sleep(Math.max(0, Date.parse(JSON.parse(before.at(-1)).t) + 31_000 - Date.now()));
        await Promise.all([1, 2].map(() => fetch(`${remoteBase.origin}/api/action?t=${token}`, { method: 'POST', body: JSON.stringify({ action: 'next' }) })));
        let traceLine = '';
        for (let i = 0; i < 30 && !traceLine; i++) {
            await sleep(200);
            traceLine = (await traceLines())[before.length] ?? '';
        }
        const trace = traceLine ? JSON.parse(traceLine) : null;
        const menuRequests = trace?.entries.filter(e => e.kind === 'request' && e.cause === 'menu').length ?? 0;
        check('a slide asked for twice at once is written to the log, with its causes',
            trace?.reason === 'double-request' && menuRequests >= 2 && trace.entries.some(e => e.kind === 'change' && e.to !== undefined),
            traceLine.slice(0, 160) || 'no slide-trace line');
        check('and the trace names no file', traceLine !== '' && !/\.(jpe?g|png|heic|gif|webp|mp4|mov)\b/i.test(traceLine) && !traceLine.includes(fixture),
            traceLine.slice(0, 120));

        // back to the first slide so the dedupe assertions start from 1 / N
        for (let i = 0; i < 3; i++) {
            await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))`);
            await sleep(1200);
        }
    }

    console.log('dedupe (worker + transitive groups + slideshow refresh)');
    const dedupe = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const btnByText = txt => [...document.querySelectorAll('button')]
            .find(b => b.textContent.toUpperCase().includes(txt.toUpperCase()));
        const before = document.querySelector('.file-info')?.textContent;
        document.querySelector('button[title="Settings"]').click();
        await sleep(500);
        btnByText('FIND DUPLICATES').click();
        await sleep(300);
        // Set the strictness slider to "Normal" (perceptual matching)
        const slider = document.querySelector('.strictness-slider');
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(slider, '2');
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(100);
        btnByText('START SCAN').click();
        // Similar scans open a page of groups (checked in its own launch);
        // this one goes on to the one-group grid, which is still on offer.
        for (let i = 0; i < 120 && !document.querySelector('.step-bulk, .step-review, .step-done'); i++) await sleep(250);
        for (let i = 0; i < 40 && document.querySelector('.bulk-apply')?.disabled !== false && document.querySelector('.step-bulk'); i++) await sleep(100);
        btnByText('One group at a time')?.click();
        for (let i = 0; i < 40 && !document.querySelector('.step-review, .step-done'); i++) await sleep(100);
        // The grid pre-picks once the group is measured; wait for that.
        for (let i = 0; i < 40 && !document.querySelector('.dedupe-tile-best'); i++) await sleep(100);
        await sleep(300);
        const header = document.querySelector('.progress-indicator')?.textContent ?? '';
        const tiles = () => [...document.querySelectorAll('.dedupe-tile')];
        const tileNames = tiles().map(t => t.querySelector('.file-meta-name')?.textContent ?? '');
        const bestName = document.querySelector('.dedupe-tile-best')?.closest('.dedupe-tile')
            ?.querySelector('.file-meta-name')?.textContent ?? '';
        const keptBefore = tiles().filter(t => t.classList.contains('kept')).length;
        const small = tiles().find(t => t.querySelector('.file-meta-name')?.textContent === 'a-small.jpg');
        const smallStats = small?.querySelector('.file-meta-stats')?.textContent ?? '';
        const applyLabel = document.querySelector('.dedupe-apply')?.textContent ?? '';
        // Keys are sent to the page the way a real key arrives, not to the
        // window: '1' toggles the first tile here, and in the slideshow behind
        // the modal it quick-moves the photo on screen into Keep/.
        const press = key => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
        const slideBehind = document.querySelector('.file-info')?.textContent;
        const firstWasKept = tiles()[0]?.classList.contains('kept');
        press('1');
        await sleep(150);
        const afterToggle = tiles()[0]?.classList.contains('kept');
        press('1');
        await sleep(600);
        const slideAfterKeys = document.querySelector('.file-info')?.textContent;
        for (let guard = 0; guard < 10 && document.querySelector('.step-review'); guard++) {
            for (let i = 0; i < 40 && document.querySelector('.dedupe-apply')?.disabled; i++) await sleep(100);
            press('Enter');
            await sleep(900);
        }
        const done = !!document.querySelector('.step-done');
        // The last group's trash waits out the undo window before it lands.
        for (let i = 0; i < 100 && document.querySelector('.dedupe-undo-bar'); i++) await sleep(100);
        await sleep(300);
        const doneNote = document.querySelector('.dedupe-done-note')?.textContent ?? '';
        btnByText('CLOSE')?.click();
        await sleep(400);
        // What the scan hashed should now be on offer to the next one. Asked
        // of the files still on disk: the review has deleted some.
        const survivors = (await window.api.getAutoOpen())?.files.map(f => f.path) ?? [];
        const remembered = await window.api.getCachedHashes(survivors);
        return JSON.stringify({
            before, header, tileNames, bestName, keptBefore, smallStats, applyLabel,
            firstWasKept, afterToggle, slideBehind, slideAfterKeys, done, doneNote,
            after: document.querySelector('.file-info')?.textContent,
            survivors: survivors.length,
            hashed: Object.keys(remembered.known).length,
            stamped: Object.keys(remembered.stamps).length,
        });
    })()`).then(JSON.parse);
    check('similar scan shows the 3-file group as one grid', dedupe.header.includes('3 files') && dedupe.tileNames.length === 3,
        `${dedupe.header} ${JSON.stringify(dedupe.tileNames)}`);
    /*
     * The pick has to come from the originals' headers: every tile is a
     * display-sized variant, so judged by what the grid loaded, the 400x300
     * copy and the full-size photo would look the same.
     */
    check('the best pick is a full-size copy, not the smaller one',
        ['a.jpg', 'a-copy.jpg'].includes(dedupe.bestName) && dedupe.keptBefore === 1, `${dedupe.bestName}, ${dedupe.keptBefore} kept`);
    check('tiles show the original dimensions, not the thumbnail\'s', /400×300/.test(dedupe.smallStats), dedupe.smallStats);
    check('the apply button says what it will trash and how much', /KEEP 1, TRASH 2 · .*B/.test(dedupe.applyLabel), dedupe.applyLabel);
    check('a digit toggles a tile', dedupe.afterToggle === !dedupe.firstWasKept, `${dedupe.firstWasKept} -> ${dedupe.afterToggle}`);
    const keepDirAfterKeys = await fs.readdir(quickMoveDir);
    check('and never reaches the slideshow behind the modal',
        dedupe.slideBehind === dedupe.slideAfterKeys && keepDirAfterKeys.length === 0,
        `${dedupe.slideBehind} -> ${dedupe.slideAfterKeys}, Keep/ holds ${JSON.stringify(keepDirAfterKeys)}`);
    check('review flow completed with Enter alone', dedupe.done);
    check('the final screen says what went to the Trash', /moved to the Trash/.test(dedupe.doneNote), dedupe.doneNote);
    /*
     * The worker's batch message, the preload bridge, the IPC handler and the
     * allowlist, together — the only place they are. A unit test can show the
     * cache keeps what it is given; only this shows a real scan gives it
     * anything.
     */
    check('the scan kept its hashes for the next one',
        dedupe.hashed >= 2 && dedupe.stamped === dedupe.survivors,
        `${dedupe.hashed} of ${dedupe.survivors} surviving files have a remembered hash`);
    const expectedDeletes = hasVideos ? 3 : 2; // 2 from the image trio + 1 from the video pair
    check(`slideshow dropped the ${expectedDeletes} deleted files`,
        dedupe.after === `1 / ${fixtureCount - expectedDeletes}`, `${dedupe.before} -> ${dedupe.after}`);

    if (remoteApi) {
        console.log('guest uploads');
        const remaining = fixtureCount - expectedDeletes;
        const uploadBytes = await fs.readFile(path.join(fixture, 'a-copy.jpg'));
        const up = await fetch(`${remoteApi.origin}/api/upload?t=${remoteApi.token}&name=${encodeURIComponent('guest photo!.jpg')}`,
            { method: 'POST', body: uploadBytes });
        check('guest upload accepted', up.status === 200, String(up.status));
        await sleep(800);
        const guestFiles = await fs.readdir(path.join(fixture, 'guests')).catch(() => []);
        check('upload saved under guests/ with sanitized name',
            guestFiles.length === 1 && /^guest photo_\.jpg$/.test(guestFiles[0]), JSON.stringify(guestFiles));
        const counter = await cdp.evaluate(`document.querySelector('.file-info')?.textContent ?? ''`);
        check('uploaded photo joined the running show', counter.endsWith(`/ ${remaining + 1}`), counter);
        const badType = await fetch(`${remoteApi.origin}/api/upload?t=${remoteApi.token}&name=evil.exe`,
            { method: 'POST', body: Buffer.from('x') });
        check('unsupported upload type rejected', badType.status === 400, String(badType.status));

        console.log('guests picking what plays next');
        const lib = await (await fetch(`${remoteApi.origin}/api/library?t=${remoteApi.token}&limit=30`)).json();
        check('library lists slides for the browse grid', lib.total > 1 && lib.items.length > 1,
            `${lib.items.length} of ${lib.total}`);
        check('library never exposes a filesystem path',
            lib.items.every(i => typeof i.name === 'string' && !('path' in i) && !JSON.stringify(i).includes('/')),
            JSON.stringify(lib.items[0]));
        check('page size is capped', (await (await fetch(
            `${remoteApi.origin}/api/library?t=${remoteApi.token}&limit=9999`)).json()).items.length <= 60);

        const thumbAt = await fetch(`${remoteApi.origin}/api/thumb?t=${remoteApi.token}&i=${lib.total - 1}`);
        check('thumbnails are addressable by index', thumbAt.status === 200, String(thumbAt.status));

        // Queue the LAST slide, then advance: it should jump the line
        const target = lib.items[lib.items.length - 1];
        const queued = await fetch(`${remoteApi.origin}/api/queue?t=${remoteApi.token}`,
            { method: 'POST', body: JSON.stringify({ index: target.i }) });
        check('queue accepts a valid index', queued.status === 200, String(queued.status));
        await sleep(600);
        const afterQueue = await (await fetch(`${remoteApi.origin}/api/status?t=${remoteApi.token}`)).json();
        check('status reports the queue depth', afterQueue.queued === 1, JSON.stringify(afterQueue.queued));

        await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
        await sleep(900);
        const nowPlaying = await cdp.evaluate(`document.querySelector('.title-bar')?.textContent ?? ''`);
        check('the queued slide plays next', nowPlaying.includes(target.name), `${nowPlaying} (wanted ${target.name})`);
        const drained = await (await fetch(`${remoteApi.origin}/api/status?t=${remoteApi.token}`)).json();
        check('the queue drains after playing', drained.queued === 0, String(drained.queued));

        for (const bad of [{ index: 99999 }, { index: -1 }, { index: 'evil' }, {}]) {
            const res = await fetch(`${remoteApi.origin}/api/queue?t=${remoteApi.token}`,
                { method: 'POST', body: JSON.stringify(bad) });
            check(`queue rejects ${JSON.stringify(bad)}`, res.status === 400, String(res.status));
        }
    }

    /**
     * Filing a photo away with quick-move used to go through the delete path,
     * which forgets its metadata and persists that — so a hearted photo moved
     * into `Keep/` came back unhearted, permanently. Hearted here rather than
     * relying on the earlier one: by now the show has moved on.
     */
    console.log('quick-move keeps the metadata');
    const movedFrom = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await sleep(300);
        const before = document.querySelector('.file-info')?.textContent ?? '';
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h' }));
        await sleep(300);
        const hearted = !!document.querySelector('.fav-indicator');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: '1' }));
        await sleep(1500); // the move itself, then the sidecar save debounce
        return JSON.stringify({ before, hearted });
    })()`).then(JSON.parse);
    check('the photo was hearted before being filed away', movedFrom.hearted, movedFrom.before);
    try {
        const landed = await fs.readdir(quickMoveDir);
        check('quick-move moves the file into the target folder',
            landed.length === 1, `Keep/ holds ${JSON.stringify(landed)}`);
        const after = JSON.parse(await fs.readFile(path.join(fixture, '.photo-slap.json'), 'utf8'));
        const inKeep = after.favorites.filter(f => f.startsWith('Keep' + path.sep));
        check('a quick-moved photo keeps its favorite, at its new path',
            inKeep.length === 1 && inKeep[0] === path.join('Keep', landed[0]),
            `favorites=${JSON.stringify(after.favorites)} landed=${JSON.stringify(landed)}`);
    } catch (e) {
        check('a quick-moved photo keeps its favorite, at its new path', false, e.message);
    }

    /*
     * And it can be taken back. ⌘Z inside the undo window has to put the
     * file back in its old folder under its old name, bring the viewer to it,
     * and carry the favorite back to the old path on disk. Without the undo,
     * ⌘Z here says "Nothing to undo" and the photo stays in Keep/.
     */
    console.log('quick-move can be undone');
    try {
        const name = (await fs.readdir(quickMoveDir))[0];
        const undone = await cdp.evaluate(`(async () => {
            const sleep = ms => new Promise(r => setTimeout(r, ms));
            const toast = document.querySelector('.toast')?.textContent ?? '';
            const button = document.querySelector('.toast-action')?.textContent ?? '';
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }));
            let title = '';
            for (let i = 0; i < 30 && !title.includes(${JSON.stringify(name)}); i++) { await sleep(100); title = document.querySelector('.title-bar')?.textContent ?? ''; }
            await sleep(1500); // the sidecar save debounce
            return JSON.stringify({ toast, button, title, after: document.querySelector('.toast')?.textContent ?? '' });
        })()`).then(JSON.parse);
        check('a quick-move offers Undo', /Moved to Keep/.test(undone.toast) && undone.button === 'Undo', JSON.stringify(undone));
        const keepAfter = await fs.readdir(quickMoveDir);
        const home = (await fs.readdir(fixture, { recursive: true })).filter(f => !f.startsWith('Keep') && path.basename(f) === name);
        check('⌘Z puts the file back where it was, under its old name', keepAfter.length === 0 && home.length === 1,
            `Keep/ holds ${JSON.stringify(keepAfter)}, found outside it: ${JSON.stringify(home)}`);
        check('and shows it again', undone.title.includes(name) && /Moved back from Keep/.test(undone.after), JSON.stringify(undone));
        const sidecar = JSON.parse(await fs.readFile(path.join(fixture, '.photo-slap.json'), 'utf8'));
        check('and its favorite comes back to the old path', sidecar.favorites.includes(home[0]) && !sidecar.favorites.some(f => f.startsWith('Keep' + path.sep)),
            `favorites=${JSON.stringify(sidecar.favorites)} home=${home[0]}`);
    } catch (e) {
        check('⌘Z puts the file back where it was, under its old name', false, e.message);
    }

    /*
     * Across drives a move is a copy, and it used to be a bare copyFile and
     * unlink: the copy was dated the moment it was made, and a locked file
     * (on exFAT, the Windows read-only attribute) copied, refused the unlink,
     * and was left in both places with an error carrying two full paths.
     */
    console.log('a quick-move to another drive keeps the date and never leaves two copies');
    try {
        const onScreen = async () => {
            const title = await cdp.evaluate(`document.querySelector('.title-bar')?.textContent ?? ''`);
            const all = (await fs.readdir(fixture, { recursive: true })).filter(f => !f.startsWith('Keep') && !path.basename(f).startsWith('.'));
            const rel = all.filter(f => title.includes(path.basename(f))).sort((x, y) => y.length - x.length)[0];
            return rel ? path.join(fixture, rel) : null;
        };
        // Waits for a toast that was not already up: the previous check ends
        // on one ("Moved back from Keep"), and reading that as this press's
        // answer would race the move it is meant to report.
        const press = (key, extra = '') => cdp.evaluate(`(async () => {
            const before = document.querySelector('.toast')?.textContent ?? '';
            window.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}${extra}, bubbles: true }));
            let toast = '';
            for (let i = 0; i < 50; i++) {
                await new Promise(r => setTimeout(r, 100));
                toast = document.querySelector('.toast')?.textContent ?? '';
                if (toast !== before && /Moved|move/.test(toast)) break;
            }
            return toast;
        })()`);
        const src = await onScreen();
        if (!src) throw new Error('could not tell which file is on screen');
        const when = new Date('2019-06-07T08:09:10Z');
        await fs.utimes(src, when, when);
        const moveToast = await press('2');
        const landed = path.join(offDriveDir, path.basename(src));
        const arrived = await fs.stat(landed).catch(() => null);
        check('a cross-drive quick-move moves the file', arrived !== null && !fsSync.existsSync(src), `${moveToast} — landed: ${arrived !== null}, source still there: ${fsSync.existsSync(src)}`);
        check('and keeps its modified date', arrived !== null && Math.floor(arrived.mtimeMs / 1000) === when.getTime() / 1000,
            `mtime ${arrived?.mtime.toISOString()} against ${when.toISOString()}`);
        const undoToast = await press('z', ', metaKey: true');
        await new Promise(r => setTimeout(r, 500));
        const back = await fs.stat(src).catch(() => null);
        check('and keeps it on the way back', back !== null && !fsSync.existsSync(landed) && Math.floor(back.mtimeMs / 1000) === when.getTime() / 1000,
            `${undoToast} — back: ${back?.mtime.toISOString() ?? 'no'}, still off-drive: ${fsSync.existsSync(landed)}`);

        await new Promise(r => setTimeout(r, 1500));
        const locked = await onScreen();
        if (!locked) throw new Error('could not tell which file is on screen');
        spawnSync('chflags', ['uchg', locked]);
        const lockedToast = await press('2');
        spawnSync('chflags', ['nouchg', locked]);
        const strays = await fs.readdir(offDriveDir);
        check('a locked file is not copied and left behind', strays.length === 0 && fsSync.existsSync(locked), `the other drive holds ${JSON.stringify(strays)}`);
        check('and the toast says it is locked, without a path', /locked/.test(lockedToast) && !lockedToast.includes(fixture), lockedToast);
    } catch (e) {
        check('a cross-drive quick-move keeps the date and never leaves two copies', false, e.message);
    }

    // ---------- playback resilience, undo, help ----------
    // Its own library, and its own app launch: the app is single-instance,
    // and these checks must not perturb the counts used above.
    console.log('undecodable media does not freeze the slideshow');
    const resilience = await makeResilienceFixture();
    brokenFixture = resilience.dir;
    let resilienceCount = (await fs.readdir(brokenFixture)).length;
    cdp.close();
    cdp = null;
    await shutdownApp(child);
    child = launchApp(brokenFixture);
    cdp = await attach();

    const opened = await waitForShow(cdp, `/ ${resilienceCount}`);
    check('relaunched against the resilience fixture', opened.trim().endsWith(`/ ${resilienceCount}`), opened);

    // A photo that cannot be decoded used to sit on screen as a broken-image
    // icon. Walk until it is reached; it should remove itself and say so.
    const corrupt = await cdp.evaluate(`(async () => {
        const key = k => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        const title = () => (document.querySelector('.title-bar')?.textContent ?? '').trim();
        // Watch for the toast throughout: it expires, and the skip can happen
        // several presses before the walk ends.
        let sawToast = '';
        const watch = setInterval(() => {
            const t = (document.querySelector('.toast')?.textContent ?? '').trim();
            if (/skipping/i.test(t)) sawToast = t;
        }, 100);
        for (let i = 0; i < 12; i++) {
            if (title().includes('9-corrupt')) break;
            key('ArrowRight');
            await new Promise(r => setTimeout(r, 350));
        }
        // As long as it takes: the photo has to be asked for and refused first,
        // and a slow machine was seen to need more than the 1.8s this allowed.
        const reached = performance.now();
        while (!sawToast && performance.now() - reached < 20000) await new Promise(r => setTimeout(r, 100));
        const after = Math.round(performance.now() - reached);
        await new Promise(r => setTimeout(r, 600));
        clearInterval(watch);
        const img = document.querySelector('img.media-element');
        return JSON.stringify({
            title: title(),
            toast: sawToast, after,
            counter: (document.querySelector('.file-info')?.textContent ?? '').trim(),
            brokenImage: img ? (img.complete && img.naturalWidth === 0) : false,
        });
    })()`).then(JSON.parse);

    check('an undecodable photo is skipped, not left broken on screen',
        !corrupt.title.includes('9-corrupt') && corrupt.brokenImage === false, JSON.stringify(corrupt));
    check('and it says which file it skipped', /skipping 9-corrupt/i.test(corrupt.toast), corrupt.toast);
    // It removed itself from the *view*; the file is untouched on disk, so the
    // on-disk assertion later still counts every fixture file.
    const filesOnDisk = resilienceCount;
    resilienceCount -= 1;
    check('the skipped photo left the playable list',
        corrupt.counter.endsWith(`/ ${resilienceCount}`), corrupt.counter);

    if (opened.trim().endsWith(`/ ${resilienceCount}`)) {
        // Land on the broken video and start the show
        const parked = await cdp.evaluate(`(async () => {
            const key = k => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
            key('ArrowRight');                       // -> 2-broken.mp4
            await new Promise(r => setTimeout(r, 400));
            const title = document.querySelector('.title-bar')?.textContent ?? '';
            key(' ');                                // play
            return title;
        })()`);
        check('slideshow reached the broken video', parked.includes('2-broken'), parked);

        // The old bug: `ended` never fires, so the show sat here for good.
        let movedTo = '';
        for (let i = 0; i < 40; i++) {
            await sleep(500);
            movedTo = await cdp.evaluate(`document.querySelector('.title-bar')?.textContent ?? ''`);
            if (!movedTo.includes('2-broken')) break;
        }
        check('slideshow advances past a video it cannot decode', !movedTo.includes('2-broken'), movedTo);

        await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))`); // pause
        await sleep(300);
    }

    console.log('delete keeps your place, and is undoable');
    const del = await cdp.evaluate(`(async () => {
        const key = k => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        const counter = () => document.querySelector('.file-info')?.textContent?.trim() ?? '';
        const title = () => document.querySelector('.title-bar')?.textContent ?? '';
        // Park on a known image slide first. Landing on a video would let its
        // load/skip toast race the delete toast and make this non-deterministic.
        for (let i = 0; i < 10; i++) {
            if (title().includes('3-last')) break;
            key('ArrowRight');
            await new Promise(r => setTimeout(r, 300));
        }
        await new Promise(r => setTimeout(r, 600));
        const before = { counter: counter(), title: title() };
        key('Backspace');
        await new Promise(r => setTimeout(r, 900));
        const afterDelete = { counter: counter(), title: title(), toast: document.querySelector('.toast')?.textContent ?? '' };
        const undoBtn = document.querySelector('.toast-action');
        const hadUndo = !!undoBtn;
        undoBtn?.click();
        await new Promise(r => setTimeout(r, 1200));
        return JSON.stringify({ before, afterDelete, hadUndo, restored: counter() });
    })()`).then(JSON.parse);

    check('delete offers an undo', del.hadUndo && /undo/i.test(del.afterDelete.toast), del.afterDelete.toast);
    check('delete does not jump back to the first slide',
        !del.afterDelete.counter.startsWith('1 /') || del.before.counter.startsWith('1 /'),
        `${del.before.counter} -> ${del.afterDelete.counter}`);
    check('undo restores the deleted file', del.restored.endsWith(`/ ${resilienceCount}`), `${del.afterDelete.counter} -> ${del.restored}`);
    // Wait out the undo window: an undone delete must never reach the Trash,
    // even after the timer that would otherwise have committed it.
    await sleep(UNDO_WINDOW_MS + 1500);
    const stillOnDisk = await fs.readdir(brokenFixture);
    check('undone delete never reached the Trash even after the window closed',
        stillOnDisk.length === filesOnDisk, JSON.stringify(stillOnDisk));

    console.log('recent notices');
    const recent = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        document.querySelector('button[title="Settings"]').click();
        await sleep(900);
        const list = [...document.querySelectorAll('.recent-notices li')].map(li => li.textContent);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await sleep(500);
        return JSON.stringify(list);
    })()`).then(JSON.parse);
    check('Options keeps the notices that went past', recent.some(n => /Skipping 9-corrupt\.jpg/.test(n)) && recent.some(n => /Deleted 3-last\.jpg/.test(n)),
        JSON.stringify(recent.slice(0, 6)));

    if (resilience.hasMov) {
        console.log('QuickTime .mov playback');
        // .mov was listed as unsupported on the strength of canPlayType,
        // which reports "no" for video/quicktime. That is advisory and here
        // simply wrong — the only question that counts is whether this app,
        // serving the file over media:// with that very Content-Type,
        // actually decodes it.
        const mov = await cdp.evaluate(`(async () => {
            const key = k => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
            for (let i = 0; i < 10; i++) {
                if ((document.querySelector('.title-bar')?.textContent ?? '').includes('5-phone')) break;
                key('ArrowRight');
                await new Promise(r => setTimeout(r, 700));
            }
            const title = document.querySelector('.title-bar')?.textContent ?? '';
            const v = document.querySelector('video.media-element');
            if (!v) return JSON.stringify({ title, found: false });
            await new Promise(r => setTimeout(r, 2000));
            return JSON.stringify({
                title, found: true, w: v.videoWidth, h: v.videoHeight,
                t: v.currentTime, err: v.error ? v.error.code : null,
            });
        })()`).then(JSON.parse);

        check('the scanner offers the .mov to the slideshow at all',
            mov.title.includes('5-phone') && mov.found, JSON.stringify(mov));
        check('and Chromium really decodes it over media://',
            mov.found && mov.w === 320 && mov.h === 240 && !mov.err, JSON.stringify(mov));
        check('and it is playing, not merely loaded',
            mov.found && mov.t > 0, JSON.stringify(mov));
    }

    if (resilience.hasPlayable) {
        console.log('render churn');
        // Video `timeupdate` fires ~4x/s and is the app's highest-frequency
        // render driver. Effects that own the keydown listener must not tear
        // down and re-register on every render: when the hooks feeding their
        // dependency arrays return a fresh object each render, the app
        // re-registers its global listeners several times a second.
        const churn = await cdp.evaluate(`(async () => {
            const key = k => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
            // Navigate to the playable clip
            for (let i = 0; i < 8; i++) {
                if ((document.querySelector('.title-bar')?.textContent ?? '').includes('4-playable')) break;
                key('ArrowRight');
                await new Promise(r => setTimeout(r, 250));
            }
            const onClip = (document.querySelector('.title-bar')?.textContent ?? '').includes('4-playable');
            // The <video> mounts after the slide transition settles, so wait
            // for it — attaching to nothing would leave the measurement below
            // recording zero and passing without testing anything.
            let clip = null;
            for (let i = 0; i < 40; i++) {
                clip = document.querySelector('video.media-element');
                if (clip && clip.readyState >= 2) break;
                await new Promise(r => setTimeout(r, 250));
            }
            if (clip) { clip.currentTime = 0; await clip.play().catch(() => {}); }
            const original = window.addEventListener.bind(window);
            let keydownRegistrations = 0;
            window.addEventListener = function (type, ...rest) {
                if (type === 'keydown') keydownRegistrations++;
                return original(type, ...rest);
            };
            const video = clip ?? document.querySelector('video.media-element');
            const diag = video ? {
                paused: video.paused, readyState: video.readyState,
                duration: video.duration, err: video.error?.code ?? null,
                src: (video.currentSrc || '').split('/').pop(),
            } : null;
            let timeupdates = 0;
            const countTick = () => { timeupdates++; };
            video?.addEventListener('timeupdate', countTick);
            await new Promise(r => setTimeout(r, 5000));
            video?.removeEventListener('timeupdate', countTick);
            return JSON.stringify({ onClip, keydownRegistrations, timeupdates, diag });
        })()`).then(JSON.parse);

        check('measurement landed on the playable clip', churn.onClip, JSON.stringify(churn));
        // Without ticks there are no re-renders, and the check below is vacuous
        check('the clip actually played during the measurement', churn.timeupdates > 5,
            `${churn.timeupdates} timeupdates`);
        // One registration per genuine slide change is fine; one per render
        // is not. The clip drives ~20 timeupdates over 5s.
        check('keydown listener is not re-registered on every render',
            churn.keydownRegistrations <= 4,
            `${churn.keydownRegistrations} registrations over ${churn.timeupdates} timeupdates`);
    }

    console.log('keyboard help');
    const help = await cdp.evaluate(`(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
        await new Promise(r => setTimeout(r, 400));
        const panel = document.querySelector('.shortcuts-panel');
        const rows = document.querySelectorAll('.shortcuts-group li').length;
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await new Promise(r => setTimeout(r, 400));
        return JSON.stringify({ opened: !!panel, rows, closed: !document.querySelector('.shortcuts-panel') });
    })()`).then(JSON.parse);
    check('? opens the shortcut list', help.opened && help.rows > 10, `${help.rows} shortcuts`);
    check('Escape closes it', help.closed);

    // ---------- repeated deletes under shuffle ----------
    // Its own library and launch again, all healthy images: a broken file's
    // skip toast would race the delete toast and make the counts ambiguous.
    //
    // Shuffle is the case that mattered and the one the single name-sorted
    // delete above could never catch. The running order used to be pruned to
    // the current list, so a photo that came back — an undone delete, or one
    // the Trash refused — looked like new media, went to the FRONT, and took
    // the viewer to slide 1 with it.
    console.log('repeated deletes under shuffle keep your place');
    shuffleFixture = await fs.mkdtemp(path.join(FIXTURE_ROOT, 'photo-slap-e2e-shuffle-'));
    for (let i = 1; i <= 8; i++) {
        await sharp(Buffer.from(`<svg width="320" height="240" xmlns="http://www.w3.org/2000/svg"><rect width="320" height="240" fill="hsl(${i * 40} 80% 55%)"/></svg>`))
            .jpeg().toFile(path.join(shuffleFixture, `s${i}.jpg`));
    }
    cdp.close();
    cdp = null;
    await shutdownApp(child);
    // Seeded rather than toggled in the UI: the setting hydrates on mount, so
    // writing it here is what makes the launch deterministic.
    await fs.writeFile(cfg, JSON.stringify({
        shortcutsHintSeen: true, // the first-run hint has its own check, in the last launch
        transitionStyle: 'fade', isShuffle: true, mediaFilter: 'both', sortOrder: 'name',
        // A short duration for the playback check at the end of this launch.
        // Nothing advances before then: the show only plays when asked to.
        isKenBurns: false, isExifEnabled: false, isSmart: false, slideDuration: 1500,
        autoPlayOnOpen: false, remoteEnabled: false,
        shuffleHistory: {}, shuffleSeeds: {},
    }));
    child = launchApp(shuffleFixture);
    cdp = await attach();

    const shuffled = await waitForShow(cdp, '/ 8');
    check('relaunched into a shuffled library', shuffled.includes('/ 8'), shuffled);

    const walk = await cdp.evaluate(`(async () => {
        const key = k => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        const pos = () => (document.querySelector('.file-info')?.textContent ?? '').split('\u00b7')[0].trim();
        for (let i = 0; i < 4; i++) { key('ArrowRight'); await new Promise(r => setTimeout(r, 350)); }
        return pos();
    })()`);
    check('walked into the middle of the shuffle', walk === '5 / 8', walk);

    // Three deletes back to back, all inside the 7s undo window — which is
    // what commits the previous one early, the path a failing Trash takes.
    const repeated = await cdp.evaluate(`(async () => {
        const key = k => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        const pos = () => (document.querySelector('.file-info')?.textContent ?? '').split('\u00b7')[0].trim();
        const steps = [];
        for (let i = 0; i < 3; i++) {
            key('Backspace');
            await new Promise(r => setTimeout(r, 1100));
            steps.push(pos());
        }
        const undoBtn = document.querySelector('.toast-action');
        const hadUndo = !!undoBtn;
        undoBtn?.click();
        await new Promise(r => setTimeout(r, 1400));
        return JSON.stringify({ steps, hadUndo, afterUndo: pos() });
    })()`).then(JSON.parse);

    check('every delete holds the position, not just the first',
        JSON.stringify(repeated.steps) === JSON.stringify(['5 / 7', '5 / 6', '5 / 5']),
        JSON.stringify(repeated.steps));
    check('an undo puts the photo back where it was, not at slide 1',
        repeated.hadUndo && repeated.afterUndo === '5 / 6', `${repeated.afterUndo} (undo offered: ${repeated.hadUndo})`);

    await sleep(UNDO_WINDOW_MS + 1500);
    const shuffleLeft = (await fs.readdir(shuffleFixture)).filter(n => n.endsWith('.jpg'));
    check('the two committed deletes reached the Trash and the undone one did not',
        shuffleLeft.length === 6, `${shuffleLeft.length} left: ${JSON.stringify(shuffleLeft.sort())}`);

    // ⌘Z is the same undo as the toast's button, reached without the mouse.
    const cmdZ = await cdp.evaluate(`(async () => {
        const pos = () => (document.querySelector('.file-info')?.textContent ?? '').split('·')[0].trim();
        const name = () => decodeURIComponent((document.querySelector('img.media-element')?.src ?? '').split('?')[0]).split('/').pop();
        const before = { pos: pos(), name: name() };
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
        await new Promise(r => setTimeout(r, 1100));
        const deleted = pos();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }));
        let after = null;
        for (let i = 0; i < 20; i++) {
            await new Promise(r => setTimeout(r, 150));
            if (name() === before.name) { after = { pos: pos(), name: name() }; break; }
        }
        return JSON.stringify({ before, deleted, after, toast: document.querySelector('.toast')?.textContent ?? '' });
    })()`).then(JSON.parse);
    check('⌘Z undoes a delete and returns to the photo',
        cmdZ.after?.name === cmdZ.before.name && cmdZ.after?.pos === cmdZ.before.pos && /undone/i.test(cmdZ.toast),
        JSON.stringify(cmdZ));
    await sleep(UNDO_WINDOW_MS + 1500);
    const afterCmdZ = (await fs.readdir(shuffleFixture)).filter(n => n.endsWith('.jpg'));
    check('and the file never reached the Trash', afterCmdZ.length === 6, `${afterCmdZ.length} left`);

    // A shuffled show set to play has to actually move. It did not, in a
    // build that never shipped: an effect re-ran itself ~10,000 times a
    // second, and the image timer was torn down and rebuilt on every pass, so
    // it never got to fire. Every other check here drives the show by key,
    // which is why none of them noticed. The timer count is what names the
    // cause if this regresses; the slides moving is what the user sees.
    const playing = await cdp.evaluate(`(async () => {
        const name = () => decodeURIComponent((document.querySelector('img.media-element')?.src ?? '').split('?')[0]).split('/').pop();
        let timers = 0;
        const original = window.setInterval;
        window.setInterval = (fn, ms, ...rest) => { if (ms === 1500) timers++; return original(fn, ms, ...rest); };
        const button = document.querySelector('button[title^="Play/Pause"]');
        if (!button?.classList.contains('active')) button?.click();
        const seen = [name()];
        const started = Date.now();
        while (Date.now() - started < 5500) {
            await new Promise(r => setTimeout(r, 150));
            if (name() && name() !== seen[seen.length - 1]) seen.push(name());
        }
        button?.click();   // pause again
        window.setInterval = original;
        return JSON.stringify({ seen, timers, progress: document.querySelector('.file-info')?.textContent ?? '' });
    })()`).then(JSON.parse);
    check('a shuffled show set to play moves on by itself',
        playing.seen.length >= 3, `${playing.seen.length - 1} advances in 5.5s at 1.5s a slide: ${playing.seen.join(' -> ')}`);
    check('without rebuilding its timer over and over',
        playing.timers > 0 && playing.timers <= 10, `${playing.timers} timers set in 5.5s`);
    // Sidecars are optional. The options panel promises that session-only
    // metadata writes nothing to the user's folders, and the only way to
    // believe that is to look at the folder.
    console.log('session-only metadata writes no sidecar');
    cdp.close();
    cdp = null;
    await shutdownApp(child);
    sidecarFixture = await fs.mkdtemp(path.join(FIXTURE_ROOT, 'photo-slap-e2e-sidecar-'));
    for (let i = 1; i <= 3; i++) {
        await sharp(Buffer.from(`<svg width="320" height="240" xmlns="http://www.w3.org/2000/svg"><rect width="320" height="240" fill="hsl(${i * 90} 70% 50%)"/></svg>`))
            .jpeg().toFile(path.join(sidecarFixture, `m${i}.jpg`));
    }
    await fs.writeFile(cfg, JSON.stringify({
        shortcutsHintSeen: true, // the first-run hint has its own check, in the last launch
        transitionStyle: 'fade', isShuffle: false, mediaFilter: 'both', sortOrder: 'name',
        isKenBurns: false, isExifEnabled: false, isSmart: false, slideDuration: 600000,
        remoteEnabled: false,
        metadataStorage: 'memory',
    }));
    child = launchApp(sidecarFixture);
    cdp = await attach();

    const sidecarShow = await waitForShow(cdp, '/ 3');
    check('relaunched with metadata kept in memory', sidecarShow.includes('/ 3'), sidecarShow);

    await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }))`);
    await sleep(2500);   // comfortably past the 800ms save debounce
    const afterMemory = await fs.readdir(sidecarFixture);
    check('a favorite writes nothing to the library while metadata is session-only',
        !afterMemory.includes('.photo-slap.json'), JSON.stringify(afterMemory));

    // Turning it back on should write what the session is already holding,
    // which also proves the heart press landed somewhere in the first place.
    const flipped = await cdp.evaluate(`(async () => {
        document.querySelector('button[title="Settings"]')?.click();
        await new Promise(r => setTimeout(r, 800));
        const select = [...document.querySelectorAll('.settings-menu select')]
            .find(s => [...s.options].some(o => o.value === 'memory'));
        if (!select) return 'no storage control in the options panel';
        const setValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setValue.call(select, 'sidecar');
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(r => setTimeout(r, 1200));
        return 'ok';
    })()`);
    check('the options panel offers the storage control', flipped === 'ok', flipped);

    const afterSidecar = await fs.readdir(sidecarFixture);
    check('turning sidecars on writes the session that was held in memory',
        afterSidecar.includes('.photo-slap.json'), JSON.stringify(afterSidecar));
    if (afterSidecar.includes('.photo-slap.json')) {
        const written = await fs.readFile(path.join(sidecarFixture, '.photo-slap.json'), 'utf8');
        check('and the favorite pressed while in memory is in it',
            written.includes('m1.jpg'), written.slice(0, 200));
    }
    // ---------------------------------------------------------------
    // Fifth launch: the deep health scan. The shallow scan reads headers,
    // and a header is not evidence — so the fixture is a photo with 60% of
    // its scan data cut off, which reports its full dimensions and looks
    // perfectly healthy until something actually decodes it. A unit test can
    // call the scanner directly; only this can show the flag surviving the
    // checkbox, the preload bridge and the IPC boundary.
    // ---------------------------------------------------------------
    await shutdownApp(child);
    deepFixture = await fs.mkdtemp(path.join(FIXTURE_ROOT, 'photo-slap-e2e-deep-'));
    const bigPhoto = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#b43f2a' } })
        .jpeg({ quality: 92 }).toBuffer();
    await fs.writeFile(path.join(deepFixture, 'healthy.jpg'), bigPhoto);
    await fs.writeFile(path.join(deepFixture, 'truncated.jpg'), bigPhoto.subarray(0, Math.floor(bigPhoto.length * 0.4)));
    await fs.writeFile(cfg, JSON.stringify({
        shortcutsHintSeen: true, // the first-run hint has its own check, in the last launch
        transitionStyle: 'fade', isShuffle: false, mediaFilter: 'both', sortOrder: 'name',
        isKenBurns: false, isExifEnabled: false, isSmart: false, slideDuration: 600000,
        remoteEnabled: false,
    }));
    child = launchApp(deepFixture);
    cdp = await attach();

    const deepShow = await waitForShow(cdp, '/ 2');
    check('relaunched into a library holding one truncated photo', deepShow.includes('/ 2'), deepShow);

    // Through the real preload bridge and the real IPC handler, both ways.
    const scans = JSON.parse(await cdp.evaluate(`(async () => {
        const roots = [${JSON.stringify(deepFixture)}];
        const shallow = await window.api.scanLibraryHealth(roots);
        const deep = await window.api.scanLibraryHealth(roots, { deep: true });
        const names = r => r.issues.filter(i => i.category === 'corrupt').map(i => i.path).sort();
        return JSON.stringify({
            shallowDeep: shallow.deep, deepDeep: deep.deep,
            shallowCorrupt: names(shallow), deepCorrupt: names(deep),
        });
    })()`));
    check('the shallow scan sees nothing wrong with the truncated photo',
        scans.shallowDeep === false && scans.shallowCorrupt.length === 0, JSON.stringify(scans));
    check('the deep scan finds it, and the flag survives the IPC round trip',
        scans.deepDeep === true
        && scans.deepCorrupt.map(p => path.basename(p)).join(',') === 'truncated.jpg', JSON.stringify(scans));

    // And the checkbox a person would actually click.
    const viaUi = await cdp.evaluate(`(async () => {
        document.querySelector('button[title="Settings"]')?.click();
        await new Promise(r => setTimeout(r, 800));
        const open = [...document.querySelectorAll('.settings-menu button')]
            .find(b => b.textContent.includes('Library Health'));
        if (!open) return 'no Library Health button in the options panel';
        open.click();
        for (let i = 0; i < 40 && !document.querySelector('.health-scan-note'); i++) {
            await new Promise(r => setTimeout(r, 500));
        }
        const box = document.querySelector('.health-deep-toggle input');
        if (!box) return 'no deep scan control in the health panel';
        const before = document.querySelector('.health-scan-note').textContent;
        box.click();
        for (let i = 0; i < 60; i++) {
            await new Promise(r => setTimeout(r, 500));
            const note = document.querySelector('.health-scan-note');
            // Keyed on the prefix, not on a whole sentence: a deep scan that
            // reused an earlier one's decodes says so instead, and the old
            // literal match reported "the panel never reported a deep scan"
            // for a panel that had just reported one.
            if (note && note.textContent.includes('Deep scan:')) {
                const corrupt = [...document.querySelectorAll('.health-issue .health-badge')]
                    .filter(b => b.textContent.includes('Corrupt')).length;
                return JSON.stringify({
                    before: before.includes('Headers and structure only'),
                    corrupt,
                    note: note.textContent,
                    smallest: (${SMALLEST_TEXT})(document.querySelector('.health-modal')),
                });
            }
        }
        return 'the panel never reported a deep scan';
    })()`);
    let ui = null;
    try { ui = JSON.parse(viaUi); } catch { /* left null, reported below */ }
    check('ticking the deep scan box re-runs the scan as a deep one',
        ui !== null && ui.before === true, viaUi);
    check('and the panel then lists the photo the shallow scan missed',
        ui !== null && ui.corrupt >= 1, viaUi);
    /**
     * The direct deep scan above already decoded both photos, so this one —
     * a separate scan, through the real IPC and the real cache file in
     * userData — should not decode either of them again. That it still
     * reports the truncated one is the other half: a remembered failure has
     * to reach the report, or a resumed scan would announce a clean library.
     */
    check('no text in Library Health is smaller than 10px — it was 8px in places',
        ui !== null && ui.smallest.min >= 10, JSON.stringify(ui?.smallest));
    check('a second deep scan reuses what the first one decoded',
        ui !== null && /already been decoded/.test(ui.note) && ui.corrupt >= 1,
        ui?.note ?? viaUi);

    /*
     * Moving corrupt files aside, with one of them locked. A file that would
     * not move used to throw out of the quarantine loop: the files before it
     * were moved and never reported, the ones after it never tried, and the
     * panel said nothing had changed. Locked is the likely cause on exFAT,
     * where a camera's read-only attribute shows up as Finder's lock.
     */
    console.log('quarantine carries on past a locked file');
    // Two files any scan calls corrupt, the first of them locked; and the
    // panel re-scans by itself when they appear in the library.
    const lockedCorrupt = path.join(deepFixture, 'a-garbage.jpg');
    const garbage = path.join(deepFixture, 'b-garbage.jpg');
    await fs.writeFile(lockedCorrupt, 'not a photo at all');
    await fs.writeFile(garbage, 'not a photo either');
    spawnSync('chflags', ['uchg', lockedCorrupt]);
    try {
        const quarantine = JSON.parse(await cdp.evaluate(`(async () => {
            const sleep = ms => new Promise(r => setTimeout(r, ms));
            const corrupt = () => [...document.querySelectorAll('.health-issue')]
                .filter(row => row.querySelector('.health-badge')?.textContent.includes('Corrupt') && /garbage/.test(row.textContent)).length;
            document.querySelector('.health-deep-toggle input')?.click(); // a fresh, shallow scan
            for (let i = 0; i < 60 && corrupt() < 2; i++) await sleep(500);
            const found = corrupt();
            window.confirm = () => true;
            const button = [...document.querySelectorAll('.health-actions button')].find(b => b.textContent.includes('Move corrupt aside'));
            button?.click();
            let notice = '';
            for (let i = 0; i < 40 && !/quarantined|couldn't|could not/.test(notice); i++) {
                await sleep(250);
                notice = document.querySelector('.health-notice')?.textContent ?? '';
            }
            await sleep(2500); // and still there once the fresh scan has run
            const later = document.querySelector('.health-notice')?.textContent ?? '';
            return JSON.stringify({ found, notice, later, clicked: !!button });
        })()`));
        const quarantined = await fs.readdir(path.join(deepFixture, '.photo-slap-quarantine')).catch(() => []);
        check('both corrupt files are listed, one of them locked', quarantine.found === 2 && quarantine.clicked, JSON.stringify(quarantine));
        check('the unlocked one is moved aside even though the locked one is not',
            quarantined.includes('b-garbage.jpg') && fsSync.existsSync(lockedCorrupt) && !fsSync.existsSync(garbage),
            `quarantine holds ${JSON.stringify(quarantined)}; locked file still in place: ${fsSync.existsSync(lockedCorrupt)}`);
        check('and the panel says one moved and why the other did not',
            /1 file quarantined/.test(quarantine.notice) && /1 couldn't be moved because it is locked/.test(quarantine.notice), quarantine.notice);
        check('and still says so after the scan that follows', quarantine.later === quarantine.notice, JSON.stringify(quarantine));
    } catch (e) {
        check('quarantine carries on past a locked file', false, e.message);
    } finally {
        spawnSync('chflags', ['nouchg', lockedCorrupt]);
    }

    // ---------------------------------------------------------------
    // Sixth launch: a delete the Trash refuses. The fixture directory is
    // made read-only, so the file cannot be removed from it and
    // shell.trashItem fails for real — no stubbing, the same path an exFAT
    // volume with no .Trashes takes. The file is already out of the show by
    // then, so it comes back seven seconds later, and the question is
    // whether the viewer gets dragged back to the photo it was asked to
    // delete. The counter alone cannot answer that (the list is the same
    // length again), so these checks read the filename on screen.
    // ---------------------------------------------------------------
    console.log('a delete the Trash refuses');
    cdp.close();
    cdp = null;
    await shutdownApp(child);
    trashFailFixture = await fs.mkdtemp(path.join(FIXTURE_ROOT, 'photo-slap-e2e-notrash-'));
    for (let i = 1; i <= 4; i++) {
        await sharp(Buffer.from(`<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg"><rect width="640" height="480" fill="hsl(${i * 70} 70% 50%)"/></svg>`))
            .jpeg().toFile(path.join(trashFailFixture, `t${i}.jpg`));
    }
    // t4 is locked the way Finder's Get Info › Locked does it — and the way an
    // exFAT drive shows a file with the Windows read-only attribute.
    spawnSync('chflags', ['uchg', path.join(trashFailFixture, 't4.jpg')]);
    await fs.writeFile(cfg, JSON.stringify({
        shortcutsHintSeen: true, // the first-run hint has its own check, in the last launch
        transitionStyle: 'fade', isShuffle: false, mediaFilter: 'both', sortOrder: 'name',
        isKenBurns: false, isExifEnabled: false, isSmart: false, slideDuration: 600000,
        remoteEnabled: false,
        metadataStorage: 'memory',
    }));
    child = launchApp(trashFailFixture);
    cdp = await attach();

    const noTrashShow = await waitForShow(cdp, '/ 4');
    check('relaunched into a library with a locked photo in it', noTrashShow.includes('/ 4'), noTrashShow);

    /*
     * First, the fallback: a refusal the check cannot see coming. The folder
     * is writable when Delete is pressed, so the photo leaves the show — and
     * read-only by the time the undo window ends, so the Trash refuses it.
     */
    const pressed = await cdp.evaluate(`(async () => {
        const name = () => decodeURIComponent((document.querySelector('img.media-element')?.src ?? '').split('?')[0]).split('/').pop();
        const pos = () => document.querySelector('.file-info')?.textContent?.trim();
        const press = k => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        press('ArrowRight');
        await new Promise(r => setTimeout(r, 1200));
        const before = { name: name(), pos: pos() };
        press('Backspace');
        await new Promise(r => setTimeout(r, 1500));
        return JSON.stringify({ before, removed: { name: name(), pos: pos() } });
    })()`).then(JSON.parse);
    await fs.chmod(trashFailFixture, 0o500);
    const refusedLate = await cdp.evaluate(`(async () => {
        const name = () => decodeURIComponent((document.querySelector('img.media-element')?.src ?? '').split('?')[0]).split('/').pop();
        const pos = () => document.querySelector('.file-info')?.textContent?.trim();
        // The notice appears when the trash is attempted, one undo window
        // later, and is gone a few seconds after that. Poll for it rather
        // than sleeping past the window and reading once: a single late read
        // reports an empty toast whether or not one was ever shown, which is
        // exactly the false negative this check had to begin with.
        let toast = '';
        let action = '';
        for (let i = 0; i < 60; i++) {
            await new Promise(r => setTimeout(r, 250));
            const el = document.querySelector('.toast');
            const text = el?.textContent ?? '';
            if (text && /Couldn't move/i.test(text)) {
                toast = text;
                action = el.querySelector('.toast-action')?.textContent ?? '';
                break;
            }
        }
        // The notice and the list are two separate updates; wait for the
        // list, bounded, then read both.
        for (let i = 0; i < 20 && !(pos() ?? '').endsWith('/ 4'); i++) {
            await new Promise(r => setTimeout(r, 150));
        }
        return JSON.stringify({ after: { name: name(), pos: pos() }, toast, action });
    })()`).then(JSON.parse);
    const refused = { ...pressed, ...refusedLate };

    check('the photo it was asked to delete left the show', refused.removed.name !== refused.before.name,
        JSON.stringify(refused));
    check('a refused delete leaves the viewer where it was, not back on the deleted photo',
        refused.after.name === refused.removed.name, JSON.stringify(refused));
    check('and it says the Trash would not take the file, with the reason',
        /Trash/i.test(refused.toast) && /t2\.jpg/.test(refused.toast),
        JSON.stringify(refused.toast));
    // The notice carries an action deliberately: `useToast` drops a plain
    // message arriving while an actionable toast is still protecting itself,
    // and the delete's own Undo toast runs for exactly the undo window - the
    // same duration as the timer that fires this one. Carrying an action
    // takes the outcome out of that race.
    check('and offers somewhere to go about it',
        refused.action.includes('Reveal'), JSON.stringify(refused));

    const stillThere = (await fs.readdir(trashFailFixture)).filter(n => n.endsWith('.jpg'));
    check('the refused file is still on disk and back in the list',
        stillThere.length === 4 && refused.after.pos.endsWith('/ 4'),
        `${stillThere.length} files, counter ${refused.after.pos}`);

    /*
     * Now the folder is read-only before Delete is pressed, which the check
     * can see: the photo must never leave the show, and the reason comes at
     * once rather than seven seconds later after a "Deleted".
     */
    const upfront = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const name = () => decodeURIComponent((document.querySelector('img.media-element')?.src ?? '').split('?')[0]).split('/').pop();
        const pos = () => document.querySelector('.file-info')?.textContent?.trim();
        // Let the last notice go, so the one read below is this delete's.
        for (let i = 0; i < 40 && document.querySelector('.toast')?.textContent; i++) await sleep(250);
        const before = { name: name(), pos: pos() };
        const t0 = performance.now();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
        const seen = new Set();
        let ms = null;
        for (let i = 0; i < 40; i++) {
            const t = document.querySelector('.toast')?.textContent ?? '';
            if (t) { seen.add(t); if (ms === null) ms = Math.round(performance.now() - t0); }
            if (name() !== before.name) seen.add('LEFT THE SHOW');
            await sleep(25);
        }
        const action = document.querySelector('.toast .toast-action')?.textContent ?? '';
        // And nothing turns up later: no trash was attempted.
        for (let i = 0; i < 36; i++) {
            const t = document.querySelector('.toast')?.textContent ?? '';
            if (t) seen.add(t);
            if (name() !== before.name) seen.add('LEFT THE SHOW');
            await sleep(250);
        }
        return JSON.stringify({ before, after: { name: name(), pos: pos() }, ms, action, seen: [...seen] });
    })()`).then(JSON.parse);
    check('a delete the Trash cannot take is refused when it is pressed, with the reason',
        upfront.ms !== null && upfront.ms < 1000 && upfront.seen.some(t => /read-only/.test(t)),
        `${upfront.ms}ms — ${JSON.stringify(upfront.seen)}`);
    check('and the photo never leaves the show, and no "Deleted" is ever shown',
        !upfront.seen.includes('LEFT THE SHOW') && !upfront.seen.some(t => /Deleted|Couldn't move/.test(t))
            && upfront.after.name === upfront.before.name && upfront.after.pos === upfront.before.pos,
        JSON.stringify(upfront));
    check('and it offers Finder', upfront.action.includes('Reveal'), upfront.action);
    await fs.chmod(trashFailFixture, 0o700);

    /*
     * A locked photo: refused at once, named as locked rather than as a
     * permission problem, and "Unlock and Trash" then does both.
     */
    const lockedRun = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const name = () => decodeURIComponent((document.querySelector('img.media-element')?.src ?? '').split('?')[0]).split('/').pop();
        const pos = () => document.querySelector('.file-info')?.textContent?.trim();
        for (let i = 0; i < 40 && document.querySelector('.toast')?.textContent; i++) await sleep(250);
        for (let i = 0; i < 8 && name() !== 't4.jpg'; i++) {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            await sleep(900);
        }
        const before = { name: name(), pos: pos() };
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
        let toast = '', action = '';
        for (let i = 0; i < 40 && !toast; i++) {
            await sleep(25);
            toast = document.querySelector('.toast')?.textContent ?? '';
            action = document.querySelector('.toast .toast-action')?.textContent ?? '';
        }
        const refused = { name: name(), pos: pos() };
        document.querySelector('.toast .toast-action')?.click();
        let afterToast = '';
        for (let i = 0; i < 40 && !/Deleted/.test(afterToast); i++) {
            await sleep(100);
            afterToast = document.querySelector('.toast')?.textContent ?? '';
        }
        // The toast lands with the delete; the outgoing slide is still fading
        // out under it, so wait (bounded) for the one on screen to change.
        for (let i = 0; i < 30 && name() === 't4.jpg'; i++) await sleep(100);
        return JSON.stringify({ before, toast, action, refused, afterToast, after: { name: name(), pos: pos() } });
    })()`).then(JSON.parse);
    check('a locked photo is refused at once, and called locked',
        lockedRun.before.name === 't4.jpg' && /t4\.jpg.*locked/.test(lockedRun.toast) && !/Deleted|permission/.test(lockedRun.toast)
            && lockedRun.refused.name === 't4.jpg' && lockedRun.refused.pos === lockedRun.before.pos,
        JSON.stringify(lockedRun));
    check('and offers to unlock it', lockedRun.action === 'Unlock and Trash', lockedRun.action);
    check('Unlock and Trash deletes it like any other photo, Undo and all',
        /Deleted t4\.jpg/.test(lockedRun.afterToast) && lockedRun.after.pos.endsWith('/ 3') && lockedRun.after.name !== 't4.jpg',
        JSON.stringify(lockedRun));
    let lockedGone = false;
    for (let i = 0; i < 40 && !lockedGone; i++) {
        await sleep(250);
        lockedGone = !(await fs.readdir(trashFailFixture)).includes('t4.jpg');
    }
    check('and once the undo window is over it is really in the Trash', lockedGone,
        JSON.stringify(await fs.readdir(trashFailFixture)));

    // The log has to say why, in a form that can be shared: the cause, and
    // none of the user's file names.
    const logText = await fs.readFile(path.join(userData.dir, 'photo-slap.log'), 'utf8').catch(() => '');
    const logged = logText.trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } });
    const refusals = logged.filter(e => e?.event === 'trash-failed');
    const latest = refusals[refusals.length - 1];
    check('the log records why the Trash refused it — the folder is not writable',
        latest?.parentWritable === false && latest?.ext === '.jpg' && latest?.volume?.fsType && latest?.error?.message,
        JSON.stringify(latest ?? null).slice(0, 300));
    const upfrontLogged = logged.filter(e => e?.event === 'trash-refused').map(e => `${e.block}/${e.fileFlags}`);
    check('and records the refusals made up front, the lock among them',
        upfrontLogged.some(e => e.startsWith('folder-read-only')) && upfrontLogged.some(e => e.startsWith('locked/') && e.includes('uchg')),
        JSON.stringify(upfrontLogged));
    check('and names none of the files in the folder', !/t[1-4]\.jpg/.test(logText) && !logText.includes(trashFailFixture),
        `${refusals.length} refusal(s) logged, ${logText.length} bytes`);


    console.log('deleting keeps your place, all the way through');
    cdp.close();
    cdp = null;
    await shutdownApp(child);
    // Six different photos and four identical copies of a seventh, under
    // shuffle. The duplicate review trashes a group one file after another,
    // a few milliseconds apart — and a second removal landing before the
    // first one's rebuild had run its effects lost its pin and threw the
    // show back to slide 1. A single Backspace never had that timing, which
    // is why nothing caught it; and the old check read the position once,
    // 1.5s in, long before the file reached the Trash.
    placeFixture = await fs.mkdtemp(path.join(FIXTURE_ROOT, 'photo-slap-e2e-place-'));
    const placeJpeg = hue => sharp(Buffer.from(`<svg width="320" height="240" xmlns="http://www.w3.org/2000/svg"><rect width="320" height="240" fill="hsl(${hue} 70% 50%)"/></svg>`)).jpeg().toBuffer();
    for (let i = 1; i <= 6; i++) await fs.writeFile(path.join(placeFixture, `u${i}.jpg`), await placeJpeg(i * 50));
    const copy = await placeJpeg(333);
    for (let i = 1; i <= 4; i++) await fs.writeFile(path.join(placeFixture, `dup${i}.jpg`), copy);
    await fs.writeFile(cfg, JSON.stringify({
        shortcutsHintSeen: true, // the first-run hint has its own check, in the last launch
        transitionStyle: 'fade', isShuffle: true, mediaFilter: 'both', sortOrder: 'name',
        isKenBurns: false, isExifEnabled: false, isSmart: false, slideDuration: 600000,
        remoteEnabled: false, metadataStorage: 'memory', autoPlayOnOpen: false,
    }));
    child = launchApp(placeFixture);
    cdp = await attach();
    const placeShow = await waitForShow(cdp, '/ 10');
    check('relaunched into a shuffled library with a group of copies', placeShow.includes('/ 10'), placeShow);

    const kept = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const btnByText = txt => [...document.querySelectorAll('button')]
            .find(b => b.textContent.toUpperCase().includes(txt.toUpperCase()));
        const pos = () => (document.querySelector('.file-info')?.textContent ?? '').trim().split(/\\s+/).slice(0, 3).join(' ');
        const name = () => document.querySelector('.title-bar')?.textContent ?? '';
        const press = k => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        await sleep(1200);
        // Somewhere other than slide 1, on a photo the review will not touch.
        for (let i = 0; i < 12 && (pos().startsWith('1 /') || pos().startsWith('2 /') || name().startsWith('dup')); i++) {
            press('ArrowRight');
            await sleep(700);
        }
        const before = { pos: pos(), name: name() };
        document.querySelector('button[title="Settings"]').click();
        await sleep(500);
        btnByText('FIND DUPLICATES').click();
        await sleep(300);
        btnByText('START SCAN').click();
        for (let i = 0; i < 80 && !document.querySelector('.step-exact, .step-done'); i++) await sleep(250);
        btnByText('Review one by one')?.click();
        for (let i = 0; i < 40 && !document.querySelector('.dedupe-tile-best'); i++) await sleep(100);
        await sleep(300);
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        for (let i = 0; i < 40 && !document.querySelector('.step-done'); i++) await sleep(150);
        for (let i = 0; i < 100 && document.querySelector('.dedupe-undo-bar'); i++) await sleep(100);
        btnByText('CLOSE')?.click();
        await sleep(800);
        return JSON.stringify({ before, after: { pos: pos(), name: name() } });
    })()`).then(JSON.parse);
    check('the review trashed three copies, one after another', kept.after.pos.endsWith('/ 7'), JSON.stringify(kept));
    check('and the same photo stayed on screen',
        kept.before.name.startsWith('u') && kept.after.name === kept.before.name, JSON.stringify(kept));

    // Backspace, then watch: through the undo window, the moment the file
    // reaches the Trash, and the folder watcher noticing — not one look at 1.5s.
    const watched = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const pos = () => (document.querySelector('.file-info')?.textContent ?? '').trim().split(/\\s+/).slice(0, 3).join(' ');
        const name = () => document.querySelector('.title-bar')?.textContent ?? '';
        const deleted = name();
        const from = pos();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
        await sleep(1000);
        const landed = { pos: pos(), name: name() };
        const seen = [];
        for (let i = 0; i < 22; i++) {
            await sleep(500);
            const now = pos() + ' ' + name();
            if (seen[seen.length - 1] !== now) seen.push(now);
        }
        return JSON.stringify({ deleted, from, landed, seen });
    })()`).then(JSON.parse);
    const placeLeft = (await fs.readdir(placeFixture)).filter(n => n.endsWith('.jpg'));
    // Same slide number, different photo: the next one moved up into the
    // place of the one deleted. Not "anything but slide 1" — under shuffle the
    // photo can legitimately be on slide 1 already (the copies trashed above
    // may all have come before it), and that check then failed at random.
    const slideNo = p => Number(p.split(' / ')[0]);
    const total = p => Number(p.split(' / ')[1]);
    const expectedSlide = Math.min(slideNo(watched.from), total(watched.from) - 1);
    check('a delete moves to the next photo, keeping the slide number',
        total(watched.landed.pos) === total(watched.from) - 1 && slideNo(watched.landed.pos) === expectedSlide
            && watched.landed.name !== watched.deleted,
        `${watched.from} ${watched.deleted} -> ${watched.landed.pos} ${watched.landed.name}`);
    check('and stays there through the undo window, the trash and the folder watcher',
        watched.seen.length === 1 && watched.seen[0] === `${watched.landed.pos} ${watched.landed.name}`,
        JSON.stringify(watched.seen));
    check('the deleted photo really did reach the Trash', !placeLeft.includes(watched.deleted), JSON.stringify(placeLeft));

    console.log('a wipe clears the photo it covers');
    cdp.close();
    cdp = null;
    await shutdownApp(child);
    /*
     * A wide green photo, then a tall red one, under the iris. The tall one
     * covers only the middle of the window, so a wipe that reveals it must
     * also clear the green either side — it used to leave the old photo
     * standing there for the whole wipe, then blink it away. Checked on real
     * screen pixels: at a point inside the iris but outside the new photo,
     * green must never show.
     */
    wipeFixture = await fs.mkdtemp(path.join(FIXTURE_ROOT, 'photo-slap-e2e-wipe-'));
    await sharp({ create: { width: 1600, height: 900, channels: 3, background: '#20c040' } }).jpeg().toFile(path.join(wipeFixture, 'a-wide.jpg'));
    await sharp({ create: { width: 500, height: 900, channels: 3, background: '#d02030' } }).jpeg().toFile(path.join(wipeFixture, 'b-tall.jpg'));
    await fs.writeFile(cfg, JSON.stringify({
        shortcutsHintSeen: true, // the first-run hint has its own check, in the last launch
        transitionStyle: 'iris', transitionSpeed: 'normal', isShuffle: false, mediaFilter: 'both', sortOrder: 'name',
        isKenBurns: false, isExifEnabled: false, isSmart: false, isAmbientColor: false, slideDuration: 600000,
        remoteEnabled: false, metadataStorage: 'memory', autoPlayOnOpen: false, showSlideTimer: false,
    }));
    child = launchApp(wipeFixture);
    cdp = await attach();
    // Settings hydrate after the first slide mounts: two changes to arm the iris.
    await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        await sleep(1500);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); await sleep(1200);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })); await sleep(1200);
    })()`);
    const geo = await cdp.evaluate(`JSON.stringify({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, on: document.querySelector('.title-bar')?.textContent })`).then(JSON.parse);
    // Just left of the tall photo's edge: outside the new photo, and as close
    // to the middle as that allows, so the iris covers it for most of the
    // wipe. A probe further out was inside for so short a stretch that a
    // loaded machine caught it in one screenshot, and the check failed for
    // want of evidence rather than for any fault. The tall photo is fitted
    // to the window's height, so its edge follows from its 500x900 shape.
    const tallLeft = (geo.w - geo.h * (500 / 900)) / 2;
    const probe = { x: Math.round(tallLeft - 24), y: Math.round(geo.h * 0.5) };
    const distance = Math.hypot(probe.x - geo.w / 2, probe.y - geo.h / 2);
    const circleRadius = pct => (pct / 100) * Math.hypot(geo.w, geo.h) / Math.SQRT2;
    const wipeFrames = [];
    let covered = [];
    // The iris is over in half a second, and a hosted Mac takes one or two
    // screenshots in that time: run it again until there are enough to judge.
    let wipes = 0;
    for (; wipes < 6 && covered.length < 4; wipes++) {
        if (wipes > 0) {
            await cdp.evaluate(`(async () => {
                const sleep = ms => new Promise(r => setTimeout(r, ms));
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })); await sleep(1200);
            })()`);
        }
        await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))`);
        for (let i = 0; i < 14; i++) {
            const state = await cdp.evaluate(`JSON.stringify([...document.querySelectorAll('.viewer-container > .slide-frame')].map(el => getComputedStyle(el).clipPath))`).then(JSON.parse);
            const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
            const { data, info } = await sharp(Buffer.from(shot.data, 'base64')).raw().toBuffer({ resolveWithObject: true });
            const px = (Math.round(probe.y * geo.dpr) * info.width + Math.round(probe.x * geo.dpr)) * info.channels;
            const [r, g, b] = [data[px], data[px + 1], data[px + 2]];
            const incoming = state.length === 2 ? state[1] : null;
            const radius = incoming && /circle\(([\d.]+)%/.exec(incoming);
            wipeFrames.push({ both: state.length === 2, inside: !!radius && circleRadius(parseFloat(radius[1])) > distance, rgb: [r, g, b] });
        }
        covered = wipeFrames.filter(f => f.both && f.inside);
    }
    const green = covered.filter(f => f.rgb[1] > 120 && f.rgb[1] > f.rgb[0] + 60);
    check('started from the wide photo', geo.on === 'a-wide.jpg', geo.on);
    check('the probe was caught inside the iris mid-wipe', covered.length >= 4, `${covered.length} of ${wipeFrames.length} frames, ${wipes} wipe(s)`);
    check('and the old photo never shows inside the wipe', covered.length > 0 && green.length === 0,
        JSON.stringify(wipeFrames.map(f => `${f.both ? 'both' : 'one'}/${f.inside ? 'in' : 'out'}:${f.rgb.join(',')}`)));

    console.log('photos edited while they are on show');
    /*
     * Chromium paints a picture it still has in memory without asking for it
     * again, so an edited photo could stay the old one for as long as the app
     * ran. Both photos are replaced here, the one
     * on screen and the one before it, the way an editor saves: written beside
     * the photo and renamed over it. Read from real screen pixels.
     */
    const colourAt = async (x, y) => {
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        const { data, info } = await sharp(Buffer.from(shot.data, 'base64')).raw().toBuffer({ resolveWithObject: true });
        const px = (Math.round(y * geo.dpr) * info.width + Math.round(x * geo.dpr)) * info.channels;
        const [r, g, b] = [data[px], data[px + 1], data[px + 2]];
        if (b > 150 && r < 90 && g < 110) return 'blue';
        if (r > 180 && g > 140 && b < 90) return 'yellow';
        if (r > 150 && g < 90) return 'red';
        return g > 140 && r < 90 ? 'green' : `${r},${g},${b}`;
    };
    const onSlide = () => colourAt(geo.w / 2, geo.h / 2);
    const inGrid = async () => {
        await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g' }))`);
        await new Promise(r => setTimeout(r, 2000));
        const cells = await cdp.evaluate(`JSON.stringify([...document.querySelectorAll('.grid-cell img')].map(el => {
            const box = el.getBoundingClientRect();
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        }))`).then(JSON.parse);
        const colours = [];
        for (const { x, y } of cells) colours.push(await colourAt(x, y));
        await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g' }))`);
        await new Promise(r => setTimeout(r, 800));
        return colours.join(' ');
    };
    const beforeEdit = `${await onSlide()} | ${await inGrid()}`;
    check('both photos have been seen as they were', beforeEdit === 'red | green red', beforeEdit);
    for (const [name, width, background] of [['a-wide.jpg', 1600, '#f0c020'], ['b-tall.jpg', 500, '#2040d0']]) {
        const beside = path.join(wipeFixture, `.${name}.tmp`);
        await sharp({ create: { width, height: 900, channels: 3, background } }).jpeg().toFile(beside);
        await fs.rename(beside, path.join(wipeFixture, name));
    }
    const editedAt = Date.now();
    let editedSlide = await onSlide();
    while (editedSlide !== 'blue' && Date.now() - editedAt < 25_000) {
        await new Promise(r => setTimeout(r, 300));
        editedSlide = await onSlide();
    }
    check('the photo on screen becomes the edited one', editedSlide === 'blue', `${editedSlide} after ${Date.now() - editedAt}ms`);
    const stillOn = await cdp.evaluate(`document.querySelector('.title-bar')?.textContent`);
    check('without the show moving', stillOn === 'b-tall.jpg', stillOn);
    await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))`);
    await new Promise(r => setTimeout(r, 1500));
    const goneBack = await onSlide();
    check('and so is one gone back to', goneBack === 'yellow', goneBack);
    const gridAfter = await inGrid();
    check('and both in the grid', gridAfter === 'yellow blue', gridAfter);

    console.log('similar photos, a page of groups at a time');
    cdp.close();
    cdp = null;
    await shutdownApp(child);
    /*
     * Three groups of genuinely similar photos — an original, a half-size
     * copy and a low-quality resave of each — and two photos like nothing
     * else.
     */
    bulkFixture = await fs.mkdtemp(path.join(FIXTURE_ROOT, 'photo-slap-e2e-bulk-'));
    const bk = (...p) => path.join(bulkFixture, ...p);
    const pattern = {
        g1: '<rect width="600" height="900" fill="white"/>',                                   // left half white
        g2: '<rect width="1200" height="450" fill="white"/>',                                  // top half white
        g3: [0, 1, 2, 3].flatMap(r => [0, 1, 2, 3].filter(c => (r + c) % 2 === 0)
            .map(c => `<rect x="${c * 300}" y="${r * 225}" width="300" height="225" fill="white"/>`)).join(''), // checkerboard
        u1: '<polygon points="0,0 1200,0 0,900" fill="white"/>',                               // diagonal
        u2: '<circle cx="600" cy="450" r="330" fill="white"/>',                                // circle
    };
    const bulkSvg = name => Buffer.from(`<svg width="1200" height="900" xmlns="http://www.w3.org/2000/svg"><rect width="1200" height="900" fill="black"/>${pattern[name]}</svg>`);
    for (const g of ['g1', 'g2', 'g3']) {
        await sharp(bulkSvg(g)).jpeg({ quality: 95 }).toFile(bk(`${g}-orig.jpg`));
        await sharp(bulkSvg(g)).resize(600, 450).jpeg({ quality: 95 }).toFile(bk(`${g}-small.jpg`));
        await sharp(bulkSvg(g)).jpeg({ quality: 30 }).toFile(bk(`${g}-q30.jpg`));
    }
    for (const u of ['u1', 'u2']) await sharp(bulkSvg(u)).jpeg({ quality: 95 }).toFile(bk(`${u}.jpg`));
    await fs.writeFile(cfg, JSON.stringify({
        shortcutsHintSeen: true, // the first-run hint has its own check, in the last launch
        transitionStyle: 'fade', isShuffle: true, mediaFilter: 'both', sortOrder: 'name',
        isKenBurns: false, isExifEnabled: false, isSmart: false, slideDuration: 600000,
        remoteEnabled: false, metadataStorage: 'memory', autoPlayOnOpen: false, dedupeDecisions: {},
    }));
    child = launchApp(bulkFixture);
    cdp = await attach();
    const bulkShow = await waitForShow(cdp, '/ 11');
    check('relaunched into a library of similar photos', bulkShow.includes('/ 11'), bulkShow);

    const bulkPage = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const btnByText = txt => [...document.querySelectorAll('button')].find(b => b.textContent.toUpperCase().includes(txt.toUpperCase()));
        const name = () => document.querySelector('.title-bar')?.textContent ?? '';
        const press = k => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        await sleep(1200);
        // Watch a photo no group will touch, wherever it sits in the shuffle.
        for (let i = 0; i < 12 && !name().startsWith('u'); i++) { press('ArrowRight'); await sleep(700); }
        const watching = name();
        document.querySelector('button[title="Settings"]').click();
        await sleep(500);
        btnByText('FIND DUPLICATES').click();
        await sleep(300);
        const slider = document.querySelector('.strictness-slider');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, '1'); // Strict
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(100);
        btnByText('START SCAN').click();
        for (let i = 0; i < 160 && !document.querySelector('.step-bulk, .step-done'); i++) await sleep(250);
        for (let i = 0; i < 60 && document.querySelector('.bulk-apply')?.disabled !== false; i++) await sleep(100);
        await sleep(300);
        const rowOf = g => [...document.querySelectorAll('.bulk-row')].find(r => r.querySelector('[title$="/' + g + '-orig.jpg"]'));
        const read = () => [...document.querySelectorAll('.bulk-row')].map(r => ({
            files: [...r.querySelectorAll('.bulk-tile')].map(t => t.getAttribute('title').split('/').pop()).sort(),
            best: r.querySelector('.dedupe-tile-best')?.closest('.bulk-tile')?.getAttribute('title').split('/').pop(),
            kept: [...r.querySelectorAll('.bulk-tile.kept')].map(t => t.getAttribute('title').split('/').pop()).sort(),
        }));
        const initial = read();
        const label0 = document.querySelector('.bulk-apply')?.textContent ?? '';
        // The keyboard, as a person working through a page would: Up and Down
        // choose a row, K keeps it all, a digit toggles a photo in it.
        const bodyKey = k => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        const rowsNow = () => [...document.querySelectorAll('.bulk-row')];
        const focusRow = async target => {
            const want = rowsNow().indexOf(target);
            let at = rowsNow().findIndex(r => r.classList.contains('bulk-focused'));
            while (at !== want) { bodyKey(want > at ? 'ArrowDown' : 'ArrowUp'); await sleep(80); at = rowsNow().findIndex(r => r.classList.contains('bulk-focused')); if (at < 0) break; }
        };
        // g2: these are "not duplicates" — K keeps them all.
        await focusRow(rowOf('g2'));
        bodyKey('k');
        await sleep(150);
        // g3: keep the small copy too, by its number in the row.
        await focusRow(rowOf('g3'));
        const g3Tiles = [...rowOf('g3').querySelectorAll('.bulk-tile')];
        bodyKey(String(g3Tiles.findIndex(t => t.getAttribute('title').endsWith('/g3-small.jpg')) + 1));
        await sleep(150);
        // g1: the last kept photo cannot be sent.
        rowOf('g1').querySelector('[title$="/g1-orig.jpg"]').click();
        await sleep(150);
        const after = read();
        const label1 = document.querySelector('.bulk-apply')?.textContent ?? '';
        return JSON.stringify({ watching, initial, label0, after, label1, header: document.querySelector('.progress-indicator')?.textContent ?? '' });
    })()`).then(JSON.parse);
    const rowFor = (rows, g) => rows.find(r => r.files.includes(`${g}-orig.jpg`));
    check('a Strict scan opens a page of groups, not one group', bulkPage.initial.length === 3 && /Groups 1–3 of 3/.test(bulkPage.header),
        `${bulkPage.header} ${JSON.stringify(bulkPage.initial.map(r => r.files))}`);
    check('each group is the original, its small copy and its resave',
        ['g1', 'g2', 'g3'].every(g => JSON.stringify(rowFor(bulkPage.initial, g)?.files) === JSON.stringify([`${g}-orig.jpg`, `${g}-q30.jpg`, `${g}-small.jpg`])),
        JSON.stringify(bulkPage.initial.map(r => r.files)));
    check('every row already keeps its best photo — the original, and only it',
        ['g1', 'g2', 'g3'].every(g => { const r = rowFor(bulkPage.initial, g); return r?.best === `${g}-orig.jpg` && JSON.stringify(r.kept) === `["${g}-orig.jpg"]`; }),
        JSON.stringify(bulkPage.initial.map(r => [r.best, r.kept])));
    check('the Apply button says what the page will trash', /TRASH 6 FROM 3 GROUPS/.test(bulkPage.label0), bulkPage.label0);
    check('K, a digit, and a refused last-keeper click all count',
        /TRASH 3 FROM 2 GROUPS/.test(bulkPage.label1)
            && JSON.stringify(rowFor(bulkPage.after, 'g1').kept) === '["g1-orig.jpg"]'
            && JSON.stringify(rowFor(bulkPage.after, 'g3').kept) === '["g3-orig.jpg","g3-small.jpg"]',
        `${bulkPage.label1} ${JSON.stringify(bulkPage.after.map(r => r.kept))}`);

    // A photo edited between the scan and Apply is no longer known to be a
    // lesser copy of anything, and must be left where it is.
    const editedLater = new Date(Date.now() + 60_000);
    await fs.utimes(bk('g1-q30.jpg'), editedLater, editedLater);

    /*
     * The undo window. Apply moves on at once, but nothing reaches the Trash
     * for seven seconds; ⌘Z inside them brings the page back exactly as it
     * was left. Checked on disk, because "the screen moved on" and "the files
     * stayed" are separate claims.
     */
    const firstApply = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        for (let i = 0; i < 40 && !document.querySelector('.dedupe-undo-bar'); i++) await sleep(50);
        return JSON.stringify({ bar: document.querySelector('.dedupe-undo-bar')?.textContent ?? '', done: !!document.querySelector('.step-done') });
    })()`).then(JSON.parse);
    const duringWindow = (await fs.readdir(bulkFixture)).filter(n => n.endsWith('.jpg')).length;
    check('Apply moves on at once but trashes nothing yet', /Moving 3 files/.test(firstApply.bar) && duringWindow === 11,
        `${JSON.stringify(firstApply)}, ${duringWindow} photos on disk`);
    const undone = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }));
        for (let i = 0; i < 40 && !(document.querySelector('.step-bulk') && document.querySelector('.bulk-apply')?.disabled === false); i++) await sleep(100);
        await sleep(300);
        const rowOf = g => [...document.querySelectorAll('.bulk-row')].find(r => r.querySelector('[title$="/' + g + '-orig.jpg"]'));
        // Reports rather than throws when the page is not back: a probe that
        // throws aborts the whole run and hides every check after it.
        const kept = g => rowOf(g) ? [...rowOf(g).querySelectorAll('.bulk-tile.kept')].map(t => t.getAttribute('title').split('/').pop()).sort() : null;
        return JSON.stringify({
            bar: !!document.querySelector('.dedupe-undo-bar'),
            label: document.querySelector('.bulk-apply')?.textContent ?? '',
            g2: rowOf('g2')?.className ?? '',
            g3: kept('g3'),
        });
    })()`).then(JSON.parse);
    await sleep(8000); // past the window the undone action would have had
    const afterUndo = (await fs.readdir(bulkFixture)).filter(n => n.endsWith('.jpg')).length;
    check('⌘Z brings the page back exactly as it was left — keep-all, extra keeper and all',
        !undone.bar && /TRASH 3 FROM 2 GROUPS/.test(undone.label) && /bulk-mode-keepAll/.test(undone.g2)
            && JSON.stringify(undone.g3) === '["g3-orig.jpg","g3-small.jpg"]',
        JSON.stringify(undone));
    check('and nothing reached the Trash, even after the window', afterUndo === 11, `${afterUndo} photos on disk`);

    const applied = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        for (let i = 0; i < 80 && !document.querySelector('.step-done'); i++) await sleep(150);
        // This time the window runs out, and the trash lands.
        for (let i = 0; i < 100 && document.querySelector('.dedupe-undo-bar'); i++) await sleep(100);
        for (let i = 0; i < 100 && !document.querySelector('.dedupe-done-note'); i++) await sleep(100);
        await sleep(400);
        const notes = [...document.querySelectorAll('.dedupe-done-note')].map(n => n.textContent);
        const status = document.querySelector('.step-done h3')?.textContent ?? '';
        [...document.querySelectorAll('button')].find(b => b.textContent === 'CLOSE')?.click();
        await sleep(900);
        return JSON.stringify({ notes, status, on: document.querySelector('.title-bar')?.textContent ?? '', pos: document.querySelector('.file-info')?.textContent ?? '' });
    })()`).then(JSON.parse);
    const bulkLeft = (await fs.readdir(bulkFixture)).filter(n => n.endsWith('.jpg')).sort();
    const expectedLeft = ['g1-orig.jpg', 'g1-q30.jpg', 'g2-orig.jpg', 'g2-q30.jpg', 'g2-small.jpg', 'g3-orig.jpg', 'g3-small.jpg', 'u1.jpg', 'u2.jpg'];
    check('Enter applied the whole page — exactly the marked photos went', JSON.stringify(bulkLeft) === JSON.stringify(expectedLeft), JSON.stringify(bulkLeft));
    check('the final screen counts what went, and the photo it left alone',
        applied.notes.some(n => /^2 files moved to the Trash/.test(n)) && applied.notes.some(n => /1 copy was left alone/.test(n)), JSON.stringify(applied));
    check('the photo on screen stayed on screen', applied.on === bulkPage.watching && applied.pos.includes('/ 9'),
        `${bulkPage.watching} -> ${applied.on} (${applied.pos})`);

    const rescan = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const btnByText = txt => [...document.querySelectorAll('button')].find(b => b.textContent.toUpperCase().includes(txt.toUpperCase()));
        document.querySelector('button[title="Settings"]').click();
        await sleep(500);
        btnByText('FIND DUPLICATES').click();
        await sleep(300);
        const slider = document.querySelector('.strictness-slider');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, '1');
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(100);
        btnByText('START SCAN').click();
        for (let i = 0; i < 160 && !document.querySelector('.step-bulk, .step-done'); i++) await sleep(250);
        for (let i = 0; i < 60 && document.querySelector('.step-bulk') && document.querySelector('.bulk-apply')?.disabled !== false; i++) await sleep(100);
        const header = document.querySelector('.progress-indicator')?.textContent ?? '';
        const rows = [...document.querySelectorAll('.bulk-row')].map(r => [...r.querySelectorAll('.bulk-tile')].map(t => t.getAttribute('title').split('/').pop()).sort());
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true })); // keep the lot, not applied yet
        await sleep(100);
        return JSON.stringify({ header, rows });
    })()`).then(JSON.parse);
    // g2 was kept whole and g3's two keepers were kept on purpose: answered.
    // g1's resave was left alone, so that pair is still an open question.
    check('a re-scan asks only what is still open', rescan.rows.length === 1
        && JSON.stringify(rescan.rows[0]) === '["g1-orig.jpg","g1-q30.jpg"]' && /2 already decided/.test(rescan.header),
        JSON.stringify(rescan));

    /*
     * Quit on the spot, with that page open and a choice made on it: the
     * review has to be there to carry on with, choice and all, without a scan.
     */
    console.log('a review picked up again, and copies that were cropped or turned');
    cdp.close();
    cdp = null;
    await shutdownApp(child);
    const scene = `<svg width="1200" height="900" xmlns="http://www.w3.org/2000/svg"><rect width="1200" height="900" fill="#345"/>
        <circle cx="300" cy="250" r="170" fill="#fc6"/><rect x="560" y="120" width="420" height="190" fill="#b32"/><polygon points="120,820 420,480 640,800" fill="#dfe"/>
        <rect x="760" y="430" width="120" height="380" fill="#121"/><circle cx="1010" cy="640" r="110" fill="#8cf"/><rect x="480" y="370" width="200" height="60" fill="#fff"/></svg>`;
    const drawn = () => sharp(Buffer.from(scene));
    await drawn().jpeg({ quality: 95 }).toFile(bk('s-orig.jpg'));
    await drawn().extract({ left: 90, top: 40, width: 1050, height: 800 }).jpeg({ quality: 90 }).toFile(bk('s-crop.jpg'));
    await drawn().rotate(90).jpeg({ quality: 90 }).toFile(bk('s-turned.jpg'));
    await drawn().flop().resize(800).jpeg({ quality: 90 }).toFile(bk('s-mirror.jpg'));
    child = launchApp(bulkFixture);
    cdp = await attach();
    const again = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const btnByText = txt => [...document.querySelectorAll('button')].find(b => b.textContent.toUpperCase().includes(txt.toUpperCase()));
        const read = () => [...document.querySelectorAll('.bulk-row')].map(r => [...r.querySelectorAll('.bulk-tile')].map(t => t.getAttribute('title').split('/').pop()).sort());
        const openFinder = async () => {
            document.querySelector('button[title="Settings"]').click();
            await sleep(500);
            btnByText('FIND DUPLICATES').click();
            await sleep(600);
        };
        const pageReady = async () => {
            for (let i = 0; i < 240 && !document.querySelector('.step-bulk, .step-done'); i++) await sleep(250);
            for (let i = 0; i < 60 && document.querySelector('.step-bulk') && document.querySelector('.bulk-apply')?.disabled !== false; i++) await sleep(100);
        };
        for (let i = 0; i < 60 && !document.querySelector('button[title="Settings"]'); i++) await sleep(250);
        await openFinder();
        const offered = document.querySelector('.dedupe-resume')?.textContent ?? '';
        btnByText('CONTINUE LAST REVIEW')?.click();
        if (offered) await pageReady();
        const resumed = { rows: read(), mode: document.querySelector('.bulk-row')?.className ?? '', header: document.querySelector('.progress-indicator')?.textContent ?? '' };
        document.querySelector('.dedupe-modal .close-btn').click();
        await sleep(400);
        await openFinder();
        const slider = document.querySelector('.strictness-slider');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, '2'); // Normal
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(100);
        btnByText('START SCAN').click();
        await pageReady();
        const normal = read();
        // The same slider on the page itself: tighter and back, with no scan.
        let scanned = false;
        const slideTo = async level => {
            const onPage = document.querySelector('.bulk-level .strictness-slider');
            if (!onPage) return ['no slider'];
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(onPage, level);
            onPage.dispatchEvent(new Event('input', { bubbles: true }));
            for (let i = 0; i < 20; i++) { await sleep(50); scanned ||= !!document.querySelector('.step-scanning'); }
            await pageReady();
            return read();
        };
        const strict = await slideTo('1');
        const back = await slideTo('2');
        document.querySelector('.dedupe-modal .close-btn').click();
        await sleep(400);
        return JSON.stringify({ offered, resumed, normal, strict, back, scanned });
    })()`).then(JSON.parse);
    check('a review cut short by quitting is offered again, and comes back as it was left',
        /1 group to go through/.test(again.offered) && JSON.stringify(again.resumed.rows) === '[["g1-orig.jpg","g1-q30.jpg"]]'
            && /bulk-mode-keepAll/.test(again.resumed.mode) && /Groups 1–1 of 1/.test(again.resumed.header), JSON.stringify(again));
    check('Normal finds the copies that were cropped, turned and mirrored',
        again.normal.some(g => JSON.stringify(g) === '["s-crop.jpg","s-mirror.jpg","s-orig.jpg","s-turned.jpg"]'), JSON.stringify(again.normal));
    check('the match slider on the page parts them, and finds them again, without a scan',
        !again.scanned && JSON.stringify(again.strict) === '[["g1-orig.jpg","g1-q30.jpg"]]' && JSON.stringify(again.back) === JSON.stringify(again.normal),
        JSON.stringify([again.strict, again.back, again.scanned]));

    console.log('clearing exact duplicates in one step');
    cdp.close();
    cdp = null;
    await shutdownApp(child);
    // Photos/ and Backup/ hold the same p1 three times over; Inbox/ has a
    // "(1)" copy of p2. Alias/ is a symlink to Photos/ and Backup/hard.jpg a
    // hard link to Photos/p2.jpg: one file under two names each, which must
    // never be offered as a copy — trashing the symlinked "copy" of a file
    // trashes the file itself, keeper and all.
    exactFixture = await fs.mkdtemp(path.join(FIXTURE_ROOT, 'photo-slap-e2e-exact-'));
    const ex = (...p) => path.join(exactFixture, ...p);
    for (const d of ['Photos', 'Backup', 'Inbox']) await fs.mkdir(ex(d));
    const exactJpeg = async hue => sharp(Buffer.from(`<svg width="320" height="240" xmlns="http://www.w3.org/2000/svg"><rect width="320" height="240" fill="hsl(${hue} 70% 50%)"/><circle cx="${hue % 300}" cy="120" r="40" fill="white"/></svg>`)).jpeg().toBuffer();
    const p1 = await exactJpeg(30);
    const p2 = await exactJpeg(150);
    await fs.writeFile(ex('Photos', 'p1.jpg'), p1);
    await fs.writeFile(ex('Backup', 'p1.jpg'), p1);
    await fs.writeFile(ex('Backup', 'p1 copy.jpg'), p1);
    await fs.writeFile(ex('Photos', 'p2.jpg'), p2);
    await fs.writeFile(ex('Inbox', 'p2 (1).jpg'), p2);
    await fs.writeFile(ex('u.jpg'), await exactJpeg(270));
    await fs.symlink('Photos', ex('Alias'));
    // Not media and not visible: the space report counts both, apart.
    await fs.writeFile(ex('notes.txt'), Buffer.alloc(1000));
    await fs.mkdir(ex('.cache'));
    await fs.writeFile(ex('.cache', 'blob.bin'), Buffer.alloc(2000));
    await fs.link(ex('Photos', 'p2.jpg'), ex('Backup', 'hard.jpg'));
    await fs.writeFile(cfg, JSON.stringify({
        shortcutsHintSeen: true, // the first-run hint has its own check, in the last launch
        transitionStyle: 'fade', isShuffle: false, mediaFilter: 'both', sortOrder: 'name',
        isKenBurns: false, isExifEnabled: false, isSmart: false, slideDuration: 600000,
        remoteEnabled: false,
        metadataStorage: 'memory',
        dedupeDecisions: {},
    }));
    child = launchApp(exactFixture);
    cdp = await attach();

    const exactShow = await waitForShow(cdp, '/ 7');
    check('relaunched into a library of scattered copies', exactShow.includes('/ 7'), exactShow);

    const summary = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const btnByText = txt => [...document.querySelectorAll('button')]
            .find(b => b.textContent.toUpperCase().includes(txt.toUpperCase()));
        document.querySelector('button[title="Settings"]').click();
        await sleep(500);
        btnByText('FIND DUPLICATES').click();
        await sleep(300);
        btnByText('START SCAN').click();
        for (let i = 0; i < 80 && !document.querySelector('.step-exact, .step-review, .step-done'); i++) await sleep(250);
        const shown = !!document.querySelector('.step-exact');
        const select = document.querySelector('.dedupe-exact-prefer select');
        const options = select ? [...select.options].map(o => o.textContent) : [];
        // Photos/, not Backup/: by name order the default rule already keeps
        // Backup/p1.jpg, so only a preference for Photos/ can show it working.
        const before = [...document.querySelectorAll('.dedupe-exact-examples li')].map(li => li.textContent.trim());
        const photos = select ? [...select.options].find(o => o.textContent.startsWith('Photos')) : null;
        if (photos) {
            Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, photos.value);
            select.dispatchEvent(new Event('change', { bubbles: true }));
            await sleep(300);
        }
        return JSON.stringify({
            shown,
            heading: document.querySelector('.step-exact h3')?.textContent ?? '',
            options,
            before,
            examples: [...document.querySelectorAll('.dedupe-exact-examples li')].map(li => li.textContent.trim()),
            button: document.querySelector('.dedupe-clear-all')?.textContent ?? '',
        });
    })()`).then(JSON.parse);
    check('an exact scan stops at a summary rather than a group at a time', summary.shown, JSON.stringify(summary));
    check('it counts one file under two names as one file, not a copy',
        /^2 files have identical copies — 3 extra copies/.test(summary.heading), summary.heading);
    check('it offers the folders the copies are spread across',
        summary.options.some(o => o.startsWith('Photos')) && summary.options.some(o => o.startsWith('Backup')),
        JSON.stringify(summary.options));
    check('by default it keeps the copy without "copy" in its name',
        summary.before.some(e => e.startsWith('Backup/p1.jpg') && /\+1 more/.test(e)), JSON.stringify(summary.before));
    check('choosing a folder makes its copy the one kept',
        summary.examples.some(e => e.startsWith('Photos/p1.jpg') && /\+1 more/.test(e)), JSON.stringify(summary.examples));
    check('the button says how many it will trash', /TRASH 3/.test(summary.button), summary.button);

    // A copy that changes after the scan compared it is no longer known to
    // be a copy of anything, and must be left where it is.
    const later = new Date(Date.now() + 60_000);
    await fs.utimes(ex('Inbox', 'p2 (1).jpg'), later, later);

    const cleared = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        document.querySelector('.dedupe-clear-all').click();
        for (let i = 0; i < 80 && !document.querySelector('.step-done'); i++) await sleep(250);
        const notes = [...document.querySelectorAll('.dedupe-done-note')].map(n => n.textContent);
        const status = document.querySelector('.step-done h3')?.textContent ?? '';
        [...document.querySelectorAll('button')].find(b => b.textContent === 'CLOSE')?.click();
        await sleep(800);
        return JSON.stringify({ status, notes, after: document.querySelector('.file-info')?.textContent ?? '' });
    })()`).then(JSON.parse);
    const exists = async (...p) => fs.access(ex(...p)).then(() => true, () => false);
    const onDisk = {
        keeper: await exists('Photos', 'p1.jpg'),
        trashedBackup: !(await exists('Backup', 'p1.jpg')),
        trashedCopy: !(await exists('Backup', 'p1 copy.jpg')),
        edited: await exists('Inbox', 'p2 (1).jpg'),
        p2: await exists('Photos', 'p2.jpg'),
        hard: await exists('Backup', 'hard.jpg'),
        unique: await exists('u.jpg'),
    };
    check('one click kept one copy and trashed the rest', onDisk.keeper && onDisk.trashedBackup && onDisk.trashedCopy,
        JSON.stringify(onDisk));
    check('the keeper is still the photo it was', (await fs.readFile(ex('Photos', 'p1.jpg'))).equals(p1));
    check('a copy edited after the scan was left alone, and the final screen says so',
        onDisk.edited && cleared.notes.some(n => /1 copy was left alone/.test(n)), JSON.stringify(cleared.notes));
    check('the hard-linked file and its other name both survive', onDisk.p2 && onDisk.hard && onDisk.unique,
        JSON.stringify(onDisk));
    check('the final screen says what went to the Trash', cleared.notes.some(n => /^2 files moved to the Trash/.test(n)),
        JSON.stringify(cleared));
    check('the slideshow dropped the trashed copies', cleared.after.endsWith('/ 5'), cleared.after);

    console.log('space report');
    const space = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const btnByText = txt => [...document.querySelectorAll('button')]
            .find(b => b.textContent.toUpperCase().includes(txt.toUpperCase()));
        document.querySelector('button[title="Settings"]').click();
        await sleep(500);
        btnByText('Space Report')?.click();
        for (let i = 0; i < 60 && !document.querySelector('.space-report'); i++) await sleep(250);
        const heading = document.querySelector('.space-section h4')?.textContent ?? '';
        const legend = [...document.querySelectorAll('.space-legend-item')].map(e => e.textContent.trim());
        const folders = [...document.querySelectorAll('.space-row-head .space-row-name')].map(e => e.textContent);
        const largest = [...document.querySelectorAll('.space-file-row')].map(e => e.getAttribute('title'));
        const drive = document.querySelector('.space-volume-text')?.textContent ?? '';
        const driveTrash = document.querySelector('.space-trash')?.textContent ?? '';
        // Backspace trashes the slide on screen; behind this window it must not.
        const before = document.querySelector('.file-info')?.textContent ?? '';
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
        await sleep(800);
        const afterKey = document.querySelector('.file-info')?.textContent ?? '';
        // Play the largest photo, and land on it.
        const row = [...document.querySelectorAll('.space-file-row')].find(r => r.querySelector('.space-play'));
        const wanted = row?.getAttribute('title')?.split('/').pop() ?? '';
        row?.querySelector('.space-play')?.click();
        await sleep(1500);
        return JSON.stringify({
            heading, legend, folders, largest, drive, driveTrash, before, afterKey, wanted,
            open: !!document.querySelector('.space-report'),
            onScreen: document.querySelector('.title-bar')?.textContent ?? '',
        });
    })()`).then(JSON.parse);
    // Left on disk: Photos/p1.jpg, Photos/p2.jpg (and its hard link, one file),
    // Inbox/p2 (1).jpg, u.jpg, notes.txt and .cache/blob.bin. Alias/ is a
    // symlink to Photos/ and counts for nothing.
    check('the report counts every file once, through the links', /^6 files/.test(space.heading), space.heading);
    check('it splits photos from everything else, and hidden files apart',
        space.legend.some(l => /^Photos .*4 files$/.test(l)) && space.legend.some(l => /^Other files .*1 file$/.test(l))
            && space.legend.some(l => /^Hidden .*1 file$/.test(l)),
        JSON.stringify(space.legend));
    check('it adds up by folder', ['Photos', 'Inbox'].every(f => space.folders.includes(f)) && !space.folders.includes('Alias'),
        JSON.stringify(space.folders));
    check('the largest files never list a path through the symlink',
        space.largest.length === 5 && !space.largest.some(p => p.includes('/Alias/')), JSON.stringify(space.largest));
    check('it says how full the drive is', /free of .* on this drive/.test(space.drive), space.drive);
    if (fixtureVolume) {
        // Everything this run has deleted so far is in the image's own Trash,
        // the duplicates cleared a moment ago among it: the report has to say
        // how much that is, because none of it is free space yet.
        const inTrash = await countTrash(path.join(fixtureVolume.mount, '.Trashes', String(process.getuid())));
        const shown = /\(([\d,]+) files?\)/.exec(space.driveTrash);
        check("it says what is sitting in the drive's Trash, counted right",
            inTrash >= 2 && !!shown && Number(shown[1].replace(/,/g, '')) === inTrash && /in this drive's Trash/.test(space.driveTrash),
            `${space.driveTrash || '(no line)'} — ${inTrash} file(s) really there`);
    }
    check('a key pressed in the report never reaches the slideshow', space.before === space.afterKey,
        `${space.before} -> ${space.afterKey}`);
    check('Play closes the report and shows that file', !space.open && space.onScreen === space.wanted,
        `wanted ${space.wanted}, showing ${space.onScreen}, report open: ${space.open}`);

    console.log('a folder opened at launch, with auto-play on');
    cdp.close();
    cdp = null;
    await shutdownApp(child);
    /*
     * Auto-Play On Open never worked for the folder an app is launched with —
     * the login-item photo frame, the one setup that depends on it. The
     * launch-time open is set up on the first render, before settings have
     * hydrated, and it read the default. Nothing here is pressed: the show
     * has to start by itself. The same launch checks the controls size,
     * seeded Large and then changed through the real options panel.
     */
    autoplayFixture = await fs.mkdtemp(path.join(FIXTURE_ROOT, 'photo-slap-e2e-autoplay-'));
    for (const [n, c] of [['a', '#2050c0'], ['b', '#c05020'], ['c', '#20a060']]) {
        await sharp({ create: { width: 800, height: 600, channels: 3, background: c } }).jpeg().toFile(path.join(autoplayFixture, `${n}.jpg`));
    }
    await fs.writeFile(cfg, JSON.stringify({
        shortcutsHintSeen: true, // the first-run hint has its own check, in the last launch
        transitionStyle: 'fade', transitionSpeed: 'fast', isShuffle: false, mediaFilter: 'both', sortOrder: 'name',
        isKenBurns: false, isExifEnabled: false, isSmart: false, isAmbientColor: false, slideDuration: 1500,
        remoteEnabled: false, metadataStorage: 'memory', autoPlayOnOpen: true, frameMode: false, cullingMode: false,
        controlsPosition: 'bottom', controlsSize: 'large',
    }));
    child = launchApp(autoplayFixture);
    cdp = await attach();
    const autoplay = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const seen = new Set();
        for (let i = 0; i < 40; i++) { seen.add(document.querySelector('.file-info')?.textContent ?? ''); await sleep(250); }
        return JSON.stringify([...seen]);
    })()`).then(JSON.parse);
    check('the show starts by itself on a folder opened at launch', autoplay.some(c => /^[23] \/ 3$/.test(c)), JSON.stringify(autoplay));

    const sizes = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const bar = () => { const r = document.querySelector('.control-bar').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; };
        const setSize = async value => {
            document.querySelector('button[title="Settings"]').click();
            await sleep(500);
            const select = [...document.querySelectorAll('.setting-item')]
                .find(l => /controls size/i.test(l.querySelector('.setting-label')?.textContent ?? ''))?.querySelector('select');
            if (!select) return false;
            Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set.call(select, value);
            select.dispatchEvent(new Event('change', { bubbles: true }));
            await sleep(200);
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
            await sleep(600);
            return true;
        };
        const large = bar();
        const found = await setSize('medium');
        const medium = bar();
        await setSize('small');
        const small = bar();
        return JSON.stringify({ found, large, medium, small, window: innerWidth });
    })()`).then(JSON.parse);
    const ratio = (a, b) => +(a.w / b.w).toFixed(2);
    check('the options panel offers a controls size', sizes.found, JSON.stringify(sizes));
    check('Large draws the controls bigger than Medium, and Small smaller',
        ratio(sizes.large, sizes.medium) > 1.3 && ratio(sizes.medium, sizes.small) > 1.25,
        `large/medium ${ratio(sizes.large, sizes.medium)}, medium/small ${ratio(sizes.medium, sizes.small)} — ${JSON.stringify(sizes)}`);
    check('and the bar still fits in the window at Large', sizes.large.w < sizes.window, `${sizes.large.w}px in a ${sizes.window}px window`);

    // The pointer hides with the controls. A real mouse movement over CDP,
    // then stillness: the arrow must be gone from the photo once the
    // controls have hidden, and back on the next movement.
    const cursorOnPhoto = () => cdp.evaluate(`getComputedStyle(document.querySelector('.viewer-container .media-element') ?? document.querySelector('.viewer-container')).cursor`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 400, y: 300 });
    await sleep(300);
    const cursorMoving = await cursorOnPhoto();
    await sleep(3800);
    const cursorStill = await cursorOnPhoto();
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 420, y: 310 });
    await sleep(300);
    const cursorBack = await cursorOnPhoto();
    check('the pointer hides with the controls, and comes back when the mouse moves',
        cursorMoving !== 'none' && cursorStill === 'none' && cursorBack !== 'none',
        `moving: ${cursorMoving}, still: ${cursorStill}, moved again: ${cursorBack}`);

    /*
     * A video is compared by one frame. Two different clips that both open
     * on black, and two different recordings with no picture, used to give
     * that frame the same fingerprint and come back as duplicates — one of
     * each pre-picked for the Trash, at Strict. Only the real copy may group.
     */
    console.log('videos that only look alike at the start');
    blankVideoFixture = await fs.mkdtemp(path.join(FIXTURE_ROOT, 'photo-slap-e2e-blankvideo-'));
    const bv = (...p) => path.join(blankVideoFixture, ...p);
    const ff = args => spawnSync('ffmpeg', ['-v', 'error', '-y', ...args]).status === 0;
    const madeVideos = ff(['-f', 'lavfi', '-i', 'color=black:size=320x240:rate=15:d=2', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=15:d=3',
            '-filter_complex', '[0][1]concat=n=2:v=1', '-pix_fmt', 'yuv420p', bv('fade-a.mp4')])
        && ff(['-f', 'lavfi', '-i', 'color=black:size=320x240:rate=15:d=2', '-f', 'lavfi', '-i', 'mandelbrot=size=320x240:rate=15',
            '-filter_complex', '[1]trim=duration=3,setpts=PTS-STARTPTS[m];[0][m]concat=n=2:v=1', '-pix_fmt', 'yuv420p', bv('fade-b.mp4')])
        && ff(['-i', bv('fade-a.mp4'), '-vf', 'scale=160:-2', '-crf', '32', bv('fade-a-copy.mp4')])
        && ff(['-f', 'lavfi', '-i', 'sine=frequency=440:d=3', '-c:a', 'aac', bv('voice-a.mp4')])
        && ff(['-f', 'lavfi', '-i', 'sine=frequency=880:d=4', '-c:a', 'aac', bv('voice-b.mp4')]);
    if (!madeVideos) {
        console.log('  (no ffmpeg — skipping)');
    } else {
        cdp.close();
        cdp = null;
        await shutdownApp(child);
        await fs.writeFile(cfg, JSON.stringify({
            shortcutsHintSeen: true, // the first-run hint has its own check, in the last launch
            transitionStyle: 'fade', isShuffle: false, mediaFilter: 'both', sortOrder: 'name',
            isKenBurns: false, isExifEnabled: false, isSmart: false, slideDuration: 600000,
            remoteEnabled: false, metadataStorage: 'memory', autoPlayOnOpen: false, dedupeDecisions: {},
        }));
        child = launchApp(blankVideoFixture);
        cdp = await attach();
        const blank = await cdp.evaluate(`(async () => {
            const sleep = ms => new Promise(r => setTimeout(r, ms));
            const btnByText = txt => [...document.querySelectorAll('button')].find(b => b.textContent.toUpperCase().includes(txt.toUpperCase()));
            await sleep(800);
            document.querySelector('button[title="Settings"]').click();
            await sleep(500);
            btnByText('FIND DUPLICATES').click();
            await sleep(300);
            const slider = document.querySelector('.strictness-slider');
            // Normal: the copy is a small, heavily compressed re-encode, which
            // Strict does not call the same video.
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, '2');
            slider.dispatchEvent(new Event('input', { bubbles: true }));
            const videos = document.querySelector('.dedupe-videos-option input')?.checked;
            await sleep(100);
            btnByText('START SCAN').click();
            for (let i = 0; i < 160 && !document.querySelector('.step-bulk, .step-done'); i++) await sleep(250);
            await sleep(300);
            const groups = [...document.querySelectorAll('.bulk-row')].map(r =>
                [...r.querySelectorAll('.bulk-tile')].map(t => t.getAttribute('title').split('/').pop()).sort());
            return JSON.stringify({ videos, groups, done: document.querySelector('.step-done h3')?.textContent ?? '' });
        })()`).then(JSON.parse);
        check('a copy of a video that opens on black is still found', blank.videos === true
            && blank.groups.some(g => JSON.stringify(g) === '["fade-a-copy.mp4","fade-a.mp4"]'), JSON.stringify(blank));
        check('and different videos are not called duplicates for sharing a black start, or having no picture',
            blank.groups.length === 1 && blank.groups[0].length === 2, JSON.stringify(blank));
    }

    /*
     * A library whose drive goes away in the middle of a show. A slide that
     * failed to load used to be dropped from the show on the spot, so with
     * the drive unplugged every slide failed and went, one after another, and
     * nothing put them back when it returned — measured at 21 photos in 15
     * seconds over a 50,000-photo exFAT library. The fixture lives on a disk
     * image of its own, opened one folder down so the folder really goes with
     * the volume, and the image is detached and re-attached under a playing
     * show. Every photo has to still be in the show at the end, nothing may
     * be announced as skipped, the show has to say what it is waiting for and
     * stop advancing, and then carry on by itself once the drive is back.
     */
    if (process.platform === 'darwin') {
        console.log("a library whose drive goes away mid-show");
        if (cdp) cdp.close();
        cdp = null;
        await shutdownApp(child);
        dropoutBase = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-e2e-dropout-'));
        const dropImage = path.join(dropoutBase, 'drive.sparseimage');
        const dropMount = path.join(dropoutBase, 'mnt');
        await fs.mkdir(dropMount);
        const attachDrive = () => spawnSync('hdiutil', ['attach', '-quiet', '-nobrowse', '-mountpoint', dropMount, dropImage]).status === 0;
        const detachDrive = () => unplugVolume(dropMount, path.join(dropMount, 'Photos'));
        const madeDrive = spawnSync('hdiutil', ['create', '-quiet', '-size', '256m', '-type', 'SPARSE', '-fs', 'APFS', '-volname', 'photo-slap-e2e-drive', dropImage]).status === 0
            && attachDrive();
        process.on('exit', () => { spawnSync('hdiutil', ['detach', '-quiet', '-force', dropMount]); });
        check('a second disk image to unplug', madeDrive);
        const dropFixture = path.join(dropMount, 'Photos');
        await fs.mkdir(dropFixture);
        // More photos than the preloader keeps decoded and the show reaches in
        // the window it is unplugged for: with eight, every slide was already
        // in memory, nothing failed, and the show simply kept looping.
        const dropJpegs = 60;
        for (let i = 0; i < dropJpegs; i++) {
            await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 30 * i, g: 120, b: 200 - 20 * i } } })
                .jpeg().toFile(path.join(dropFixture, `drop-${i}.jpg`));
        }
        // Large HEICs, last by name so the show does not reach them before it
        // is paused: a deep scan decodes them one at a time, a few hundred ms
        // each, which is the window the drive is pulled in further down.
        // Ten: a hosted Mac has taken six seconds over each.
        const dropHeics = 10;
        {
            const noise = Buffer.alloc(3000 * 2000 * 3);
            for (let p = 0; p < noise.length; p++) noise[p] = (p * 2654435761) >>> 24;
            const seedJpg = path.join(dropoutBase, 'seed.jpg');
            await sharp(noise, { raw: { width: 3000, height: 2000, channels: 3 } }).jpeg({ quality: 90 }).toFile(seedJpg);
            const seedHeic = path.join(dropoutBase, 'seed.heic');
            spawnSync('sips', ['-s', 'format', 'heic', seedJpg, '--out', seedHeic], { stdio: 'ignore' });
            for (let i = 0; i < dropHeics; i++) await fs.copyFile(seedHeic, path.join(dropFixture, `zz-scan-${String(i).padStart(2, '0')}.heic`));
        }
        const dropCount = dropJpegs + dropHeics;
        await fs.writeFile(cfg, JSON.stringify({
            shortcutsHintSeen: true, // the first-run hint has its own check, in the last launch
            transitionStyle: 'fade', transitionSpeed: 'fast', isShuffle: false, mediaFilter: 'both', sortOrder: 'name',
            isKenBurns: false, isExifEnabled: false, isSmart: false, isAmbientColor: false, slideDuration: 500, showSlideTimer: true,
            remoteEnabled: false, metadataStorage: 'memory', autoPlayOnOpen: true, frameMode: false, cullingMode: false,
        }));
        child = launchApp(dropFixture);
        cdp = await attach();
        const watchShow = ms => cdp.evaluate(`(async () => {
            const sleep = ms => new Promise(r => setTimeout(r, ms));
            const seen = [];
            for (let t = 0; t < ${ms}; t += 100) {
                const img = document.querySelector('.viewer-container img.media-element');
                seen.push({
                    t,
                    counter: (document.querySelector('.file-info')?.textContent ?? '').trim(),
                    toast: document.querySelector('.toast')?.textContent ?? '',
                    waiting: !!document.querySelector('.library-outage'),
                    timer: !!document.querySelector('.slide-timer'),
                    painted: !!img && img.complete && img.naturalWidth > 0,
                });
                await sleep(100);
            }
            return JSON.stringify(seen);
        })()`).then(JSON.parse);
        const totalOf = s => s.counter.split('/')[1]?.trim();
        const playing = await watchShow(3000);
        check('the show is playing before the drive goes', new Set(playing.map(s => s.counter)).size > 1, playing.map(s => s.counter).join(' '));

        check('the drive is unplugged', await detachDrive());
        const away = await watchShow(9000);
        const totalsAway = [...new Set(away.map(totalOf))];
        const skipped = [...new Set(away.map(s => s.toast).filter(t => /skipping|can't be displayed|can't play/i.test(t)))];
        check('with the drive gone, no photo leaves the show', totalsAway.length === 1 && totalsAway[0] === String(dropCount),
            `totals seen: ${totalsAway.join(', ')}`);
        check('and none is announced as skipped', skipped.length === 0, skipped.join(' | '));
        const holdFrom = away.findIndex(s => s.waiting);
        check('the show says it is waiting for its library', holdFrom !== -1,
            holdFrom === -1 ? `never shown in ${away.length / 10}s` : `shown ${holdFrom / 10}s after the drive went`);
        const heldCounters = new Set(away.slice(holdFrom === -1 ? away.length : holdFrom).map(s => s.counter));
        check('and stops advancing while it waits', holdFrom !== -1 && heldCounters.size === 1 && away.slice(holdFrom).every(s => s.waiting),
            `counters after the notice: ${[...heldCounters].join(', ')}`);
        check('nor shows a countdown to a next slide that is not coming', holdFrom !== -1 && away.slice(holdFrom).every(s => !s.timer));

        /*
         * The health scan made the same mistake, and kept it. With the drive
         * gone every read fails, and a failed read looked exactly like
         * damage: photos reported corrupt and offered for quarantine, and a
         * deep scan wrote "did not decode" for each into deep-verify.json, so
         * every later deep scan called them corrupt without reading them.
         * Run with the drive still unplugged, through the real panel and the
         * real cache file, then again once it is back.
         */
        // This launch's photos only: the settings folder is shared with the
        // earlier deep-scan launch, whose truncated photo is a failure on
        // purpose and is rightly still remembered.
        const readVerified = async () => Object.fromEntries(Object.entries(
            JSON.parse(await fs.readFile(path.join(userData.dir, 'deep-verify.json'), 'utf8').catch(() => '{}')),
        ).filter(([p]) => p.startsWith(dropFixture + path.sep)));
        const healthAway = await cdp.evaluate(`(async () => {
            const sleep = ms => new Promise(r => setTimeout(r, ms));
            const direct = await window.api.scanLibraryHealth(${JSON.stringify([dropFixture])}, { deep: true });
            document.querySelector('button[title="Settings"]')?.click();
            await sleep(800);
            const open = [...document.querySelectorAll('.settings-menu button')].find(b => b.textContent.includes('Library Health'));
            if (!open) return JSON.stringify({ error: 'no Library Health button' });
            open.click();
            for (let i = 0; i < 40 && !document.querySelector('.health-scan-note'); i++) await sleep(250);
            document.querySelector('.health-deep-toggle input')?.click();
            let note = null;
            for (let i = 0; i < 60 && !note; i++) {
                await sleep(250);
                note = document.querySelector('.health-scan-note.unreachable');
            }
            const corruptBadges = [...document.querySelectorAll('.health-issue .health-badge')].filter(b => b.textContent.includes('Corrupt')).length;
            const result = {
                direct: { incomplete: direct.incomplete, corrupt: direct.summary.corrupt, orphans: direct.summary['orphan-sidecar'] },
                note: note?.textContent ?? null,
                notes: [...document.querySelectorAll('.health-scan-note')].map(n => n.textContent).join(' / '),
                deepTicked: !!document.querySelector('.health-deep-toggle input')?.checked,
                corruptBadges,
            };
            document.querySelector('[aria-label="Close library health"]')?.click();
            await sleep(400);
            return JSON.stringify(result);
        })()`).then(JSON.parse);
        check('a health scan with the drive unplugged calls nothing corrupt', healthAway.direct?.corrupt === 0 && healthAway.corruptBadges === 0,
            JSON.stringify(healthAway));
        check('and says the library could not be reached, rather than calling it healthy',
            healthAway.direct?.incomplete === true && /could not be reached/i.test(healthAway.note ?? '') && healthAway.deepTicked
            && !/every photo was decoded/i.test(healthAway.notes ?? ''), JSON.stringify(healthAway));
        check('and remembers no failed decode for a photo it could not read',
            Object.values(await readVerified()).every(e => e.ok), JSON.stringify(Object.values(await readVerified()).filter(e => !e.ok).length));

        check('the drive is plugged back in', attachDrive());
        const back = await watchShow(9000);
        const resumedAt = back.findIndex(s => !s.waiting);
        const afterResume = back.slice(resumedAt === -1 ? back.length : resumedAt);
        check('the notice goes once the drive is back', holdFrom !== -1 && resumedAt !== -1,
            holdFrom === -1 ? 'there was never a notice' : resumedAt === -1 ? `still waiting after ${back.length / 10}s` : `gone ${resumedAt / 10}s after the drive came back`);
        check('and the show says so', back.some(s => /library is back/i.test(s.toast)), [...new Set(back.map(s => s.toast))].join(' | '));
        check('the slide on screen is shown again, not left broken', holdFrom !== -1 && afterResume.some(s => s.painted), `${afterResume.length} samples after the notice went`);
        check('the show carries on by itself', new Set(afterResume.map(s => s.counter)).size > 1, [...new Set(afterResume.map(s => s.counter))].join(' '));
        check('with every photo still in it', afterResume.every(s => totalOf(s) === String(dropCount)),
            [...new Set(back.map(totalOf))].join(', '));
        // The show has nothing left to prove, and it would reach the HEICs
        // during the scans below. Every HEIC is decoded one at a time, so a
        // slide's and the scan's queue behind each other: the last scan took
        // twice as long (81s against 36), and on GitHub's Macs up to the
        // step's whole two minutes.
        await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }))`);
        await sleep(300);
        const pausedAt = await cdp.evaluate(`document.querySelector('.file-info')?.textContent`);
        /*
         * And the drive going *during* a deep scan, the case that wrote a
         * failed decode into the cache. The scan runs in the page while the
         * drive is pulled from here once it is into the HEICs.
         */
        const startDeepScan = () => cdp.evaluate(`(() => {
            const scan = window.__deepScan = { done: 0, result: null, error: null };
            const stop = window.api.onHealthProgress(p => { scan.done = p.done; });
            window.api.scanLibraryHealth(${JSON.stringify([dropFixture])}, { deep: true }).then(r => {
                scan.result = { incomplete: r.incomplete, unreachable: r.unreachable, scanned: r.scannedFiles,
                    corrupt: r.issues.filter(i => i.category === 'corrupt').map(i => i.path.split('/').pop()) };
            }, e => { scan.error = String(e); }).finally(stop);
        })()`);
        // Hung means no photo finished for STEP_TIMEOUT_MS, not that the whole
        // scan took that long: the same scan has taken a hosted Mac 38 seconds
        // one day and over 120 the next.
        const deepScanResult = async () => {
            let last = -1, movedAt = Date.now();
            for (;;) {
                const scan = JSON.parse(await cdp.evaluate('JSON.stringify(window.__deepScan)'));
                if (scan.error) throw new Error(`the deep scan failed: ${scan.error}`);
                if (scan.result) return scan.result;
                if (scan.done !== last) { last = scan.done; movedAt = Date.now(); }
                if (Date.now() - movedAt > STEP_TIMEOUT_MS) throw new Error(`the deep scan stopped at ${last} of ${dropCount} photos`);
                await sleep(250);
            }
        };
        await startDeepScan();
        let doneAtUnplug = 0;
        for (const until = Date.now() + 60_000; Date.now() < until;) {
            doneAtUnplug = await cdp.evaluate('window.__deepScan.done');
            if (doneAtUnplug >= dropJpegs + 2) break;
            await sleep(25);
        }
        const unpluggedMidScan = await detachDrive();
        const mid = await deepScanResult();
        check('the drive is pulled in the middle of a deep scan', unpluggedMidScan && doneAtUnplug < dropCount,
            `${doneAtUnplug} of ${dropCount} inspected when it went`);
        check('and the scan calls none of the photos it could no longer read corrupt', mid.corrupt.length === 0 && mid.unreachable > 0 && mid.incomplete === true,
            JSON.stringify(mid));
        check('nor remembers a failed decode for any of them', Object.values(await readVerified()).every(e => e.ok),
            `${Object.values(await readVerified()).filter(e => !e.ok).length} failure(s) remembered`);
        attachDrive();
        for (let i = 0; i < 60 && await cdp.evaluate(`!!document.querySelector('.library-outage')`); i++) await sleep(250);

        const scanFrom = Date.now();
        await startDeepScan();
        const healthBack = await deepScanResult();
        const verifiedBack = Object.values(await readVerified());
        check('once the drive is back, a deep scan is complete and finds every photo healthy',
            healthBack.incomplete === false && healthBack.unreachable === 0 && healthBack.corrupt.length === 0 && healthBack.scanned === dropCount,
            `${JSON.stringify(healthBack)} in ${((Date.now() - scanFrom) / 1000).toFixed(0)}s`);
        const stillAt = await cdp.evaluate(`document.querySelector('.file-info')?.textContent`);
        check('with the show paused, out of the scan\'s way', pausedAt === stillAt, `${pausedAt} then ${stillAt}`);
        check('and the cache holds a good verdict for every one of them', verifiedBack.length === dropCount && verifiedBack.every(e => e.ok),
            `${verifiedBack.filter(e => e.ok).length} of ${verifiedBack.length} ok`);

        const dropLog = await fs.readFile(path.join(userData.dir, 'photo-slap.log'), 'utf8').catch(() => '');
        check('the log records the outage and its end', dropLog.includes('"library-unavailable"') && dropLog.includes('"library-available"'),
            dropLog.split('\n').filter(l => /library-/.test(l)).join(' / ') || 'no library events');
        check('without naming the photos or the folder', !/drop-\d|Photos|photo-slap-e2e-dropout/.test(dropLog.split('\n').filter(l => /library-/.test(l)).join('\n')));
    }

    /*
     * A photo frame started at login, before its drive. macOS starts a login
     * item with no arguments, so the folder comes from Reopen At Launch, and
     * an external drive mounts a few seconds after login items have started.
     * The old app sat on its start screen for good. This one has to say what
     * it is waiting for, call nothing deleted, start nothing, and then start
     * the show by itself once the drive mounts — at /Volumes, where a real
     * drive goes and the only place "not connected" can be told from
     * "deleted".
     */
    if (process.platform === 'darwin') {
        console.log('a photo frame launched before its drive');
        if (cdp) cdp.close();
        cdp = null;
        await shutdownApp(child);
        lateBase = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-e2e-late-'));
        const lateImage = path.join(lateBase, 'drive.sparseimage');
        const lateName = `photo-slap-e2e-late-${process.pid}`;
        lateVolume = `/Volumes/${lateName}`;
        const plugIn = () => spawnSync('hdiutil', ['attach', '-quiet', '-nobrowse', lateImage]).status === 0;
        const unplug = () => unplugVolume(lateVolume, path.join(lateVolume, 'Photos'));
        process.on('exit', () => { spawnSync('hdiutil', ['detach', '-quiet', '-force', lateVolume]); });
        const lateFixture = path.join(lateVolume, 'Photos');
        const lateCount = 6;
        let made = spawnSync('hdiutil', ['create', '-quiet', '-size', '32m', '-type', 'SPARSE', '-fs', 'APFS', '-volname', lateName, lateImage]).status === 0
            && plugIn();
        if (made) {
            await fs.mkdir(lateFixture);
            for (let i = 0; i < lateCount; i++) {
                await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 40 * i, g: 90, b: 220 - 30 * i } } })
                    .jpeg().toFile(path.join(lateFixture, `late-${i}.jpg`));
            }
            made = await unplug() && !(await fs.stat(lateVolume).then(() => true, () => false));
        }
        check('a drive for the frame, mounted where a real one goes and then not connected', made, lateVolume);
        await fs.writeFile(cfg, JSON.stringify({
            shortcutsHintSeen: true, // the first-run hint has its own check, in the last launch
            transitionStyle: 'fade', transitionSpeed: 'fast', isShuffle: true, mediaFilter: 'both', sortOrder: 'name',
            isKenBurns: false, isExifEnabled: false, isSmart: false, isAmbientColor: false, slideDuration: 1500,
            remoteEnabled: false, metadataStorage: 'memory', autoPlayOnOpen: true, frameMode: false, cullingMode: false,
            reopenOnLaunch: true, lastDirs: [lateFixture], resumeSearch: true,
        }));
        child = launchApp(null);
        cdp = await connect(await waitForPage());
        // The page may still be loading when the target first answers.
        for (let i = 0; i < 80 && !(await cdp.evaluate(`!!document.querySelector('.intro-action-button')`).catch(() => false)); i++) await sleep(250);
        const watchStart = ms => cdp.evaluate(`(async () => {
            const sleep = ms => new Promise(r => setTimeout(r, ms));
            const seen = { notice: [], toasts: new Set(), counters: [] };
            for (let t = 0; t < ${ms}; t += 250) {
                seen.notice.push(document.querySelector('.folder-wait')?.textContent ?? null);
                const toast = document.querySelector('.toast')?.textContent;
                if (toast) seen.toasts.add(toast);
                const counter = document.querySelector('.file-info')?.textContent;
                if (counter) seen.counters.push(counter);
                await sleep(250);
            }
            return JSON.stringify({ notice: seen.notice, toasts: [...seen.toasts], counters: seen.counters });
        })()`).then(JSON.parse);
        const away = await watchStart(6000);
        const shownAt = away.notice.findIndex(n => n !== null);
        check('with its drive not connected, the frame says it is waiting for it, and names it',
            shownAt >= 0 && away.notice.slice(shownAt).every(n => n?.includes(lateName)),
            shownAt >= 0 ? `shown ${(shownAt * 0.25).toFixed(2)}s in: ${away.notice[shownAt]}` : 'no notice in 6s');
        check('and does not call the folder deleted', !away.toasts.some(t => /exist|no media/i.test(t)), JSON.stringify(away.toasts));
        check('nor starts a show without it', away.counters.length === 0, JSON.stringify(away.counters.slice(0, 3)));

        // Cancel gives the start screen back; Resume, with the drive still
        // away, waits again rather than calling the folder deleted.
        const cancelled = await cdp.evaluate(`(async () => {
            const sleep = ms => new Promise(r => setTimeout(r, ms));
            const buttons = () => [...document.querySelectorAll('.intro-action-button')].map(b => b.textContent.trim());
            document.querySelector('.folder-wait-cancel')?.click();
            await sleep(400);
            const afterCancel = { notice: !!document.querySelector('.folder-wait'), buttons: buttons() };
            [...document.querySelectorAll('.intro-action-button')].find(b => /RESUME/.test(b.textContent))?.click();
            await sleep(800);
            return JSON.stringify({ afterCancel, afterResume: document.querySelector('.folder-wait')?.textContent ?? null,
                toast: document.querySelector('.toast')?.textContent ?? null });
        })()`).then(JSON.parse);
        check('Cancel stops waiting and gives the start screen back',
            !cancelled.afterCancel.notice && cancelled.afterCancel.buttons.some(b => /OPEN FOLDER/.test(b)) && cancelled.afterCancel.buttons.some(b => /RESUME/.test(b)),
            JSON.stringify(cancelled.afterCancel));
        check('and Resume, with the drive still away, waits for it again', !!cancelled.afterResume?.includes(lateName) && !/exist/i.test(cancelled.toast ?? ''),
            JSON.stringify(cancelled));

        const pluggedIn = plugIn();
        const back = await watchStart(8000);
        const goneAt = back.notice.findIndex(n => n === null);
        check('the drive is plugged in', pluggedIn);
        check('the notice goes once the drive mounts', shownAt >= 0 && goneAt >= 0 && back.notice.slice(goneAt).every(n => n === null),
            goneAt >= 0 ? `gone ${(goneAt * 0.25).toFixed(2)}s after` : 'still showing 8s after');
        const distinct = [...new Set(back.counters)];
        check('and the show starts by itself, with every photo in it',
            distinct.length >= 2 && distinct.every(c => new RegExp(`^\\d+ / ${lateCount}\\b`).test(c)),
            distinct.join(' ') || `no show; toasts: ${JSON.stringify(back.toasts)}`);

        // A search that is playing comes back with the next launch, and under
        // shuffle carries on with what it has not shown.
        const names = (count, isSearch) => cdp.evaluate(`(async () => {
            const seen = [];
            for (let i = 0; i < 300 && seen.length < ${count}; i++) {
                const name = document.querySelector('.title-bar')?.textContent;
                if (/^late-/.test(name) && !!document.querySelector('.playing-search') === ${isSearch} && !seen.includes(name)) seen.push(name);
                await new Promise(r => setTimeout(r, 50));
            }
            return JSON.stringify({ seen, label: document.querySelector('.playing-search')?.textContent.trim() ?? null });
        })()`).then(JSON.parse);
        await cdp.evaluate(`(async () => {
            const until = async is => { for (let i = 0; i < 50 && !is(); i++) await new Promise(r => setTimeout(r, 100)); };
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
            await until(() => document.querySelector('.grid-filter'));
            const input = document.querySelector('.grid-filter');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'late-');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            await until(() => document.querySelector('.grid-play'));
            document.querySelector('.grid-play')?.click();
            // The slide from before is still up until the list has been made.
            await new Promise(r => setTimeout(r, 500));
        })()`);
        const played = await names(3, true);
        cdp.close();
        await shutdownApp(child);
        child = launchApp(null);
        cdp = await connect(await waitForPage());
        // As above: what is asked of a page still loading is lost.
        for (let i = 0; i < 80 && !(await cdp.evaluate(`!!document.querySelector('.playing-search')`).catch(() => false)); i++) await sleep(250);
        const again = await names(2, true);
        check('a search being played comes back with the next launch', played.label === 'late-' && again.label === 'late-' && again.seen.length === 2,
            JSON.stringify({ played, again }));
        check('and goes on with photos it had not shown', again.seen.length === 2 && !again.seen.some(n => played.seen.includes(n)),
            JSON.stringify({ played: played.seen, again: again.seen }));
    }

    console.log('jumping through the grid by month');
    if (cdp) cdp.close();
    cdp = null;
    await shutdownApp(child);
    /*
     * 600 photos, 25 to a month over two years, named in date order. Enough
     * that a month is screens away, so a jump that does not scroll cannot
     * pass by landing on something already in view.
     */
    jumpFixture = await fs.mkdtemp(path.join(FIXTURE_ROOT, 'photo-slap-e2e-jump-'));
    const tiny = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#3060a0' } }).jpeg().toBuffer();
    for (let i = 0; i < 600; i++) {
        const p = path.join(jumpFixture, `f${String(i).padStart(4, '0')}.jpg`);
        await fs.writeFile(p, tiny);
        const when = new Date(2023, Math.floor(i / 25), 10, 12);
        await fs.utimes(p, when, when);
    }
    await fs.writeFile(cfg, JSON.stringify({
        transitionStyle: 'fade', transitionSpeed: 'fast', isShuffle: false, mediaFilter: 'both', sortOrder: 'name',
        isKenBurns: false, isExifEnabled: false, isSmart: false, isAmbientColor: false, slideDuration: 600000,
        remoteEnabled: false, metadataStorage: 'memory', autoPlayOnOpen: false, gridSize: 'medium',
    }));
    child = launchApp(jumpFixture);
    cdp = await attach();

    /*
     * The first-run hint. This seed is the one that does not say it was
     * already shown, as a first launch would not. It has to appear by itself,
     * open the list from its button, and be remembered on disk so it never
     * appears again.
     */
    const hint = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const t0 = performance.now();
        let text = '';
        for (let i = 0; i < 100 && !/press \\?/.test(text); i++) { await sleep(100); text = document.querySelector('.toast')?.textContent ?? ''; }
        const after = Math.round(performance.now() - t0);
        const button = document.querySelector('.toast-action');
        const label = button?.textContent ?? '';
        button?.click();
        await sleep(300);
        const opened = !!document.querySelector('.shortcuts-panel');
        const tipGone = !(document.querySelector('.toast')?.textContent ?? '').includes('press');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await sleep(300);
        return JSON.stringify({ text, after, label, opened, tipGone, closed: !document.querySelector('.shortcuts-panel') });
    })()`).then(JSON.parse);
    check('a first launch points at the shortcut list, by itself', /press \?/.test(hint.text), JSON.stringify(hint));
    check('and its button opens the list, closing the tip', hint.label === 'Show shortcuts' && hint.opened && hint.tipGone && hint.closed, JSON.stringify(hint));
    const hintStored = JSON.parse(await fs.readFile(cfg, 'utf8')).shortcutsHintSeen;
    check('and it is remembered, so it is shown once', hintStored === true, String(hintStored));
    const jumped = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
        let select = null;
        for (let i = 0; i < 80; i++) {
            select = document.querySelector('.grid-jump');
            if (select && !select.disabled) break;
            await sleep(100);
        }
        const options = [...(select?.querySelectorAll('option') ?? [])].map(o => o.textContent);
        const groups = [...(select?.querySelectorAll('optgroup') ?? [])].map(g => g.label);
        const overlay = document.querySelector('.grid-overlay');
        const startTop = overlay.scrollTop;
        Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set.call(select, '2023-12');
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(600);
        const cursor = document.querySelector('.grid-cell.cursor');
        const box = cursor?.getBoundingClientRect();
        return JSON.stringify({
            options: options.length, first: options[1], groups, startTop, top: overlay.scrollTop,
            cursor: cursor?.getAttribute('title') ?? null,
            onScreen: !!box && box.top >= 0 && box.bottom <= innerHeight,
            label: document.querySelector('.grid-month-now')?.textContent ?? '',
        });
    })()`).then(JSON.parse);
    check('the grid lists every month, by year, with a count', jumped.options === 25 && jumped.groups.join() === '2024,2023'
        && /^December 2024 \(25\)$/.test(jumped.first), JSON.stringify(jumped));
    check('choosing a month lands on its first photo, scrolled into view',
        jumped.cursor === 'f0275.jpg' && jumped.onScreen && jumped.top > jumped.startTop, JSON.stringify(jumped));
    check('and the grid says which month it is showing', jumped.label === 'December 2023', jumped.label);

    // --- newer features ---
    console.log('more formats, On This Day, and the bad shots');
    cdp.close();
    cdp = null;
    await shutdownApp(child);
    shotsFixture = await fs.mkdtemp(path.join(FIXTURE_ROOT, 'photo-slap-e2e-shots-'));
    const shotPath = name => path.join(shotsFixture, name);
    const isOnDisk = name => fs.access(shotPath(name)).then(() => true, () => false);
    // Hard edges all over, so that blurred and not blurred are far apart.
    const busy = () => sharp(Buffer.from(`<svg width="800" height="600" xmlns="http://www.w3.org/2000/svg"><rect width="800" height="600" fill="#ccc"/>${
        Array.from({ length: 240 }, (_, i) => `<rect x="${(i * 137) % 780}" y="${(i * 211) % 580}" width="${8 + (i * 7) % 60}" height="${8 + (i * 11) % 50}" fill="hsl(${(i * 47) % 360} 60% ${10 + (i * 13) % 80}%)"/>`).join('')}</svg>`));
    await busy().jpeg({ quality: 95 }).toFile(shotPath('anniversary.jpg'));
    await busy().linear(0.02, 0).jpeg().toFile(shotPath('black.jpg'));
    await busy().blur(5).jpeg({ quality: 95 }).toFile(shotPath('blurred.jpg'));
    await busy().avif().toFile(shotPath('clear.avif'));
    await busy().tiff().toFile(shotPath('clear.tiff'));
    await busy().png().toFile(shotPath('Screenshot 1.png'));
    const [twoYearsAgo, otherDay] = [new Date(), new Date(Date.now() - 200 * 86_400_000)];
    twoYearsAgo.setFullYear(twoYearsAgo.getFullYear() - 2);
    for (const name of await fs.readdir(shotsFixture)) {
        const when = name === 'anniversary.jpg' ? twoYearsAgo : otherDay;
        await fs.utimes(shotPath(name), when, when);
    }
    await fs.writeFile(cfg, JSON.stringify({
        shortcutsHintSeen: true, transitionStyle: 'fade', transitionSpeed: 'fastest', isShuffle: false, mediaFilter: 'both', sortOrder: 'name',
        isKenBurns: false, isExifEnabled: false, isSmart: false, isAmbientColor: false, slideDuration: 600000,
        remoteEnabled: false, metadataStorage: 'memory', autoPlayOnOpen: false, onThisDay: false, isThingSearch: false, isPeopleSearch: false, isPlaceSearch: false, isVideoSearch: false,
    }));
    child = launchApp(shotsFixture);
    cdp = await attach();
    check('every format is in the show', /\/ 6$/.test(await waitForShow(cdp, '/ 6')), await waitForShow(cdp));

    const showing = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const sizes = {};
        for (let i = 0; i < 6; i++) {
            let img = null;
            for (let n = 0; n < 50 && !(img?.complete && img.naturalWidth); n++) {
                await sleep(100);
                const all = document.querySelectorAll('img.media-element');
                img = all.length === 1 ? all[0] : null;
            }
            if (img) sizes[decodeURIComponent(img.src.split('?')[0].split('/').pop())] = img.naturalWidth;
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true }));
            await sleep(500);
        }
        return JSON.stringify(sizes);
    })()`).then(JSON.parse);
    check('an AVIF and a TIFF are painted', showing['clear.avif'] === 800 && showing['clear.tiff'] === 800, JSON.stringify(showing));

    const onThisDay = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const counter = () => document.querySelector('.file-info')?.textContent.trim() ?? '';
        const flip = async wanted => {
            document.querySelector('button[title="Settings"]')?.click();
            await sleep(600);
            [...document.querySelectorAll('.settings-menu label')].find(l => /^On this day/i.test(l.textContent.trim()))?.querySelector('input')?.click();
            document.querySelector('button[title="Settings"]')?.click();
            for (let i = 0; i < 60 && !counter().endsWith(wanted); i++) await sleep(100);
            await sleep(300);
            return { counter: counter(), caption: document.querySelector('.frame-date')?.textContent ?? '', src: document.querySelector('img.media-element')?.src ?? '' };
        };
        return JSON.stringify({ on: await flip('/ 1'), off: await flip('/ 6') });
    })()`).then(JSON.parse);
    check('On This Day plays only what was taken around today, and says when',
        onThisDay.on.counter === '1 / 1' && onThisDay.on.src.includes('anniversary.jpg') && /2 years ago today/i.test(onThisDay.on.caption), JSON.stringify(onThisDay.on));
    check('and switched off, everything is back', onThisDay.off.counter.endsWith('/ 6') && onThisDay.off.caption === '', JSON.stringify(onThisDay.off));

    const openShots = () => cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        document.querySelector('button[title="Settings"]')?.click();
        await sleep(600);
        [...document.querySelectorAll('.settings-menu button')].find(b => /Find Bad Shots/.test(b.textContent))?.click();
        for (let i = 0; i < 300 && !document.querySelector('.shot-kinds, .step-done'); i++) await sleep(100);
        return JSON.stringify({
            kinds: [...document.querySelectorAll('.shot-kinds button')].map(b => b.textContent),
            tiles: [...document.querySelectorAll('.shot-tile')].map(t => t.title.split('/').pop()),
            marked: document.querySelectorAll('.shot-tile.marked').length,
        });
    })()`).then(JSON.parse);
    const pressKey = key => cdp.evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true }))`);
    const shots = await openShots();
    check('the bad shots are found, one of each', JSON.stringify(shots.kinds) === '["Blurry (1)","Too dark (1)","Nothing in it (0)","Screenshots (1)"]'
        && shots.tiles.join() === 'blurred.jpg', JSON.stringify(shots));
    check('and nothing is marked', shots.marked === 0, String(shots.marked));
    await cdp.evaluate(`document.querySelector('.shot-tile')?.click()`);
    await pressKey('Enter');
    await sleep(1500);
    const heldBack = await isOnDisk('blurred.jpg');
    for (let i = 0; i < 60 && await isOnDisk('blurred.jpg'); i++) await sleep(250);
    check('the one marked goes to the Trash, after its undo window', heldBack && !await isOnDisk('blurred.jpg'), `there during the window: ${heldBack}`);
    await pressKey('Enter'); // the dark one, unmarked: kept
    await sleep(800);
    await pressKey('Escape');
    check('the show has lost only that one', (await waitForShow(cdp, '/ 5')).endsWith('/ 5') && (await fs.readdir(shotsFixture)).filter(n => !n.startsWith('.')).length === 5,
        await waitForShow(cdp));
    const shotsAgain = await openShots();
    check('and one that was kept is not suggested again', shotsAgain.kinds[1] === 'Too dark (0)' && shotsAgain.tiles.join() === 'Screenshot 1.png', JSON.stringify(shotsAgain));
    /*
     * Reading frames out of videos, as the searches and the duplicate finder
     * do. Where Chromium has no GPU, every frame it converts stays in memory
     * for good: 90 of these would be 700MB. Hidden, so that it does not join
     * the show.
     */
    const frames = shotPath('.frames.mp4');
    if (process.platform === 'darwin' && spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=1920x1080:rate=10', '-pix_fmt', 'yuv420p', frames]).status === 0) {
        const memory = () => {
            const pids = spawnSync('pgrep', ['-g', String(child.pid), '-f', 'Electron'], { encoding: 'utf8' }).stdout.trim().split('\n');
            const footprints = spawnSync('footprint', pids, { encoding: 'utf8' }).stdout ?? '';
            const sizes = [...footprints.matchAll(/phys_footprint: ([\d.]+) ([KMG])B/g)].map(m => m[1] * { K: 1 / 1024, M: 1, G: 1024 }[m[2]]);
            const resident = spawnSync('ps', ['-o', 'rss=', '-p', pids.join()], { encoding: 'utf8' }).stdout.trim().split('\n').map(Number);
            const sum = list => Math.round(list.reduce((a, b) => a + b, 0));
            return { footprint: sum(sizes), resident: sum(resident) >> 10 };
        };
        const readFrames = times => cdp.evaluate(`(async () => {
            let read = 0;
            for (let i = 0; i < ${times}; i++) {
                const video = document.createElement('video');
                video.muted = true;
                video.crossOrigin = 'anonymous';
                const step = (done, start) => new Promise((resolve, reject) => {
                    video.addEventListener(done, resolve, { once: true });
                    setTimeout(() => reject(new Error(done + ' never came')), 15000);
                    start();
                });
                await step('loadeddata', () => { video.src = 'media://local${encodeURI(frames)}'; });
                for (const at of [0.5, 1.5, 2.5]) {
                    await step('seeked', () => { video.currentTime = at; });
                    const frame = await createImageBitmap(video, { resizeWidth: 416, resizeHeight: 234, resizeQuality: 'medium' });
                    if (frame.width === 416) read++;
                    frame.close();
                }
                video.removeAttribute('src');
                video.load();
            }
            return read;
        })()`);
        await readFrames(5);
        await sleep(2000);
        const before = memory();
        const read = await readFrames(30);
        await sleep(3000);
        const after = memory();
        check('frames read out of videos do not stay in memory', read === 90 && after.resident > 0
            && after.resident - before.resident < 250 && after.footprint - before.footprint < 250, JSON.stringify({ read, before, after }));
    }
    // --- end of newer features ---

    if (process.platform === 'darwin') {
        console.log('clean up with mediate');
        /*
         * The whole handoff, with a stand-in for mediate: a heart pressed
         * inside the save's debounce, the real window, Terminal, and the app
         * gone with that heart on disk before mediate is started. Terminal
         * comes up in front of whoever is at the machine, so away from CI
         * this stops at the window.
         */
        cdp.close();
        await shutdownApp(child);
        mediateFixture = await fs.mkdtemp(path.join(FIXTURE_ROOT, "photo-slap-e2e-it's mediate-"));
        const library = path.join(mediateFixture, 'library');
        const bin = path.join(mediateFixture, 'bin');
        await fs.mkdir(library);
        await fs.mkdir(bin);
        for (const name of ['one.jpg', 'two.jpg']) {
            await sharp({ create: { width: 64, height: 48, channels: 3, background: '#335577' } }).jpeg().toFile(path.join(library, name));
        }
        await fs.writeFile(path.join(bin, 'mediate'), `#!/bin/bash
case "$*" in *--version*) echo 'mediate 99.0.0'; exit ;; esac
here="$(dirname "$0")/.."
{
    printf '%s|' "$@"; echo
    if kill -0 "$(cat "$here/pid")" 2>/dev/null; then echo running; else echo gone; fi
    cat "$1/.photo-slap.json"
} > "$here/part" 2>&1
mv "$here/part" "$here/seen"
`, { mode: 0o755 });
        await fs.writeFile(cfg, JSON.stringify({
            shortcutsHintSeen: true, transitionStyle: 'fade', isShuffle: false, mediaFilter: 'both', sortOrder: 'name',
            slideDuration: 600000, remoteEnabled: false, metadataStorage: 'sidecar', autoPlayOnOpen: false,
        }));
        child = launchApp(library, { PATH: `${bin}:${process.env.PATH}` });
        cdp = await attach();
        await fs.writeFile(path.join(mediateFixture, 'pid'), String(mainPidOf(child)));
        const terminalPid = () => spawnSync('pgrep', ['-x', 'Terminal'], { encoding: 'utf8' }).stdout.trim();
        const terminalBefore = terminalPid();
        const handoff = await cdp.evaluate(`(async () => {
            const sleep = ms => new Promise(r => setTimeout(r, ms));
            const button = async (text) => {
                for (let i = 0; i < 200; i++) {
                    const found = [...document.querySelectorAll('button')].find(b => b.textContent.includes(text));
                    if (found) return found;
                    await sleep(50);
                }
                throw new Error('no button: ' + text);
            };
            await sleep(1000); // the marks have loaded
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }));
            document.querySelector('button[title="Settings"]').click();
            (await button('Clean Up with mediate')).click();
            const go = await button('Open Terminal');
            if (${Boolean(process.env.CI)}) go.click();
            return JSON.stringify({ text: document.querySelector('.cleanup-modal').textContent });
        })()`).then(JSON.parse);
        check('the options panel hands the open folder to mediate', /library.*Convert.*Tidy/.test(handoff.text), handoff.text);
        if (process.env.CI) {
            const script = path.join(userData.dir, 'clean-up-with-mediate.command');
            const started = async (seconds) => {
                for (let i = 0; i < seconds * 2; i++) {
                    const seen = await fs.readFile(path.join(mediateFixture, 'seen'), 'utf8').catch(() => '');
                    if (seen) return seen;
                    await sleep(500);
                }
                return '';
            };
            let seen = await started(90);
            /*
             * Terminal hangs on GitHub's Intel Macs, which have no GPU: it is
             * opened with the script and then sits drawing icons, before or
             * after its window appears, without getting as far as running
             * anything (stack samples, for five minutes). The app's part is
             * done once Terminal has been opened, so there the script is run
             * here instead, the way Terminal would have.
             */
            const terminal = terminalPid();
            check('Terminal was opened with the script', seen !== '' || (!terminalBefore && terminal !== ''),
                `before: ${terminalBefore || 'not running'}, after: ${terminal || 'not running'}`);
            if (!seen && terminal) {
                const stack = spawnSync('sample', [terminal, '1'], { encoding: 'utf8' }).stdout ?? '';
                const stuckIn = [...new Set(stack.match(/[-+]\[NS\w*(?:Image|Icon|Nib)\w*[^\]]*\]/g) ?? [])].slice(0, 4).join(' ');
                console.log(`  -- Terminal has hung on this machine, so the script is run without it. It is in: ${stuckIn || 'nothing recognised'}`);
                spawn(script, { stdio: ['pipe', 'ignore', 'ignore'] }).stdin.end('n\n');
                seen = await started(30);
            }
            const [args = '', app = '', ...sidecar] = seen.split('\n');
            check('the script starts mediate on it, asking only to look', args === `${library}|--rename|--skip-rejected|--dry-run|`, seen || 'mediate never ran');
            check('once photo-slap has gone', app === 'gone', app);
            check('and a heart pressed just before is on disk', sidecar.join('\n').includes('one.jpg'), sidecar.join(' '));
            const left = await fs.readdir(userData.dir);
            check('and the script it was handed is gone', !left.some(name => name.endsWith('.command')), left.join());
        }
    }

    if (process.env.CI && process.env.PHOTO_SLAP_REAL_MEDIATE) {
        console.log('and with the real mediate');
        /*
         * No stand-in: the released mediate converts and renames a library
         * marked in this app, and this app opens the result. Each file is one
         * colour, which no conversion or rename changes, so the marks can be
         * read off the screen before and after and compared by it. The Trip
         * photos close a gap: the second takes the name the first one had, and
         * must not take its heart as well.
         *
         * PHOTO_SLAP_REAL_MEDIATE is the mediate to run. It changes files, so
         * it is only ever given the library made here. Only in CI, because it
         * closes Terminal.
         */
        cdp.close();
        await shutdownApp(child);
        realFixture = await fs.mkdtemp(path.join(FIXTURE_ROOT, 'photo-slap-e2e-real-'));
        const album = path.join(realFixture, 'library');
        await fs.mkdir(album);
        const swatches = {
            'holiday (1).png': '#ff0000', 'holiday (3).png': '#00c000', 'holiday (4).png': '#0000ff',
            'Trip [2].webp': '#ffff00', 'Trip [3].webp': '#a000a0', 'no_thanks.png': '#ff8000',
        };
        for (const [name, background] of Object.entries(swatches)) {
            const picture = sharp({ create: { width: 640, height: 480, channels: 3, background } });
            await (name.endsWith('.webp') ? picture.webp({ lossless: true }) : picture.png()).toFile(path.join(album, name));
        }
        const film = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x00ffff:size=640x480:rate=10:duration=2',
            '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(album, 'lovely_night.mkv')], { encoding: 'utf8' });
        if (film.status !== 0) throw new Error(`no test video: ${film.stderr}`);
        await fs.writeFile(cfg, JSON.stringify({
            shortcutsHintSeen: true, transitionStyle: 'fade', transitionSpeed: 'instant', isShuffle: false, mediaFilter: 'both', sortOrder: 'name',
            isKenBurns: false, isExifEnabled: false, isSmart: false, isAmbientColor: false, slideDuration: 600000, isStretch: true,
            remoteEnabled: false, metadataStorage: 'sidecar', autoPlayOnOpen: false, cullingMode: true, onThisDay: false, isThingSearch: false,
        }));
        const key = k => cdp.evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true }))`);
        const named = { red: [255, 0, 0], green: [0, 192, 0], blue: [0, 0, 255], yellow: [255, 255, 0], purple: [160, 0, 160], orange: [255, 128, 0], cyan: [0, 255, 255] };
        /** What is on screen: its colour, its name, and every mark the app shows on it. */
        const readSlide = async () => {
            await key('t');
            await sleep(250);
            const slide = await cdp.evaluate(`JSON.stringify({
                name: document.title,
                heart: [...document.querySelectorAll('.culling-action')].find(b => b.textContent.includes('Favorite')).classList.contains('active'),
                stars: [...document.querySelectorAll('.culling-rating button')].findIndex(b => b.classList.contains('active')) + 1,
                reject: !!document.querySelector('.culling-action.reject.active'),
                tags: [...document.querySelectorAll('.tag-chip.on')].map(c => c.textContent).sort(),
                w: innerWidth, h: innerHeight, dpr: devicePixelRatio,
            })`).then(JSON.parse);
            await key('t');
            await sleep(150);
            const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
            const { data, info } = await sharp(Buffer.from(shot.data, 'base64')).raw().toBuffer({ resolveWithObject: true });
            const px = (Math.round(slide.h * 0.6 * slide.dpr) * info.width + Math.round(slide.w / 2 * slide.dpr)) * info.channels;
            const far = c => Math.hypot(...c.map((v, i) => v - data[px + i]));
            const [colour] = Object.keys(named).sort((x, y) => far(named[x]) - far(named[y]));
            const { name, heart, stars, reject, tags } = slide;
            return { colour, name, marks: JSON.stringify({ heart, stars, reject, tags }) };
        };
        const openAlbum = async () => {
            child = launchApp(album, { PATH: `${path.dirname(process.env.PHOTO_SLAP_REAL_MEDIATE)}:${process.env.PATH}` });
            cdp = await attach();
            const shown = await waitForShow(cdp, '/ 7');
            await sleep(1500);
            return shown;
        };
        const readAll = async () => {
            const slides = {};
            for (let i = 0; i < 7; i++) {
                const { colour, name, marks } = await readSlide();
                slides[colour] = { name, marks };
                await key('ArrowRight');
                await sleep(1000);
            }
            return slides;
        };
        const tag = async word => {
            await key('t');
            await sleep(250);
            await cdp.evaluate(`(() => {
                const input = document.querySelector('.tag-add-form input');
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${word}');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            })()`);
            await sleep(100);
            await cdp.evaluate(`document.querySelector('.tag-add-form button').click()`);
            await sleep(100);
            await key('t');
            await sleep(150);
        };
        const wanted = {
            red: () => cdp.evaluate(`document.querySelector('[aria-label="5 star rating"]').click()`),
            green: () => key('h'),
            blue: () => tag('beach'),
            yellow: () => key('h'),
            orange: () => key('x'),
            cyan: async () => { await key('h'); await tag('dance'); },
        };
        /** What the duplicate finder would have found out about each file, made up: one letter over and over. */
        const print = letter => `133:${letter.repeat(512)}`;
        const printed = async () => {
            const paths = (await fs.readdir(album)).filter(n => /\.(png|webp|mp4|mkv)$/.test(n)).map(n => path.join(album, n));
            return cdp.evaluate(`window.api.getCachedHashes(${JSON.stringify(paths)}).then(JSON.stringify)`).then(JSON.parse);
        };
        const albumBefore = await openAlbum();
        check('the library to clean up is open', albumBefore.endsWith('/ 7'), albumBefore);
        for (let i = 0; i < 7; i++) {
            const { colour } = await readSlide();
            await wanted[colour]?.();
            if (colour !== 'orange') await key('ArrowRight'); // a reject moves on by itself
            await sleep(1000);
        }
        const before = await readAll();
        const marked = Object.values(before).filter(s => /true|[1-5],|"\w+"\]/.test(s.marks)).length;
        check('six of its seven files are marked', Object.keys(before).length === 7 && marked === 6, JSON.stringify(before));
        const letters = { 'Trip [2].webp': 'a', 'Trip [3].webp': 'b', 'no_thanks.png': 'c' };
        const { stamps } = await printed();
        await cdp.evaluate(`window.api.putCachedHashes(${JSON.stringify(Object.entries(letters).map(([name, letter]) => ({
            path: path.join(album, name), stamp: stamps[path.join(album, name)], hash: print(letter),
        })))})`);

        await cdp.evaluate(`(async () => {
            const sleep = ms => new Promise(r => setTimeout(r, ms));
            const button = async text => {
                for (let i = 0; i < 200; i++) {
                    const found = [...document.querySelectorAll('button')].find(b => b.textContent.includes(text));
                    if (found) return found;
                    await sleep(50);
                }
                throw new Error('no button: ' + text);
            };
            document.querySelector('button[title="Settings"]').click();
            (await button('Clean Up with mediate')).click();
            (await button('Open Terminal')).click();
        })()`);
        // Run here rather than answered in Terminal, which nothing can type
        // into without being allowed to on every Mac it runs on. Taken before
        // Terminal is up, because the script deletes itself first.
        const handed = path.join(userData.dir, 'clean-up-with-mediate.command');
        const kept = path.join(realFixture, 'clean-up.command');
        let script = '';
        for (let i = 0; i < 3000 && !script.endsWith('main; exit\n'); i++) {
            script = await fs.readFile(handed, 'utf8').catch(() => '');
            await sleep(10);
        }
        await fs.writeFile(kept, script);
        spawnSync('pkill', ['-x', 'Terminal']);
        const cleaned = spawnSync('bash', [kept], {
            input: 'y\n', encoding: 'utf8', timeout: 240_000, env: { ...process.env, MEDIATE_CONFIG: '/nonexistent' },
        });
        const said = `${cleaned.stdout}${cleaned.stderr}`;
        check('the real mediate ran to the end', cleaned.status === 0 && said.includes('Finished.'), said.slice(-1500));
        cdp.close();
        await shutdownApp(child);

        const albumAfter = await openAlbum();
        check('photo-slap opens what mediate left, all of it', albumAfter.endsWith('/ 7'), `${albumAfter}: ${(await fs.readdir(album)).join(', ')}`);
        const { known } = await printed();
        const letterOf = Object.fromEntries(Object.entries(known).map(([p, hash]) => [path.basename(p), hash.at(-1)]));
        check('and still knows each photo that was only renamed', JSON.stringify(Object.entries(letterOf).sort())
            === JSON.stringify([['No Thanks.png', 'c'], ['Trip [1].webp', 'a'], ['Trip [2].webp', 'b']]), JSON.stringify(letterOf));
        const after = await readAll();
        for (const [colour, was] of Object.entries(before)) {
            check(`${was.name} is ${after[colour]?.name}, with its own marks`, after[colour]?.marks === was.marks, `${was.marks} -> ${after[colour]?.marks}`);
        }
        const names = Object.fromEntries(Object.entries(after).map(([colour, s]) => [colour, s.name]));
        check('photos became WebP and the video MP4', ['red', 'green', 'blue'].every(c => names[c]?.endsWith('.webp')) && names.cyan?.endsWith('.mp4'), JSON.stringify(names));
        check('the reject was not converted', names.orange?.endsWith('.png'), names.orange);
        check('and a photo took the name another one had', names.purple === before.yellow?.name, `${before.yellow?.name}, now ${names.purple}`);
    }

    if (fixtureVolume) {
        console.log('what the run deleted');
        const inTrash = await countTrash(path.join(fixtureVolume.mount, '.Trashes', String(process.getuid())));
        check("everything the run deleted went to the fixture drive's Trash, not yours", inTrash > 0,
            `${inTrash} file(s) in the image's Trash`);
    }

} catch (e) {
    failures++;
    console.error('✗ E2E aborted:', e.message);
    console.error(appLog.split('\n').slice(-15).join('\n'));
} finally {
    cdp?.close();
    try { await shutdownApp(child); } catch (e) { failures++; console.error('✗', e.message); }
    // After the app has gone: the caches flush on a debounce and again on
    // quit, and a restore that lands first is undone by the flush.
    userData.restore();
    await fs.rm(fixture, { recursive: true, force: true });
    if (brokenFixture) await fs.rm(brokenFixture, { recursive: true, force: true });
    if (shuffleFixture) await fs.rm(shuffleFixture, { recursive: true, force: true });
    if (sidecarFixture) await fs.rm(sidecarFixture, { recursive: true, force: true });
    if (deepFixture) await fs.rm(deepFixture, { recursive: true, force: true });
    if (exactFixture) await fs.rm(exactFixture, { recursive: true, force: true });
    if (placeFixture) await fs.rm(placeFixture, { recursive: true, force: true });
    if (bulkFixture) await fs.rm(bulkFixture, { recursive: true, force: true });
    if (wipeFixture) await fs.rm(wipeFixture, { recursive: true, force: true });
    if (autoplayFixture) await fs.rm(autoplayFixture, { recursive: true, force: true });
    if (jumpFixture) await fs.rm(jumpFixture, { recursive: true, force: true });
    if (shotsFixture) await fs.rm(shotsFixture, { recursive: true, force: true });
    if (realFixture) await fs.rm(realFixture, { recursive: true, force: true });
    if (mediateFixture) await fs.rm(mediateFixture, { recursive: true, force: true });
    if (blankVideoFixture) await fs.rm(blankVideoFixture, { recursive: true, force: true });
    if (lateBase) {
        spawnSync('hdiutil', ['detach', '-quiet', '-force', lateVolume]);
        await fs.rm(lateBase, { recursive: true, force: true });
    }
    if (dropoutBase) {
        spawnSync('hdiutil', ['detach', '-quiet', '-force', path.join(dropoutBase, 'mnt')]);
        await fs.rm(dropoutBase, { recursive: true, force: true });
    }
    if (fixtureVolume) {
        spawnSync('hdiutil', ['detach', '-quiet', '-force', fixtureVolume.mount]);
        await fs.rm(fixtureVolume.base, { recursive: true, force: true });
    }
    if (trashFailFixture) {
        // Put the permissions back or the cleanup cannot remove it either.
        await fs.chmod(trashFailFixture, 0o700).catch(() => {});
        spawnSync('chflags', ['-R', 'nouchg', trashFailFixture]);
        await fs.rm(trashFailFixture, { recursive: true, force: true });
    }
}

console.log(failures === 0 ? '\nE2E: all checks passed' : `\nE2E: ${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
