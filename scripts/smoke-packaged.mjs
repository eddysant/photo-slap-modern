#!/usr/bin/env node
/**
 * Smoke test for the SHIPPED configuration.
 *
 *   npm run test:smoke                 # built renderer over file:// + strict CSP
 *   npm run test:smoke -- --app <path> # a real .app bundle (asar included)
 *
 * `npm run test:e2e` only ever drives `npm run dev`: the Vite dev server over
 * http://localhost with a relaxed CSP. The shipped app is different in ways
 * that have bitten before — assets resolve relative to a file:// document,
 * `'self'` in the CSP means something else, and anything missing from the
 * electron-builder `files` globs simply is not there. Nothing caught that
 * class of bug automatically; this does.
 *
 * Pass --app to test a real bundle, which additionally covers asar packaging.
 * Without it the test runs dist-electron/main.js directly, which reproduces
 * the production renderer configuration but not the packaging layer.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { isolatedUserData } from './testUserData.mjs';
import sharp from 'sharp';

const PORT = 9346;
const PROJECT_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
const check = (name, cond, detail = '') => {
    console.log(`  ${cond ? '✓' : '✗ FAIL:'} ${name}${detail ? ` — ${detail}` : ''}`);
    if (!cond) failures++;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

const appArgIndex = process.argv.indexOf('--app');
const appBundle = appArgIndex !== -1 ? process.argv[appArgIndex + 1] : null;

// ---------- preconditions ----------
async function exists(p) {
    try { await fs.access(p); return true; } catch { return false; }
}

if (!appBundle) {
    const missing = [];
    for (const p of ['dist/index.html', 'dist-electron/main.js']) {
        if (!await exists(path.join(PROJECT_ROOT, p))) missing.push(p);
    }
    if (missing.length > 0) {
        console.error(`Build first (npx tsc && npx vite build) — missing: ${missing.join(', ')}`);
        process.exit(1);
    }
}

// ---------- fixture ----------
// A stop sign, because it is the one thing the subject finder knows that can be
// drawn in five shapes: 87-95% sure of it, against a threshold of 60%.
const octagon = (cx, cy, r) => Array.from({ length: 8 }, (_, i) => {
    const angle = Math.PI / 8 + (i * Math.PI) / 4;
    return `${(cx + r * Math.cos(angle)).toFixed(1)},${(cy + r * Math.sin(angle)).toFixed(1)}`;
}).join(' ');

const SMALL = { w: 48, h: 32 };

async function makeFixture() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-slap-smoke-'));
    const svg = `<svg width="600" height="400" xmlns="http://www.w3.org/2000/svg">
        <rect width="600" height="280" fill="#9cc4e4"/><rect y="280" width="600" height="120" fill="#5b7f4a"/>
        <rect x="172" y="200" width="16" height="200" fill="#888"/>
        <polygon points="${octagon(180, 140, 95)}" fill="#fff"/><polygon points="${octagon(180, 140, 87)}" fill="#c1121f"/></svg>`;
    // Too many pixels to be worth enlarging, so the upscaler has only the small one to do.
    // Taken in Toronto on 4 July 2019, it says, for the search by when and where.
    await sharp(Buffer.from(svg), { density: 200 }).resize(1500).jpeg().withExif({
        IFD2: { DateTimeOriginal: '2019:07:04 12:00:00' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '43/1 38/1 3336/100', GPSLongitudeRef: 'W', GPSLongitude: '79/1 23/1 1356/100' },
    }).toFile(path.join(dir, 'smoke.jpg'));
    // Tiny, because the GPU here may be a software one: about 15 seconds for this.
    await sharp(Buffer.from(svg)).resize(SMALL.w, SMALL.h, { fit: 'fill' }).jpeg({ quality: 95 }).toFile(path.join(dir, 'tiny.jpg'));
    // Four plain colours, stored on their side as a phone does; last by name.
    await fs.copyFile(path.join(PROJECT_ROOT, 'scripts/fixtures/turned.mp4'), path.join(dir, 'turned.mp4'));
    // Two photos of one person, for the search by who is in them: Eileen Collins,
    // a NASA portrait in the public domain. Last by name, and large for the same reason as the first.
    for (const n of [1, 2]) await sharp(path.join(PROJECT_ROOT, `scripts/fixtures/person-${n}.jpg`)).resize(1500).jpeg().toFile(path.join(dir, `zz-${n}.jpg`));
    // Six seconds of the stop sign, then six of her.
    await fs.copyFile(path.join(PROJECT_ROOT, 'scripts/fixtures/scenes.mp4'), path.join(dir, 'zz-scenes.mp4'));
    return dir;
}

// ---------- CDP with events ----------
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
    throw new Error('App page never appeared on the debug port — see the app output below. '
        + 'Common causes: another photo-slap holds the single-instance lock, no display available, '
        + "or Electron's chrome-sandbox lacks its setuid bit on Linux.");
}

function connect(page) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        const pending = new Map();
        const events = [];
        let msgId = 0;
        ws.onopen = () => resolve({
            events,
            send: (method, params = {}) => new Promise((res, rej) => {
                const id = ++msgId;
                pending.set(id, msg => (msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result)));
                ws.send(JSON.stringify({ id, method, params }));
            }),
            evaluate: expression => new Promise((res, rej) => {
                const id = ++msgId;
                pending.set(id, msg => {
                    if (msg.result?.exceptionDetails) rej(new Error(JSON.stringify(msg.result.exceptionDetails)));
                    else res(msg.result?.result?.value);
                });
                ws.send(JSON.stringify({
                    id, method: 'Runtime.evaluate',
                    params: { expression, awaitPromise: true, returnByValue: true, timeout: 30000 },
                }));
            }),
            close: () => ws.close(),
        });
        ws.onerror = reject;
        ws.onmessage = ev => {
            const msg = JSON.parse(ev.data);
            if (msg.id && pending.has(msg.id)) {
                pending.get(msg.id)(msg);
                pending.delete(msg.id);
            } else if (msg.method) {
                events.push(msg);
            }
        };
    });
}

// ---------- run ----------
const fixture = await makeFixture();
let child = null;
let cdp = null;

/**
 * The app's own settings — on a folder of this run's own.
 *
 * This launches the real app against a temp fixture, and the app records
 * where it has been: `lastDirs` and a `resumePositions` entry per library.
 * Run against the user's settings, that filled them with fixture paths that
 * stopped existing when the run finished, and the intro screen's Resume
 * button then offered one of them. A check the user did not start should
 * leave nothing behind, and the surest way is never to touch their folder.
 */
