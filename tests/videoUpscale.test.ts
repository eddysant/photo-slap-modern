import { describe, expect, it } from 'vitest';
import { createPace, videoUpscaleSize } from '../src/videoUpscale';

describe('which videos are enlarged', () => {
    const laptop = { w: 2940, h: 1912 };
    it('fills the window with a small one, keeping its shape', () => {
        expect(videoUpscaleSize({ w: 1280, h: 720 }, laptop)).toEqual({ w: 2940, h: 1654 });
        expect(videoUpscaleSize({ w: 480, h: 640 }, laptop)).toEqual({ w: 1434, h: 1912 });
    });
    it('stops at four times', () => {
        expect(videoUpscaleSize({ w: 320, h: 240 }, laptop)).toEqual({ w: 1280, h: 960 });
    });
    it('leaves alone one nearly large enough, one already large, and one with no picture', () => {
        expect(videoUpscaleSize({ w: 640, h: 480 }, { w: 900, h: 700 })).toBeNull();
        expect(videoUpscaleSize({ w: 1920, h: 1080 }, { w: 3840, h: 2160 })).toBeNull();
        expect(videoUpscaleSize({ w: 0, h: 0 }, laptop)).toBeNull();
    });
});

describe('keeping up', () => {
    /** Plays `seconds` of an `fps` clip, drawing every `every`th frame. */
    const play = (pace: ReturnType<typeof createPace>, fps: number, every: number, seconds: number, from = 0) => {
        for (let i = 0; i <= fps * seconds; i += every) {
            if (!pace.drew(from + (i * 1000) / fps, i)) return false;
        }
        return true;
    };
    it('is drawing every frame, however few there are', () => {
        expect(play(createPace(), 30, 1, 10)).toBe(true);
        expect(play(createPace(), 10, 1, 10)).toBe(true);
    });
    it('is drawing half of sixty a second, which is still smooth', () => {
        expect(play(createPace(), 60, 2, 10)).toBe(true);
    });
    it('is not drawing half of thirty', () => {
        expect(play(createPace(), 30, 2, 10)).toBe(false);
    });
    it('is not decided by one bad moment', () => {
        const pace = createPace();
        expect(play(pace, 30, 3, 2)).toBe(true);
        expect(play(pace, 30, 1, 6, 2000)).toBe(true);
    });
    it('does not count a pause', () => {
        const pace = createPace();
        for (let i = 0; i < 6; i++) {
            expect(play(pace, 30, 1, 1, i * 60_000)).toBe(true);
            pace.restart();
        }
    });
});
