// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { failureAction, useLibraryOutage, type Availability } from '../src/hooks/useLibraryOutage';

let answer: Availability;
let asked: string[];

beforeEach(() => {
    vi.useFakeTimers();
    answer = 'present';
    asked = [];
    (globalThis as any).window.api = {
        fileAvailability: vi.fn(async (p: string) => { asked.push(p); return answer; }),
    };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const mount = () => {
    const recovered = vi.fn();
    const hook = renderHook(() => useLibraryOutage(recovered, 2000));
    return { hook, recovered };
};

describe('failureAction', () => {
    it('waits only for a library that cannot be reached', () => {
        expect(failureAction('present')).toBe('skip');
        expect(failureAction('missing')).toBe('skip');
        expect(failureAction('unavailable')).toBe('wait');
    });
});

describe('useLibraryOutage', () => {
    it('a corrupt or deleted file is skipped, as before, and the show is not held', async () => {
        const { hook } = mount();
        for (const a of ['present', 'missing'] as const) {
            answer = a;
            let action;
            await act(async () => { action = await hook.result.current.diagnose('/lib/a.jpg'); });
            expect(action).toBe('skip');
        }
        expect(hook.result.current.waiting).toBe(false);
    });

    it('an unreachable library holds the show, and further failures wait without asking', async () => {
        const { hook } = mount();
        answer = 'unavailable';
        let first, second;
        await act(async () => { first = await hook.result.current.diagnose('/Volumes/D/a.jpg'); });
        expect(first).toBe('wait');
        expect(hook.result.current.waiting).toBe(true);
        await act(async () => { second = await hook.result.current.diagnose('/Volumes/D/b.jpg'); });
        expect(second).toBe('wait');
        expect(asked).toEqual(['/Volumes/D/a.jpg']);
    });

    it('two failures in the same frame both wait', async () => {
        const { hook } = mount();
        answer = 'unavailable';
        let both: string[] = [];
        await act(async () => {
            both = await Promise.all([hook.result.current.diagnose('/V/a.jpg'), hook.result.current.diagnose('/V/b.mp4')]);
        });
        expect(both).toEqual(['wait', 'wait']);
    });

    it('keeps asking until the library answers, then recovers once', async () => {
        const { hook, recovered } = mount();
        answer = 'unavailable';
        await act(async () => { await hook.result.current.diagnose('/V/a.jpg'); });
        await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
        expect(recovered).not.toHaveBeenCalled();
        expect(hook.result.current.waiting).toBe(true);
        expect(asked.length).toBe(4); // the first question and three polls

        answer = 'present';
        await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
        expect(recovered).toHaveBeenCalledTimes(1);
        expect(hook.result.current.waiting).toBe(false);
        await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
        expect(recovered).toHaveBeenCalledTimes(1);
        expect(asked.length).toBe(5); // polling stopped
    });

    it('a library back without that one file still ends the wait', async () => {
        const { hook, recovered } = mount();
        answer = 'unavailable';
        await act(async () => { await hook.result.current.diagnose('/V/a.jpg'); });
        answer = 'missing';
        await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
        expect(recovered).toHaveBeenCalledTimes(1);
    });

    it('clear stops waiting without claiming a recovery', async () => {
        const { hook, recovered } = mount();
        answer = 'unavailable';
        await act(async () => { await hook.result.current.diagnose('/V/a.jpg'); });
        act(() => hook.result.current.clear());
        expect(hook.result.current.waiting).toBe(false);
        await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
        expect(recovered).not.toHaveBeenCalled();
        expect(asked.length).toBe(1);
    });

    it('if main cannot be asked, the old behaviour stands: skip', async () => {
        (window.api.fileAvailability as any).mockRejectedValueOnce(new Error('no handler'));
        const { hook } = mount();
        let action;
        await act(async () => { action = await hook.result.current.diagnose('/lib/a.jpg'); });
        expect(action).toBe('skip');
        expect(hook.result.current.waiting).toBe(false);
    });

    it('keeps its identity while nothing changes', async () => {
        const { hook } = mount();
        const before = hook.result.current;
        hook.rerender();
        expect(hook.result.current).toBe(before);
    });
});

describe('App wiring (reads source)', () => {
    const app = fs.readFileSync(path.join(__dirname, '../src/App.tsx'), 'utf8');
    const body = (name: string) => {
        const start = app.indexOf(`const ${name} = useCallback(`);
        expect(start, name).toBeGreaterThan(-1);
        return app.slice(start, app.indexOf('}, [', start));
    };

    it('a failed photo is diagnosed before it is removed from the show', () => {
        const handler = body('handleImageError');
        expect(handler.indexOf('diagnoseFailure(')).toBeGreaterThan(-1);
        expect(handler.indexOf('diagnoseFailure(')).toBeLessThan(handler.indexOf('removeFromView('));
    });

    it('a failed or stalled video is diagnosed before it is skipped', () => {
        const error = body('handleVideoError');
        expect(error.indexOf('diagnoseFailure(')).toBeGreaterThan(-1);
        expect(error.indexOf('diagnoseFailure(')).toBeLessThan(error.indexOf("nextFrom('video-error')"));
        expect(body('handleStalledVideo')).toContain('diagnoseFailure(');
    });

    it('playback does not advance while the library is away', () => {
        expect(app).toMatch(/useSlideshowPlayback\(\{[\s\S]{0,200}isPlaying: isPlaying && !outage\.waiting/);
    });

    it('removeFromView has no other caller that skips a failed slide', () => {
        // The other callers remove files the app itself deleted or moved.
        expect(app.match(/can't be displayed/g)?.length).toBe(1);
    });
});