// A settings folder of this run's own (testUserData.mjs): the user's real
// settings and caches are never touched, and their own photo-slap can stay
// open — the single-instance lock lives in the settings folder too.
const userData = isolatedUserData('smoke');
await fs.writeFile(userData.cfg, JSON.stringify({ isSubjectZoom: true, isUpscale: true, isVideoUpscale: true, sortOrder: 'name' }));

// VITE_DEV_SERVER_URL must not leak in: its presence is what selects the dev
// server and the relaxed CSP, which would make this test meaningless.
const env = {
    ...process.env,
    PHOTO_SLAP_DIR: fixture,
    PHOTO_SLAP_DEBUG_PORT: String(PORT),
    // Don't steal the screen or the keyboard from whoever is working. Not on
    // Linux, where the reload below leaves a window parked off-screen without
    // frames, so no transition ever finishes; there it runs under xvfb, which
    // nobody is looking at.
    PHOTO_SLAP_UNOBTRUSIVE: process.platform === 'linux' ? '0' : '1',
    ...userData.env,
};
delete env.VITE_DEV_SERVER_URL;

const target = appBundle
    ? path.join(appBundle, 'Contents/MacOS/photo-slap')
    : 'npx';
// A Linux machine without a GPU, which CI is, can stand in for one in software.
const softwareGpu = process.platform === 'linux' ? ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader'] : [];
const args = appBundle ? [] : ['electron', ...softwareGpu, 'dist-electron/main.js'];

console.log(`Smoke-testing ${appBundle ?? 'dist-electron/main.js'} (file:// + production CSP)`);

