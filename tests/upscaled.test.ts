import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createImageDeriver } from '../electron/imageDeriver';
import { createUpscaleStore, upscaledDim } from '../electron/upscaled';

const screen = { w: 3072, h: 2048 };

describe('which photos are enlarged, and how far', () => {
    it.each([
        ['a phone photo of 2005, to fill the height', { w: 640, h: 480 }, 2560],
        ['no more than the model makes', { w: 320, h: 240 }, 1280],
        ['a portrait, by its height', { w: 480, h: 640 }, 1920 + 128],
        ['one that nearly fills the screen', { w: 2000, h: 1500 }, null],
        ['small in one direction only', { w: 2600, h: 400 }, null],
        ['too many pixels to do in the time', { w: 1500, h: 1000 }, null],
        ['nothing', { w: 0, h: 0 }, null],
    ])('%s', (_what, photo, dim) => { expect(upscaledDim(photo, screen)).toBe(dim); });

    it('leaves a photo alone in a window it already fills', () => {
        expect(upscaledDim({ w: 640, h: 480 }, { w: 800, h: 600 })).toBeNull();
    });
});

describe('keeping the copies', () => {
    let dir: string;
    let photo: string;
    const jpeg = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#456' } }).jpeg().toBuffer();
    const open = async () => {
        const deriver = createImageDeriver({ decodeHeic: () => Promise.reject(new Error('no')), concurrency: 1, maxBytes: 1e9, sweepIntervalBytes: 1e9 });
        await deriver.useCacheDir(path.join(dir, 'cache'));
        const shapeOf = async (p: string) => {
            const { width, height } = await sharp(p).metadata();
            return { w: width, h: height };
        };
        return { deriver, store: createUpscaleStore({ shapeOf, readEntry: deriver.readEntry, writeEntry: deriver.writeEntry }) };
    };
    beforeEach(async () => {
        dir = await fs.mkdtemp(path.join(os.tmpdir(), 'upscaled-'));
        await fs.mkdir(path.join(dir, 'cache'));
        photo = path.join(dir, 'a.jpg');
        await fs.writeFile(photo, await jpeg(640, 480));
    });
    afterEach(() => fs.rm(dir, { recursive: true, force: true }));

    async function plan(store: Awaited<ReturnType<typeof open>>['store']) {
        const p = await store.plan(photo, screen);
        if (!p || p.state === 'no') throw new Error('should be enlarged');
        return p;
    }

    it('is made once, and is still there after a restart', async () => {
        const { store } = await open();
        const { state, key, dim } = await plan(store);
        expect(state).toBe('make');
        const copy = await jpeg(2560, 1920);
        expect(await store.save(photo, key, dim, copy)).toBe(true);
        expect((await plan(store)).state).toBe('ready');
        const later = await open();
        expect((await plan(later.store)).state).toBe('ready');
        expect((await later.store.read(photo, dim))?.equals(copy)).toBe(true);
    });

    it('is not the source of a smaller variant of the photo', async () => {
        const { store, deriver } = await open();
        const { key, dim } = await plan(store);
        await store.save(photo, key, dim, await sharp({ create: { width: 2560, height: 1920, channels: 3, background: '#f00' } }).jpeg().toBuffer());
        const { buffer } = await deriver.derive(photo, 64);
        const { channels } = await sharp(buffer).stats();
        expect(channels[0].mean).toBeLessThan(80);
    });

    it('does not outlive an edit, nor belong to a photo edited meanwhile', async () => {
        const { store } = await open();
        const { key, dim } = await plan(store);
        await store.save(photo, key, dim, await jpeg(2560, 1920));
        await fs.writeFile(photo, await jpeg(640, 481));
        expect(await store.read(photo, dim)).toBeNull();
        expect(await store.save(photo, key, dim, await jpeg(2560, 1920))).toBe(false);
    });

    /** It arrives from the renderer, and is served as an image from then on. */
    it('keeps nothing that is not the picture it asked for', async () => {
        const { store } = await open();
        const { key, dim } = await plan(store);
        expect(await store.save(photo, key, dim, Buffer.from('<script>'))).toBe(false);
        expect(await store.save(photo, key, dim, await jpeg(100, 75))).toBe(false);
        expect(await store.save(photo, `../${key}`, dim, await jpeg(2560, 1920))).toBe(false);
        expect(await store.save(photo, key, 99999, await jpeg(2560, 1920))).toBe(false);
        expect(await fs.readdir(path.join(dir, 'cache'))).toEqual([]);
    });

    it('has no answer for a photo that is not there', async () => {
        const { store } = await open();
        expect(await store.plan(path.join(dir, 'gone.jpg'), screen)).toBeNull();
    });
});
