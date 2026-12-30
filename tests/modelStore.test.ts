import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createModelStore, isModelName, MODELS } from '../electron/modelStore';

const RIGHT = Buffer.from('the numbers of a model '.repeat(1000));
const models = { it: { file: 'it-1.onnx', bytes: RIGHT.length, sha256: crypto.createHash('sha256').update(RIGHT).digest('hex') } };
let dir: string;
let asked: string[];
let answer: () => Response;

beforeEach(async () => {
    dir = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'models-')), 'models');
    asked = [];
    answer = () => new Response(new Uint8Array(RIGHT));
});
afterEach(() => fs.rm(path.dirname(dir), { recursive: true, force: true }));
const store = () => createModelStore({ dir: () => dir, from: 'https://somewhere/', models, fetch: async url => { asked.push(url); return answer(); } });

describe('fetching a model', () => {
    it('fetches it once, says how far it is, and has it from then on', async () => {
        const first = store();
        expect(await first.read('it')).toBeNull();
        const told: number[] = [];
        await Promise.all([first.ensure('it', n => told.push(n)), first.ensure('it')]);
        expect(asked).toEqual(['https://somewhere/it-1.onnx']);
        expect(told[told.length - 1]).toBe(1);
        expect((await first.read('it'))!.equals(RIGHT)).toBe(true);
        await store().ensure('it');
        expect(asked).toHaveLength(1);
    });

    it.each([
        ['another file of the same size', () => new Response(new Uint8Array(RIGHT.map(b => b ^ 1))), /not the one expected/],
        ['one that is too long', () => new Response(new Uint8Array(Buffer.concat([RIGHT, RIGHT]))), /not the one expected/],
        ['one cut short', () => new Response(new Uint8Array(RIGHT.subarray(5))), /cut short/],
        ['a refusal', () => new Response('no', { status: 404 }), /404/],
    ])('keeps nothing of %s, and can be asked again', async (_, bad, why) => {
        const it = store();
        const good = answer;
        answer = bad;
        await expect(it.ensure('it')).rejects.toThrow(why);
        expect(await it.read('it')).toBeNull();
        expect(await fs.readdir(dir).catch(() => [])).toEqual([]);
        answer = good;
        await it.ensure('it');
        expect(await it.read('it')).not.toBeNull();
    });

    it('fetches it again when the one on disk has gone bad', async () => {
        await store().ensure('it');
        await fs.writeFile(path.join(dir, 'it-1.onnx'), Buffer.alloc(RIGHT.length));
        const later = store();
        expect(await later.read('it')).toBeNull();
        await later.ensure('it');
        expect((await later.read('it'))!.equals(RIGHT)).toBe(true);
    });

    it('lets go of it', async () => {
        const it = store();
        await it.ensure('it');
        await it.remove('it');
        expect(await fs.readdir(dir)).toEqual([]);
        expect(await it.read('it')).toBeNull();
    });
});

describe('the models there are', () => {
    // What an installed app fetches is what is in this folder on `main`, for as long as that version is in use.
    it.each(Object.entries(MODELS))('%s is in models/, as it was when it was tested', async (_, { file, bytes, sha256 }) => {
        const data = await fs.readFile(path.join(__dirname, '../models', file));
        expect(data.length).toBe(bytes);
        expect(crypto.createHash('sha256').update(data).digest('hex')).toBe(sha256);
    });

    it('go by these names only', () => {
        expect(isModelName('faces')).toBe(true);
        for (const other of ['../config.json', 'constructor', '', null]) expect(isModelName(other)).toBe(false);
    });
});
