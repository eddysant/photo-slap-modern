import { describe, it, expect } from 'vitest';
import { setMediaVersion } from '../src/mediaVersions';
import {
    MAX_SLIDE_DIM, formatBytes, getDisplayUrl, getFileUrl, getUpscaledUrl,
    slideDisplayBox, slideDisplayDim, thumbDisplayDim,
} from '../src/utils';

describe('formatBytes', () => {
    it('formats each magnitude', () => {
        expect(formatBytes(512)).toBe('512 B');
        expect(formatBytes(2048)).toBe('2.0 KB');
        expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
        expect(formatBytes(250 * 1024 * 1024)).toBe('250 MB');
        expect(formatBytes(3 * 1024 * 1024 * 1024)).toBe('3.0 GB');
    });
});

describe('getFileUrl', () => {
    it('builds a media:// URL with the local placeholder host', () => {
        expect(getFileUrl('/Users/me/pic.jpg')).toBe('media://local/Users/me/pic.jpg');
    });

    it('percent-encodes special characters per segment', () => {
        expect(getFileUrl('/Users/me/my photos/#1 pick.jpg'))
            .toBe('media://local/Users/me/my%20photos/%231%20pick.jpg');
    });

    it('handles Windows paths', () => {
        expect(getFileUrl('C:\\Users\\me\\pic.jpg')).toBe('media://local/C%3A/Users/me/pic.jpg');
    });

    it('round-trips through URL parsing without host-swallowing', () => {
        const url = new URL(getFileUrl('/Users/me/pic.jpg'));
        expect(url.host).toBe('local');
        expect(decodeURIComponent(url.pathname)).toBe('/Users/me/pic.jpg');
    });
});

describe('a file edited while the app is open', () => {
    it('gets another address, and main still finds the same file and size in it', () => {
        const before = [getFileUrl('/v/a.jpg'), getDisplayUrl('/v/a.jpg', 256), getUpscaledUrl('/v/a.jpg', 2560), getDisplayUrl('/v/a.gif', 256)];
        setMediaVersion('/v/a.jpg', '10:20');
        setMediaVersion('/v/a.gif', '10:20');
        const after = [getFileUrl('/v/a.jpg'), getDisplayUrl('/v/a.jpg', 256), getUpscaledUrl('/v/a.jpg', 2560), getDisplayUrl('/v/a.gif', 256)];
        after.forEach((url, i) => {
            const [was, is] = [new URL(before[i]), new URL(url)];
            expect(is.searchParams.get('v')).toBe('10:20');
            is.searchParams.delete('v');
            expect(is.pathname).toBe(was.pathname);
            expect([...is.searchParams]).toEqual([...was.searchParams]);
        });
        expect(getFileUrl('/v/b.jpg')).toBe('media://local/v/b.jpg');
    });
});

describe('slideDisplayDim', () => {
    // The whole point: a 1080p photo frame paints a quarter of the pixels a
    // fixed 4096 used to cost, in the bitmap and again in the GPU texture.
    it('sizes a 1080p frame to its own panel, not to 4096', () => {
        expect(slideDisplayDim(1920, 1080, 1)).toBe(2048);
    });

    it('accounts for device pixel ratio', () => {
        expect(slideDisplayDim(1200, 800, 2)).toBe(2560);
        expect(slideDisplayDim(1200, 800, 1)).toBe(1536);
    });

    it('uses the longest side, since the photo is letterboxed', () => {
        expect(slideDisplayDim(800, 1600, 1)).toBe(2048); // 1024 if it only looked at width
    });

    it('never asks for more than the pipeline will produce', () => {
        expect(slideDisplayDim(6016, 3384, 2)).toBe(MAX_SLIDE_DIM);
    });

    it('keeps a floor, so a tiny window still has something to zoom into', () => {
        expect(slideDisplayDim(320, 240, 1)).toBe(1024);
    });

    // Buckets are what keep a drag-resize from re-deriving on every frame,
    // and what keep the disk cache from holding one entry per window width.
    it('buckets nearby sizes to the same variant', () => {
        expect(slideDisplayDim(1201, 800, 2)).toBe(slideDisplayDim(1270, 800, 2));
    });

    it('rounds up, never down, so a variant is never upscaled', () => {
        expect(slideDisplayDim(1537, 100, 1)).toBeGreaterThanOrEqual(1537);
    });
});

describe('slideDisplayBox', () => {
    it('is the window in device pixels, each side bucketed', () => {
        // The user's screen, fullscreen: 1470x956 points at 2x.
        expect(slideDisplayBox(1470, 956, 2)).toEqual({ w: 3072, h: 2048 });
        expect(slideDisplayBox(1200, 800, 2)).toEqual({ w: 2560, h: 2048 });
    });

    it('keeps a portrait window portrait', () => {
        expect(slideDisplayBox(800, 1600, 1)).toEqual({ w: 1024, h: 2048 });
    });

    it('keeps the floor on the longest side', () => {
        expect(slideDisplayBox(320, 240, 1)).toEqual({ w: 1024, h: 512 });
    });

    it('agrees with slideDisplayDim, so ?w= means what it always did', () => {
        for (const [w, h, d] of [[1920, 1080, 1], [1200, 800, 2], [800, 1600, 1], [6016, 3384, 2], [320, 240, 1]]) {
            const box = slideDisplayBox(w, h, d);
            expect(Math.max(box.w, box.h)).toBe(slideDisplayDim(w, h, d));
        }
    });
});

describe('thumbDisplayDim', () => {
    it('sizes a thumbnail to its cell', () => {
        expect(thumbDisplayDim(180, 2)).toBe(384);
        expect(thumbDisplayDim(180, 1)).toBe(256);
    });

    it('caps at the largest thumbnail the grid ever needs', () => {
        expect(thumbDisplayDim(900, 2)).toBe(512);
    });

    it('buckets, so widening the window does not re-derive every tile', () => {
        expect(thumbDisplayDim(150, 2)).toBe(thumbDisplayDim(192, 2));
    });
});

describe('getDisplayUrl', () => {
    it('asks for the variant it is given', () => {
        expect(getDisplayUrl('/lib/a.jpg', 2048)).toBe('media://local/lib/a.jpg?w=2048');
    });

    it('sends a slide box as its longest side plus the box', () => {
        expect(getDisplayUrl('/lib/a.jpg', { w: 3072, h: 2048 })).toBe('media://local/lib/a.jpg?w=3072&box=3072x2048');
        expect(getDisplayUrl('/lib/a.mp4', { w: 3072, h: 2048 })).toBe('media://local/lib/a.mp4');
    });

    // Resizing a GIF would drop the animation; a video has no variant at all.
    it('leaves animated and non-image files alone', () => {
        expect(getDisplayUrl('/lib/a.gif', 2048)).toBe('media://local/lib/a.gif');
        expect(getDisplayUrl('/lib/a.mp4', 2048)).toBe('media://local/lib/a.mp4');
    });
});