let appLog = '';
try {
    child = spawn(target, args, { cwd: PROJECT_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    child.stdout.on('data', d => { appLog += d; });
    child.stderr.on('data', d => { appLog += d; });

    const page = await waitForPage();
    cdp = await connect(page);

    // Collect violations and errors from a clean load
    await cdp.send('Log.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    // Without frames a slide change waits on its transition for ever. Ten in
    // one second, and any second of ten will do: a hosted Mac can stop for one.
    const isDrawn = () => cdp.evaluate(`(async () => {
        const seconds = [];
        while (seconds.length < 10 && !(seconds.at(-1) >= 10)) {
            let frames = 0, counting = true;
            const count = () => { if (!counting) return; if (++frames < 10) requestAnimationFrame(count); };
            requestAnimationFrame(count);
            await new Promise(r => setTimeout(r, 1000));
            counting = false;
            seconds.push(frames);
        }
        return seconds;
    })()`);
    // Notices come and go; keep what they said.
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `
        window.__said = '';
        setInterval(() => { for (const t of document.querySelectorAll('.toast')) if (!window.__said.includes(t.textContent)) window.__said += t.textContent + ' | '; }, 200);` });
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(4000);
    for (let i = 0; i < 30; i++) {
        const ready = await cdp.evaluate(`!!document.querySelector('#root')?.children.length`);
        if (ready) break;
        await sleep(500);
    }

    console.log('shipped configuration');
    const info = await cdp.evaluate(`JSON.stringify({
        url: location.href,
        protocol: location.protocol,
        rendered: (document.querySelector('#root')?.children.length ?? 0) > 0,
        styleSheets: document.styleSheets.length,
        cssRules: [...document.styleSheets].reduce((n, s) => { try { return n + s.cssRules.length; } catch { return n; } }, 0),
    })`).then(JSON.parse);

    check('renderer loads over file://, not a dev server', info.protocol === 'file:', info.url.slice(0, 72));
    check('React mounted and rendered', info.rendered);
    const frames = await isDrawn();
    check('the window is being drawn', frames.at(-1) >= 10, `frames counted each second, up to 10: ${frames.join(', ')}`);
    check('stylesheets applied', info.styleSheets > 0 && info.cssRules > 50, `${info.styleSheets} sheets / ${info.cssRules} rules`);

    console.log('bundled assets');
    // Both fonts matter: Silkscreen is the retro UI face, Inter is the body
    // font on <body>. Either failing makes the app silently render in a
    // fallback — which is exactly how the blocked Inter @import went unnoticed
    // from 1.6.0 until this test existed.
    const fonts = await cdp.evaluate(`(async () => {
        await document.fonts.ready;
        const families = ['Silkscreen', 'Inter'];
        const weights = [400, 700];
        for (const f of families) {
            for (const w of weights) await document.fonts.load(w + ' 16px ' + f).catch(() => {});
        }
        const available = {};
        for (const f of families) {
            for (const w of weights) available[f + ' ' + w] = document.fonts.check(w + ' 16px ' + f);
        }
        const fetches = {};
        for (const f of [
            'fonts/silkscreen-400-latin.woff2', 'fonts/silkscreen-700-latin.woff2',
            'fonts/inter-latin.woff2',
        ]) {
            try { const r = await fetch(f); fetches[f] = r.ok ? (await r.blob()).size : 'HTTP ' + r.status; }
            catch (e) { fetches[f] = 'BLOCKED: ' + e.message; }
        }
        return JSON.stringify({ available, fetches });
    })()`).then(JSON.parse);

    for (const [face, ok] of Object.entries(fonts.available)) {
        check(`${face} is available`, ok);
    }
    check('font files are shipped and readable',
        Object.values(fonts.fetches).every(v => typeof v === 'number' && v > 0), JSON.stringify(fonts.fetches));

    // WebAssembly and a model file, in a worker, over file:// and out of an
    // asar, under the CSP: nothing but the shipped configuration shows it works.
    console.log('subject finder');
    const subject = await cdp.evaluate(`(async () => {
        const img = () => document.querySelector('img.media-element');
        for (let i = 0; i < 100 && !img()?.dataset.subject; i++) await new Promise(r => setTimeout(r, 200));
        return JSON.stringify({ found: img()?.dataset.subject ?? 'no answer', move: img()?.style.getPropertyValue('--subject-move') ?? '' });
    })()`).then(JSON.parse);
    check('it finds the subject of a photo', subject.found === 'found', subject.found);
    check('and the photo is set to move in on it', /scale\(1\.[1-9]/.test(subject.move), subject.move);

    // The same for the GPU: the runtime's other half, a second model, and the
    // copy's way through main and back.
    console.log('upscaler');
    /** Whether the icon is up, or gone, as it should be; it follows the slide by a frame or two. */
    const upscaleIcon = async wanted => {
        for (let i = 0; i < 20; i++) {
            if (await cdp.evaluate(`!!document.querySelector('.upscale-indicator')`) === wanted) return true;
            await sleep(100);
        }
        return false;
    };
    check('no icon on a photo that is large enough', await upscaleIcon(false));
    let adapter = false;
    for (let i = 0; i < 3 && !adapter; i++) { // as the app does: the first answer can be a wrong no
        if (i > 0) await sleep(2000);
        adapter = await cdp.evaluate(`navigator.gpu?.requestAdapter().then(a => !!a) ?? false`);
    }
    if (!adapter) {
        // A virtual Mac may have none. The app has to say so, rather than wait.
        let said = '';
        for (let i = 0; i < 40 && !/upscaled/.test(said); i++) { // it asks three times first
            said = await cdp.evaluate(`window.__said`);
            await sleep(500);
        }
        console.log('  -- no GPU here, so nothing can be enlarged');
        check('and the app says so', /can.t be upscaled/i.test(said), said.slice(0, 200));
    } else {
        await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true }))`);
        const deadline = Date.now() + 90_000;
        let up = null;
        while (!up?.src.includes('&up=') && Date.now() < deadline) {
            await sleep(500);
            up = await cdp.evaluate(`(async () => {
                const imgs = [...document.querySelectorAll('img.media-element')];
                const img = imgs.find(i => i.src.includes('tiny.jpg')) ?? imgs[0];
                const mean = async src => {
                    const bmp = await createImageBitmap(await (await fetch(src)).blob());
                    const ctx = new OffscreenCanvas(24, 16).getContext('2d');
                    ctx.imageSmoothingQuality = 'high';
                    ctx.drawImage(bmp, 0, 0, 24, 16);
                    return ctx.getImageData(0, 0, 24, 16).data;
                };
                const out = { src: img?.src ?? '', size: img ? img.naturalWidth + 'x' + img.naturalHeight : '', drawn: img?.offsetWidth ?? 0 };
                if (out.src.includes('&up=')) {
                    const [a, b] = [await mean(img.src), await mean(img.src.split('?')[0])];
                    out.off = a.reduce((n, v, i) => n + Math.abs(v - b[i]), 0) / a.length;
                }
                return JSON.stringify(out);
            })()`).then(JSON.parse);
        }
        // An app that gave up on the GPU says so in a notice, and only there.
        const said = up.src.includes('&up=') ? '' : `; the app said: ${await cdp.evaluate('window.__said') || 'nothing'}`;
        check('a small photo is shown as an enlarged copy', up.src.includes('&up='), up.src.split('/').pop() + said);
        check('four times its size', up.size === `${SMALL.w * 4}x${SMALL.h * 4}`, up.size);
        check('and still the same picture', up.off < 12, `${up.off?.toFixed(1)} levels off on average`);
        check('filling the window', up.drawn > 1000, `${up.drawn}px wide`);
        check('with the icon that says so', await upscaleIcon(true));
    }

    // A video is drawn enlarged over itself. Read in the frame it is drawn in,
    // which is as long as a canvas holds what it was given.
    console.log('video upscaler');
    const press = key => cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', code: '${key}', bubbles: true }))`);
    for (let i = 0; i < 4 && !await cdp.evaluate(`!!document.querySelector('video.media-element')`); i++) {
        await press('ArrowRight');
        await sleep(1500);
    }
    const drawn = await cdp.evaluate(`(async () => {
        const video = document.querySelector('video.media-element');
        if (!video) return JSON.stringify({ why: 'the video never came up' });
        const hasGpu = !!document.createElement('canvas').getContext('webgl2');
        const read = from => {
            const ctx = new OffscreenCanvas(4, 4).getContext('2d', { willReadFrequently: true });
            ctx.drawImage(from, 0, 0, 4, 4);
            return [[0, 0], [3, 0], [0, 3], [3, 3]].flatMap(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3));
        };
        for (const until = Date.now() + 15000; hasGpu && Date.now() < until;) {
            const out = await new Promise(resolve => {
                setTimeout(() => resolve(null), 1000);
                video.requestVideoFrameCallback(() => {
                    const canvas = document.querySelector('canvas.video-upscaled');
                    resolve(canvas && { size: canvas.width + 'x' + canvas.height, canvas: read(canvas), video: read(video) });
                });
            });
            if (out) return JSON.stringify({ hasGpu, box: [innerWidth * devicePixelRatio, innerHeight * devicePixelRatio], ...out });
        }
        return JSON.stringify({ hasGpu, shown: video.offsetHeight, why: window.__said || 'no canvas' });
    })()`).then(JSON.parse);
    if (drawn.hasGpu === false) {
        console.log('  -- no GPU here, so nothing can be enlarged');
        check('and the video plays as it is', drawn.shown > 0, `${drawn.shown}px tall`);
    } else {
        check('a small video is drawn enlarged', !!drawn.canvas, drawn.why ?? drawn.size);
        const off = drawn.canvas ? Math.max(...drawn.canvas.map((v, i) => Math.abs(v - drawn.video[i]))) : NaN;
        const corners = new Set([0, 3, 6, 9].map(i => drawn.video?.slice(i, i + 3).map(v => v >> 5).join()));
        check('the right way up, in the right colours', off <= 12 && corners.size === 4, `${off} levels off at most, ${corners.size} colours`);
        check('to fit the window', drawn.size === `${Math.round(320 * Math.min(drawn.box?.[0] / 320, drawn.box?.[1] / 180, 4))}x${Math.round(180 * Math.min(drawn.box?.[0] / 320, drawn.box?.[1] / 180, 4))}`, drawn.size);
        check('with the icon that says so', await upscaleIcon(true));
        await cdp.evaluate(`(async () => {
            const settings = () => document.querySelector('button[title="Settings"]')?.click();
            settings();
            await new Promise(r => setTimeout(r, 600));
            [...document.querySelectorAll('.settings-menu label')].find(l => /icon when upscaled/i.test(l.textContent))?.querySelector('input')?.click();
            settings();
        })()`);
        check('until it is switched off', await upscaleIcon(false));
    }
    // The larger model, not there until it is switched on, and what it saw.
    console.log('search by what is in photos');
    const search = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const settings = () => document.querySelector('button[title="Settings"]')?.click();
        settings();
        await sleep(600);
        [...document.querySelectorAll('.settings-menu label')].find(l => /what's in photos/i.test(l.textContent))?.querySelector('input')?.click();
        settings();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
        const options = () => [...document.querySelectorAll('.grid-things option')].map(o => o.textContent);
        // Until every photo has been looked at: what is in them is listed as it is found, while a
        // description only knows those already stored, which on a slow machine was none of them.
        const isLookedAt = () => options().some(o => /^stop sign/.test(o)) && !options().some(o => /^Looking/.test(o));
        for (let i = 0; i < 600 && !isLookedAt(); i++) await sleep(100);
        const type = text => {
            const input = document.querySelector('.grid-filter');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const shown = () => [...document.querySelectorAll('.grid-cell')].map(c => c.title);
        type('stop sign');
        await sleep(500);
        const found = shown();
        const describe = async text => {
            type(text);
            await sleep(100);
            for (let i = 0; i < 200 && /Searching/.test(document.querySelector('.grid-likeliest')?.textContent ?? ''); i++) await sleep(100);
            return shown();
        };
        const sign = await describe('a red octagon sign');
        const cake = await describe('a birthday cake with candles');
        const swimming = await describe('swimming');
        const listed = options();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await sleep(500);
        return JSON.stringify({ listed, found, sign, cake, swimming, closed: !document.querySelector('.grid-overlay') });
    })()`).then(JSON.parse);
    check('a photo is found by what is in it', search.found.includes('smoke.jpg') && !search.found.includes('turned.mp4'), JSON.stringify({ ...search, listed: search.listed.slice(0, 3) }));
    check('and by a description of it, which does not fit everything', search.sign[0] === 'smoke.jpg' && search.cake.length === 0, JSON.stringify([search.sign, search.cake]));
    check('people doing things are listed, and not found where there are none', search.listed.includes('swimming') && search.listed.includes('sports') && search.swimming.length === 0, JSON.stringify(search.swimming));

    const held = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const until = async is => { for (let i = 0; i < 100 && !is(); i++) await sleep(100); return is(); };
        const count = () => Number(document.querySelector('.file-info')?.textContent.split('/')[1]);
        const was = document.querySelector('.title-bar')?.textContent;
        const all = count();
        const openGrid = async text => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
            await until(() => document.querySelector('.grid-filter'));
            const input = document.querySelector('.grid-filter');
            const started = input.value;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
            input.dispatchEvent(new Event('input', { bubbles: true }));
            await sleep(500);
            return started;
        };
        await openGrid('stop sign');
        document.querySelector('.grid-play')?.click();
        await until(() => document.querySelector('.playing-search') && count() < all);
        const show = [document.querySelector('.playing-search')?.textContent.trim(), count(), document.querySelector('.title-bar')?.textContent];
        const isPlaying = !!document.querySelector('button[title^="Play/Pause"].active');
        const started = await openGrid('');
        const inGrid = document.querySelector('.grid-count')?.textContent;
        document.querySelector('.grid-play-all')?.click();
        await until(() => !document.querySelector('.playing-search') && count() === all);
        const after = [count(), document.querySelector('.title-bar')?.textContent];
        // Back as it was found, for the checks after this.
        if (isPlaying) document.querySelector('button[title^="Play/Pause"]').click();
        [...document.querySelectorAll('.grid-cell')].find(c => c.title === was)?.click();
        await until(() => !document.querySelector('.grid-overlay') && document.querySelector('.title-bar')?.textContent === was);
        return JSON.stringify({ all, show, isPlaying, started, inGrid, after, back: document.querySelector('.title-bar')?.textContent === was });
    })()`).then(JSON.parse);
    check('what a search found can be played, and only that', held.show.join() === 'stop sign,1,smoke.jpg' && held.isPlaying && held.all > 1, JSON.stringify(held));
    check('with the whole library in the grid, and everything again after', held.started === 'stop sign' && held.inGrid === `${held.all} / ${held.all}`
        && held.after.join() === `${held.all},smoke.jpg` && held.back, JSON.stringify(held));

    // The town list is another thing that is only there if it was packaged.
    console.log('search by place and date');
    const placed = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const flip = async () => {
            document.querySelector('button[title="Settings"]')?.click();
            await sleep(600);
            [...document.querySelectorAll('.settings-menu label')].find(l => /place and date/i.test(l.textContent))?.querySelector('input')?.click();
            document.querySelector('button[title="Settings"]')?.click();
        };
        await flip();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
        const listed = () => [...document.querySelectorAll('.grid-things optgroup')].map(g => [g.label, ...[...g.querySelectorAll('option')].map(o => o.textContent)].join(': '));
        for (let i = 0; i < 300 && !/^Countries/.test(listed()[0]); i++) await sleep(100);
        const find = async text => {
            const input = document.querySelector('.grid-filter');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
            input.dispatchEvent(new Event('input', { bubbles: true }));
            await sleep(500);
            return [...document.querySelectorAll('.grid-cell')].map(c => c.title).join();
        };
        const found = [];
        for (const text of ['Toronto', 'july 2019', 'stop sign in canada 2019', 'Toronto 2018']) found.push(await find(text));
        const places = listed();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await sleep(500);
        await flip();
        await sleep(300);
        return JSON.stringify({ places, found });
    })()`).then(JSON.parse);
    check('a photo is found by where it was taken, and when, and what is in it', placed.found.join('|') === 'smoke.jpg|smoke.jpg|smoke.jpg|'
        && placed.places[0] === 'Countries: Canada (1)', JSON.stringify(placed));

    // The model for this comes from models/ in the checkout, by the same road as a download.
    console.log('people');
    const who = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const until = async (is, tries = 300) => { for (let i = 0; i < tries && !is(); i++) await sleep(100); return is(); };
        const press = (among, text) => [...document.querySelectorAll(among)].find(b => b.textContent.trim() === text)?.click();
        document.querySelector('button[title="Settings"]')?.click();
        await sleep(600);
        press('.settings-menu button', 'People');
        await until(() => document.querySelector('.people-modal'));
        press('.people-modal button', 'TURN ON');
        await until(() => document.querySelector('.person-name input'));
        const cards = document.querySelectorAll('.person-card').length;
        const input = document.querySelector('.person-name input');
        const status = document.querySelector('.people-modal')?.textContent;
        if (!input) return JSON.stringify({ cards, status });
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Eileen');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.form.requestSubmit();
        await until(() => /2 photos/.test(document.querySelector('[data-person="Eileen"]')?.textContent ?? ''));
        press('[data-person="Eileen"] button', 'Show');
        await until(() => document.querySelector('.grid-cell'));
        await sleep(500);
        const shown = [...document.querySelectorAll('.grid-cell')].map(c => c.title);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await sleep(300);
        return JSON.stringify({ cards, shown });
    })()`).then(JSON.parse);
    check('a person is found, named, and searched for', who.cards === 1 && who.shown?.join() === 'zz-1.jpg,zz-2.jpg', JSON.stringify(who));
    console.log('searching in videos');
    const inVideos = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const until = async (is, tries = 600) => { for (let i = 0; i < tries && !is(); i++) await sleep(100); return is(); };
        const key = k => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        document.querySelector('button[title="Settings"]')?.click();
        await sleep(600);
        const option = [...document.querySelectorAll('.settings-menu label')].find(l => /in videos too/i.test(l.textContent))?.querySelector('input');
        const wasOn = option?.checked;
        option?.click();
        document.querySelector('button[title="Settings"]')?.click();
        key('g');
        await until(() => document.querySelector('.grid-filter'));
        const type = text => {
            const input = document.querySelector('.grid-filter');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const shown = () => [...document.querySelectorAll('.grid-cell')].map(c => c.title);
        const has = () => shown().includes('zz-scenes.mp4');
        type('stop sign');
        await until(has);
        const sign = shown();
        type('Eileen');
        await until(has);
        const eileen = shown();
        type('a red octagon sign');
        await until(has, 200);
        const octagon = shown();
        type('');
        const still = () => document.querySelector('.grid-cell[title="zz-scenes.mp4"] img');
        await until(() => still()?.naturalWidth, 100);
        const picture = [still()?.naturalWidth, still()?.naturalHeight];
        key('Escape');
        await sleep(300);
        return JSON.stringify({ wasOn, sign, eileen, octagon, picture });
    })()`).then(JSON.parse);
    check('a video is found by something in one part of it, and by somebody in another', inVideos.wasOn === false
        && inVideos.sign.includes('zz-scenes.mp4') && !inVideos.sign.includes('turned.mp4')
        && inVideos.eileen.join() === 'zz-1.jpg,zz-2.jpg,zz-scenes.mp4', JSON.stringify(inVideos));
    check('and by a description, and shows a picture of itself', inVideos.octagon.includes('zz-scenes.mp4') && inVideos.picture[0] > 0
        && Math.abs(inVideos.picture[0] / inVideos.picture[1] - 4 / 3) < 0.02, JSON.stringify([inVideos.octagon, inVideos.picture]));
    const about = () => ['people.json', 'faces.json', 'models/faces-1.onnx'].filter(f => existsSync(path.join(userData.dir, f)));
    const kept = about();
    await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const press = (among, text) => [...document.querySelectorAll(among)].find(b => b.textContent.trim() === text)?.click();
        document.querySelector('button[title="Settings"]')?.click();
        await sleep(600);
        press('.settings-menu button', 'People');
        await sleep(600);
        press('.people-modal button', 'Forget everyone');
        await sleep(200);
        press('.people-modal button', 'Delete them');
        await sleep(1500);
    })()`);
    check('and nothing about them is left once they are forgotten', kept.includes('people.json') && about().length === 0, JSON.stringify([kept, about()]));

    console.log('bad shots');
    const shots = await cdp.evaluate(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        document.querySelector('button[title="Settings"]')?.click();
        await sleep(600);
        [...document.querySelectorAll('.settings-menu button')].find(b => /Find Bad Shots/.test(b.textContent))?.click();
        for (let i = 0; i < 200 && !document.querySelector('.shot-kinds, .step-done'); i++) await sleep(100);
        const text = document.querySelector('.dedupe-content')?.textContent ?? 'no window';
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await sleep(300);
        return text;
    })()`);
    // The two portraits were blown up to four times their size, so they are.
    check('the photos are looked at for bad shots', /Blurry \(2\)/.test(shots) && /zz-1/.test(shots) && !/smoke\.jpg|tiny\.jpg/.test(shots), shots.slice(0, 200));

    await press('ArrowLeft');
    await sleep(1500);

    // Snapshot before the deliberate 403 probe below, so the test's own
    // expected failure doesn't show up as error-level console noise.
    const eventsAtLoad = cdp.events.length;

    console.log('media:// under the production CSP');
    const jpg = path.join(fixture, 'smoke.jpg');
    const jpgUrl = `media://local${jpg.split('/').map(encodeURIComponent).join('/')}`;
    const media = await cdp.evaluate(`(async () => {
        let served = 0, forbidden = 0, scaled = null;
        try { served = (await fetch(${JSON.stringify(jpgUrl)})).status; } catch (e) { served = 'ERR ' + e.message; }
        try { forbidden = (await fetch('media://local/definitely/not/allowed.jpg')).status; } catch { forbidden = -1; }
        try {
            const bmp = await createImageBitmap(await (await fetch(${JSON.stringify(jpgUrl)} + '?w=256')).blob());
            scaled = bmp.width + 'x' + bmp.height;
        } catch (e) { scaled = 'ERR ' + e.message; }
        const img = document.querySelector('img.media-element');
        return JSON.stringify({ served, forbidden, scaled, painted: img?.naturalWidth ?? 0 });
    })()`).then(JSON.parse);

    check('media:// serves an allowed file', media.served === 200, String(media.served));
    check('media:// still 403s outside the allowlist', media.forbidden === 403, String(media.forbidden));
    check('derived variants work', media.scaled === '256x171', String(media.scaled));
    check('the slide actually painted', media.painted > 0, `naturalWidth=${media.painted}`);

    console.log('console cleanliness');
    const loadEvents = cdp.events.slice(0, eventsAtLoad);
    const violations = loadEvents.filter(e =>
        e.method === 'Log.entryAdded' &&
        (e.params?.entry?.source === 'security' || /content security policy/i.test(e.params?.entry?.text ?? '')));
    const exceptions = loadEvents.filter(e => e.method === 'Runtime.exceptionThrown');
    const errorLogs = loadEvents.filter(e =>
        e.method === 'Log.entryAdded' && e.params?.entry?.level === 'error' &&
        e.params.entry.source !== 'security');

    // A CSP violation here means something the app needs is not being loaded
    // — this is exactly how the blocked Inter @import was found.
    check('no Content-Security-Policy violations', violations.length === 0,
        violations.map(v => v.params.entry.text).join(' | ').slice(0, 300));
    check('no uncaught exceptions', exceptions.length === 0,
        exceptions.map(e => e.params?.exceptionDetails?.text).join(' | ').slice(0, 300));
    check('no error-level console output', errorLogs.length === 0,
        errorLogs.map(e => e.params.entry.text).join(' | ').slice(0, 300));
} catch (e) {
    failures++;
    console.error('✗ Smoke test aborted:', e.message);
    console.error(appLog.split('\n').slice(-15).join('\n'));
} finally {
    cdp?.close();
    try { if (child) process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
    // After the app is gone, or electron-store writes the file again on its
    // way out and undoes this.
    await sleep(600);
    userData.restore();
    await fs.rm(fixture, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nSmoke: all checks passed' : `\nSmoke: ${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
