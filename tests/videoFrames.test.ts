// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eachFrame, STEP_LIMIT_MS, takeStill } from '../src/videoFrames';

/** What the clip does: `null` never answers. */
let clip: { opens: boolean | null; seeks: (to: number) => boolean | null; width: number; isEmpty: (at: number) => boolean };
let closed: number;
let at: number;

beforeEach(() => {
    vi.useFakeTimers();
    clip = { opens: true, seeks: () => true, width: 1920, isEmpty: () => false };
    closed = 0;
    const make = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
        if (tag === 'canvas') {
            return {
                getContext: () => ({
                    drawImage: () => { },
                    getImageData: () => ({ data: Uint8ClampedArray.from({ length: 16 * 16 * 4 }, (_, i) => (clip.isEmpty(at) ? 0 : i % 256) | (i % 4 === 3 ? 255 : 0)) }),
                }),
                toDataURL: () => `still at ${at}`,
            };
        }
        const el = make(tag);
        if (tag !== 'video') return el;
        const say = (what: boolean | null, done: string) => { if (what !== null) setTimeout(() => el.dispatchEvent(new Event(what ? done : 'error')), 1); };
        Object.defineProperties(el, {
            src: { set: () => say(clip.opens, 'loadeddata') },
            currentTime: { set: (to: number) => { at = to; say(clip.seeks(to), 'seeked'); } },
            duration: { get: () => 30 }, videoWidth: { get: () => clip.width }, videoHeight: { get: () => clip.width * 9 / 16 },
            load: { value: () => { closed++; } },
        });
        return el;
    }) as typeof document.createElement);
    vi.stubGlobal('createImageBitmap', async (_: unknown, { resizeWidth: w, resizeHeight: h }: { resizeWidth: number; resizeHeight: number }) => ({ size: `${w}x${h}`, close: () => { } }));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const walk = async (isWanted: (seen: number[]) => boolean = () => true) => {
    const seen: number[] = [];
    const sizes = new Set<string>();
    const done = eachFrame('/v.mp4', 416, () => isWanted(seen), async (frame, when) => { seen.push(when); sizes.add((frame as unknown as { size: string }).size); });
    await vi.advanceTimersByTimeAsync(STEP_LIMIT_MS * 2);
    return { isRead: await done, seen, sizes: [...sizes], closed };
};

describe('looking through a video', () => {
    it('hands over a frame every five seconds, at the size asked for, and closes it', async () => {
        expect(await walk()).toEqual({ isRead: true, seen: [2.5, 7.5, 12.5, 17.5, 22.5, 27.5], sizes: ['416x234'], closed: 1 });
    });

    it('passes over an empty frame, and has read one with no picture at all', async () => {
        clip.isEmpty = when => when < 10;
        expect((await walk()).seen).toEqual([12.5, 17.5, 22.5, 27.5]);
        clip.width = 0;
        expect(await walk()).toMatchObject({ isRead: true, seen: [] });
    });

    it('has not read one that cannot be opened, breaks off, or never answers', async () => {
        for (const fault of [{ opens: false }, { opens: null }, { seeks: (to: number) => to < 10 }, { seeks: (to: number) => (to < 10 ? true : null) }]) {
            Object.assign(clip, { opens: true, seeks: () => true }, fault);
            closed = 0;
            expect(await walk()).toMatchObject({ isRead: false, closed: 1 });
        }
    });

    it('stops when it is not wanted any more', async () => {
        expect(await walk(seen => seen.length < 2)).toMatchObject({ isRead: false, seen: [2.5, 7.5], closed: 1 });
    });

    it('takes the first still with something in it, or the one asked for', async () => {
        clip.isEmpty = when => when < 10;
        const take = async (when?: number) => {
            const still = takeStill('/v.mp4', 512, when);
            await vi.advanceTimersByTimeAsync(100);
            return still;
        };
        expect(await take()).toBe('still at 15');
        expect(await take(3)).toBe('still at 3');
        clip.isEmpty = () => true;
        expect(await take()).toBeNull();
    });
});
