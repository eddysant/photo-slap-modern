// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import fs from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useWhenAndWhere } from '../src/hooks/useWhenAndWhere';
import { openPlaces, type Place } from '../src/places';

const { at, place } = openPlaces(JSON.parse(fs.readFileSync(`${process.cwd()}/src/assets/places.json`, 'utf8')));
const file = (name: string): MediaFile => ({ path: `/lib/${name}`, name, type: 'image' });

const SPOTS: Record<string, [number, number] | [] | null> = { '/lib/a.jpg': [43.6426, -79.3871], '/lib/b.jpg': [], '/lib/c.jpg': [48.8584, 2.2945] };
const TAKEN = new Date(2019, 6, 4).getTime();
let api: Record<string, ReturnType<typeof vi.fn>>;
let running = 0;

beforeEach(() => {
    vi.useFakeTimers();
    running = 0;
    api = {
        getPhotoNotes: vi.fn(async (_kind, paths: string[]) => ({ known: {}, stamps: Object.fromEntries(paths.map(p => [p, '1:1'])) })),
        putPhotoNotes: vi.fn(async () => {}),
        readPlace: vi.fn(async (p: string) => SPOTS[p]),
        getDates: vi.fn(async (paths: string[]) => Object.fromEntries(paths.map(p => [p, TAKEN]))),
        fileAvailability: vi.fn(async () => 'present'),
    };
    (window as unknown as { api: unknown }).api = api;
    vi.stubGlobal('Worker', class {
        onmessage: ((e: { data: unknown }) => void) | null = null;
        told = new Set<number>();
        constructor() { running++; }
        terminate() { running--; }
        postMessage(spots: Float64Array) {
            const of = Array.from({ length: spots.length / 2 }, (_, i) => at(spots[i * 2], spots[i * 2 + 1]));
            const places: Place[] = [...new Set(of.flat())].filter(id => !this.told.has(id)).map(place);
            places.forEach(p => this.told.add(p.id));
            queueMicrotask(() => this.onmessage?.({ data: { of, places } }));
        }
    });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

it('reads nothing while it is off, and forgets what it knew when switched off', async () => {
    const files = [file('a.jpg'), file('b.jpg')];
    const hook = renderHook(({ isOn }) => useWhenAndWhere(files, isOn), { initialProps: { isOn: false } });
    await settle();
    expect(hook.result.current).toBeNull();
    expect(api.readPlace).not.toHaveBeenCalled();
    expect(api.getDates).not.toHaveBeenCalled();

    hook.rerender({ isOn: true });
    await settle();
    expect(hook.result.current?.dates.size).toBe(2);
    hook.rerender({ isOn: false });
    expect(hook.result.current).toBeNull();
    hook.rerender({ isOn: true });
    expect(hook.result.current?.dates.size).toBe(0);
});

it('knows when and where each was taken, and reads only what is new', async () => {
    const hook = renderHook(({ files }) => useWhenAndWhere(files, true), { initialProps: { files: [file('a.jpg'), file('b.jpg')] } });
    await settle();
    const known = hook.result.current!;
    expect(known.places.of.get('/lib/a.jpg')?.map(p => p.name)).toContain('Toronto');
    expect(known.places.of.get('/lib/b.jpg')).toEqual([]);
    expect(known.dates.get('/lib/b.jpg')).toBe(TAKEN);
    expect(known.progress).toBeNull();
    expect(known.located).toBe(1);
    // The towns are not kept in memory for longer than it takes.
    expect(running).toBe(0);

    api.readPlace.mockClear();
    hook.rerender({ files: [file('a.jpg'), file('b.jpg'), file('c.jpg')] });
    await settle();
    expect(api.readPlace.mock.calls).toEqual([['/lib/c.jpg']]);
    expect(hook.result.current!.places.of.get('/lib/c.jpg')?.map(p => p.name)).toContain('Paris');
    expect(hook.result.current!.places.named.get('toronto')).toHaveLength(1);
    expect(running).toBe(0);
});
