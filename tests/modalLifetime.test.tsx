// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DedupeModal } from '../src/components/DedupeModal';
import { GridView } from '../src/components/GridView';
import { LibraryHealthModal } from '../src/components/LibraryHealthModal';
import type { DedupeSession } from '../src/dedupeSession';

/**
 * What the windows do around their edges: closed with work still running, or
 * holding a trash until its undo window ends. None of it is reachable from the
 * pure modules, and all of it went wrong only there.
 */
const settle = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
const stat = (size: number) => ({ size, mtimeMs: 1 });

let api: Record<string, ReturnType<typeof vi.fn>>;
beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() { } disconnect() { } });
    Element.prototype.scrollIntoView = () => { };
    api = {
        getStore: vi.fn(async () => undefined),
        setStore: vi.fn(async () => { }),
        getFileInfo: vi.fn(async (paths: string[]) => Object.fromEntries(paths.map(p => [p, stat(10)]))),
        getFileDimensions: vi.fn(async (paths: string[]) => Object.fromEntries(paths.map(p => [p, { w: 10, h: 10 }]))),
        deleteFile: vi.fn(async () => ({ ok: true })),
        getDates: vi.fn(async () => ({})),
        getDedupeSession: vi.fn(async () => null),
        openDedupeSession: vi.fn(async () => { }),
        putDedupeSession: vi.fn(async () => { }),
        folderStates: vi.fn(async (dirs: string[]) => Object.fromEntries(dirs.map(d => [d, 'present']))),
        onHealthProgress: vi.fn(() => () => { }),
        cancelLibraryHealth: vi.fn(async () => { }),
    };
    (window as unknown as { api: unknown }).api = api;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('the duplicate finder', () => {
    const roots = ['/lib'];
    const pair = [{ hash: 'x', files: ['/lib/a.jpg', '/lib/b.jpg'] }];
    const props = { onClose: () => { }, rootPaths: roots, onFilesDeleted: () => { } };
    const startExact = async () => {
        fireEvent.change(document.querySelector('.dedupe-modal input[type=range], input[type=range]')!, { target: { value: '0' } });
        fireEvent.click(screen.getByRole('button', { name: /start scan|scan/i }));
        await settle();
    };

    it('ignores a scan that finishes after the window was closed and opened again', async () => {
        let finish: (g: unknown) => void = () => { };
        api.scanDedupeExact = vi.fn(() => new Promise(r => { finish = r; }));
        const { rerender } = render(<DedupeModal isOpen {...props} />);
        await settle();
        const intro = document.body.textContent;
        await startExact();
        expect(api.scanDedupeExact).toHaveBeenCalled();
        rerender(<DedupeModal isOpen={false} {...props} />);
        rerender(<DedupeModal isOpen {...props} />);
        await settle();
        await act(async () => { finish(pair); });
        await settle();
        expect(api.getFileInfo).not.toHaveBeenCalled();
        expect(screen.queryByText(/review one by one/i)).toBeNull();
        expect(document.body.textContent?.slice(0, 20)).toBe(intro?.slice(0, 20));
    });

    /**
     * Applied, then held for the undo window. Whatever happened to the kept
     * photo meanwhile, this trashed the other — the last copy, if it had gone.
     */
    it.each([
        ['has gone', {}, 0],
        ['has changed', { '/lib/a.jpg': stat(99) }, 0],
        ['is as it was', { '/lib/a.jpg': stat(10) }, 1],
    ])('one group at a time: when the kept photo %s', async (_what, kept, trashed) => {
        api.scanDedupeExact = vi.fn(async () => pair);
        const { rerender } = render(<DedupeModal isOpen {...props} />);
        await settle();
        await startExact();
        fireEvent.click(screen.getByText(/review one by one/i));
        await settle();
        fireEvent.keyDown(document.body, { key: 'Enter' });
        await settle();
        expect(api.deleteFile).not.toHaveBeenCalled();
        api.getFileInfo.mockResolvedValue({ '/lib/b.jpg': stat(10), ...kept });
        rerender(<DedupeModal isOpen={false} {...props} />); // closing is not an undo
        await settle();
        expect(api.deleteFile.mock.calls.map(c => c[0])).toEqual(trashed ? ['/lib/b.jpg'] : []);
    });

    describe('a review put down half-way', () => {
        /** Twenty pairs: three pages of eight, eight and four. */
        const files = Array.from({ length: 20 }, (_, i) => [`/lib/${i}-a.jpg`, `/lib/${i}-b.jpg`]);
        const saved = (more: Partial<DedupeSession> = {}): DedupeSession => ({
            version: 1, savedAt: 5, roots: ['/lib'], strictness: 2, step: 'bulk', type: 'similar', total: 24, groups: files,
            stats: Object.fromEntries(files.flat().map(f => [f, stat(10)])), rows: [], preferFolder: null, freedBytes: 0, trashedCount: 4, ...more,
        });
        const open = async (session: DedupeSession | null) => {
            api.getDedupeSession.mockResolvedValue(session);
            const view = render(<DedupeModal isOpen {...props} />);
            await settle();
            return view;
        };
        const carryOn = async () => {
            fireEvent.click(screen.getByRole('button', { name: /continue last review/i }));
            await settle();
        };
        const kept = () => [...document.querySelectorAll('.bulk-tile.kept')].map(t => t.getAttribute('title'));
        const lastPut = () => api.putDedupeSession.mock.calls[api.putDedupeSession.mock.calls.length - 1]?.[0] as DedupeSession | null | undefined;
        const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

        it('is not offered when there is none', async () => {
            await open(null);
            expect(screen.queryByText(/continue last review/i)).toBeNull();
        });

        it('comes back at its page, with its picks', async () => {
            await open(saved({ rows: [
                { files: files[0], keep: [files[0][1]], mode: 'pick' },
                { files: files[1], keep: files[1], mode: 'pick' },
            ] }));
            expect(document.body.textContent).toContain('20 of 24 groups left in lib');
            await carryOn();
            expect(api.openDedupeSession).toHaveBeenCalled(); // or the photos could not be shown
            expect(document.querySelector('.progress-indicator')!.textContent).toContain('Groups 5–12 of 24');
            expect(kept().slice(0, 4)).toEqual([files[0][1], ...files[1], files[2][0]]);
        });

        it('waits for a drive that is not connected, and gives nothing up', async () => {
            api.folderStates.mockResolvedValue({ '/lib': 'unavailable' });
            await open(saved());
            await carryOn();
            expect(screen.getByRole('alert').textContent).toMatch(/isn't connected/);
            expect(api.getFileInfo).not.toHaveBeenCalled();
            expect(api.putDedupeSession).not.toHaveBeenCalled();
            expect(screen.getByRole('button', { name: /continue last review/i })).toBeTruthy();
        });

        it('is forgotten when nothing of it is left, or when it is discarded', async () => {
            api.getFileInfo.mockResolvedValue({});
            const { unmount } = await open(saved());
            await carryOn();
            expect(document.body.textContent).toContain('Nothing is left of that review');
            expect(api.putDedupeSession.mock.calls).toEqual([[null]]);
            unmount();
            await open(saved());
            fireEvent.click(screen.getByRole('button', { name: /discard/i }));
            expect(api.putDedupeSession.mock.calls).toEqual([[null], [null]]);
            expect(screen.queryByText(/continue last review/i)).toBeNull();
        });

        it('is saved as it goes: the picks, then only what is left, then nothing', async () => {
            vi.useFakeTimers();
            await open(saved({ total: 20 }));
            await carryOn();
            fireEvent.click(document.querySelectorAll('.bulk-tile')[1]); // keep both of the first pair
            await later(1100);
            expect(lastPut()!.groups).toHaveLength(20);
            expect(lastPut()!.rows[0]).toEqual({ files: files[0], keep: files[0], mode: 'pick' });

            // Applied: still at that page while it could be undone, and past it once it cannot.
            fireEvent.keyDown(document.body, { key: 'Enter' });
            await later(1500);
            expect(document.querySelector('.progress-indicator')!.textContent).toContain('Groups 9–16 of 20');
            expect(api.deleteFile).not.toHaveBeenCalled();
            expect(lastPut()!.groups).toHaveLength(20);
            expect(lastPut()!.rows[0].keep).toEqual(files[0]);
            await later(6500);
            await later(1500);
            expect(api.deleteFile).toHaveBeenCalledTimes(7);
            expect(lastPut()!.groups).toEqual(files.slice(8));
            expect(lastPut()!.total).toBe(20);
            expect(lastPut()!.trashedCount).toBe(11);

            for (let page = 0; page < 2; page++) {
                fireEvent.keyDown(document.body, { key: 'Enter' });
                await later(1500);
            }
            expect(lastPut()).not.toBeNull(); // the last page could still be undone
            await later(8000);
            expect(lastPut()).toBeNull();
        });

        describe('and its match slider', () => {
            // /lib/a, b and c are the same photo; d is a crop of c's, and e and f are only alike.
            const all = ['a', 'b', 'c', 'd', 'e', 'f'].map(n => `/lib/${n}.jpg`);
            const [a, b, c, d, e, f] = all;
            const similar = (more: Partial<DedupeSession> = {}) => saved({
                total: 1, trashedCount: 0, strictness: 2, groups: [[a, b, c, d]], stats: Object.fromEntries(all.map(p => [p, stat(10)])),
                matches: { files: all, links: [[0, 1, 10], [1, 2, 10], [2, 3, 17], [4, 5, 28]], loosest: 3 }, ...more,
            });
            const groups = () => [...document.querySelectorAll('.bulk-row')].map(r => [...r.querySelectorAll('.bulk-tile')].map(t => t.getAttribute('title')));
            const slide = async (level: number, wait = 400) => {
                fireEvent.change(document.querySelector('.bulk-level input[type=range]')!, { target: { value: String(level) } });
                await later(wait);
            };
            const begin = async (more: Partial<DedupeSession> = {}) => {
                vi.useFakeTimers();
                await open(similar(more));
                await carryOn();
            };

            it('makes the groups of wherever it is put, without a scan', async () => {
                await begin();
                expect(groups()).toEqual([[a, b, c, d]]);
                await slide(1.3);
                expect(groups()).toEqual([[a, b, c]]);
                await slide(2.8);
                expect(groups()).toEqual([[a, b, c, d], [e, f]]);
                expect(document.querySelector('.progress-indicator')!.textContent).toContain('Groups 1–2 of 2');
                await later(1100);
                expect(lastPut()).toMatchObject({ strictness: 2.8, total: 2, groups: [[a, b, c, d], [e, f]] });
                expect(lastPut()!.matches!.links).toHaveLength(4);
            });

            it('keeps the picks made on a group that stays as it was', async () => {
                await begin({ strictness: 2.8, total: 2, groups: [[a, b, c, d], [e, f]] });
                fireEvent.click(document.querySelectorAll('.bulk-tile')[5]); // f too
                await slide(3);
                expect(kept()).toEqual([a, e, f]);
                await slide(2);
                expect(groups()).toEqual([[a, b, c, d]]);
            });

            it('trashes the page still waiting, and shows nothing again that was trashed or answered', async () => {
                const many = Array.from({ length: 9 }, (_, i) => [`/lib/${i}-a.jpg`, `/lib/${i}-b.jpg`]);
                const names = many.flat();
                await begin({
                    strictness: 2, total: 9, groups: many, stats: Object.fromEntries(names.map(p => [p, stat(10)])),
                    matches: { files: names, links: many.map((_, i) => [i * 2, i * 2 + 1, i === 8 ? 20 : 10]), loosest: 4 },
                });
                const trashed = new Set<string>();
                api.deleteFile.mockImplementation(async (path: string) => { trashed.add(path); return { ok: true }; });
                api.getFileInfo.mockImplementation(async (paths: string[]) => Object.fromEntries(paths.filter(p => !trashed.has(p)).map(p => [p, stat(10)])));
                fireEvent.keyDown(document.body, { key: 'k' }); // the first pair are both staying
                fireEvent.keyDown(document.body, { key: 'Enter' });
                await later(100);
                expect(trashed.size).toBe(0);
                await slide(3, 1500);
                expect([...trashed]).toEqual(many.slice(1, 8).map(pair => pair[1]));
                expect(groups()).toEqual([many[8]]);
                await slide(1);
                expect(groups()).toEqual([]);
                expect(document.body.textContent).toContain('Nothing left to review at this level');
                fireEvent.keyDown(document.body, { key: 'Enter' }); // nothing to apply
                await later(1100);
                expect(document.querySelector('.step-bulk')).not.toBeNull();
                expect(lastPut()!.groups).toEqual([many[8]]); // the last thing there was to come back to
                await slide(2);
                expect(groups()).toEqual([many[8]]);
            });

            it('leaves the page alone when the drive does not answer', async () => {
                await begin();
                api.getFileInfo.mockResolvedValue({});
                await slide(1);
                expect(groups()).toEqual([[a, b, c, d]]);
                expect((document.querySelector('.bulk-level input') as HTMLInputElement).value).toBe('2'); // where the page still is
                expect((document.querySelector('.bulk-apply') as HTMLButtonElement).disabled).toBe(false);
            });

            it('offers another scan past where the last one looked', async () => {
                await begin();
                const again = () => screen.queryByRole('button', { name: /compare again/i });
                expect(again()).toBeNull();
                await slide(3.1);
                expect(groups()).toEqual([[a, b, c, d]]);
                expect(again()).not.toBeNull();
                api.scanDedupeFiles = vi.fn(() => new Promise(() => { }));
                fireEvent.click(again()!);
                await settle();
                expect(api.scanDedupeFiles).toHaveBeenCalledWith(['/lib'], 'images');
                await later(1100);
                expect(lastPut()).not.toBeNull(); // the review is not given up for a scan that may be closed
            });

            it('is not there for a review saved without it, or an exact one', async () => {
                await open(saved());
                await carryOn();
                expect(document.querySelector('.bulk-row')).not.toBeNull();
                expect(document.querySelector('.bulk-level')).toBeNull();
            });
        });

        it('is saved when the window is taken away, and not some time after', async () => {
            vi.useFakeTimers();
            const { unmount } = await open(saved());
            await carryOn();
            unmount();
            expect(api.putDedupeSession).toHaveBeenCalledTimes(1);
            await later(5000);
            expect(api.putDedupeSession).toHaveBeenCalledTimes(1);
        });

        it('is saved on the way out, without waiting', async () => {
            await open(saved());
            await carryOn();
            const before = api.putDedupeSession.mock.calls.length;
            window.dispatchEvent(new Event('beforeunload'));
            expect(api.putDedupeSession.mock.calls.length).toBe(before + 1);
            expect(lastPut()!.groups).toHaveLength(20);
        });

        it('keeps the picks when it is quit again before the page has loaded', async () => {
            const rows: DedupeSession['rows'] = [{ files: files[0], keep: [files[0][1]], mode: 'pick' }];
            api.getFileDimensions = vi.fn(() => new Promise(() => { })); // a slow drive
            await open(saved({ rows }));
            await carryOn();
            window.dispatchEvent(new Event('beforeunload'));
            expect(lastPut()!.rows).toEqual(rows);
        });

        it('taken one group at a time, comes back to the group and its picks', async () => {
            vi.useFakeTimers();
            await open(saved({ step: 'review', rows: [{ files: files[0], keep: files[0], mode: 'pick' }] }));
            await carryOn();
            expect(document.querySelector('.progress-indicator')!.textContent).toContain('Group 5 / 24');
            expect(document.querySelectorAll('.dedupe-tile.kept')).toHaveLength(2);
            fireEvent.keyDown(document.body, { key: 's' });
            await later(1100);
            expect(lastPut()!.groups[0]).toEqual(files[1]);
            expect(lastPut()!.step).toBe('review');
        });

        it('a scan that finds nothing leaves the last review where it was', async () => {
            vi.useFakeTimers();
            await open(saved());
            api.scanDedupeExact = vi.fn(async () => []);
            await startExact();
            await later(5000);
            expect(api.putDedupeSession).not.toHaveBeenCalled();
        });
    });
});

describe('the health panel', () => {
    const props = {
        roots: ['/lib'], onClose: () => { }, onReport: () => { }, onFilesMoved: () => { },
        onMetadataRemoved: () => { }, onFilesRestored: () => { },
    };

    it('stops the scan it was running when it closes', async () => {
        api.scanLibraryHealth = vi.fn(() => new Promise(() => { }));
        const { rerender } = render(<LibraryHealthModal isOpen {...props} />);
        await settle();
        expect(api.cancelLibraryHealth).not.toHaveBeenCalled();
        rerender(<LibraryHealthModal isOpen={false} {...props} />);
        expect(api.cancelLibraryHealth).toHaveBeenCalledTimes(1);
    });

    it('and cancels nothing once it has finished', async () => {
        api.scanLibraryHealth = vi.fn(async () => { throw new Error('done with'); });
        const { rerender } = render(<LibraryHealthModal isOpen {...props} />);
        await settle();
        rerender(<LibraryHealthModal isOpen={false} {...props} />);
        expect(api.cancelLibraryHealth).not.toHaveBeenCalled();
    });
});

describe('Enter in the grid', () => {
    const files = ['a.jpg', 'b.jpg'].map(name => ({ name, path: `/lib/${name}`, type: 'image' as const }));
    const grid = (onSelect: () => void) => render(<GridView {...({
        files, currentIndex: 0, favorites: new Set(), fileTags: {}, tagNames: [], ratings: {},
        cullingDecisions: {}, healthIssues: new Map(), quickMoveFolders: ['', '', ''], onSelect, onClose: () => { },
    } as unknown as Parameters<typeof GridView>[0])} />);

    it('opens the highlighted photo', async () => {
        const onSelect = vi.fn();
        grid(onSelect);
        await settle();
        fireEvent.keyDown(document.body, { key: 'Enter' });
        expect(onSelect).toHaveBeenCalledTimes(1);
    });

    it('is left to a toolbar button that has the focus', async () => {
        const onSelect = vi.fn();
        grid(onSelect);
        await settle();
        const button = document.querySelector('button.grid-chip')!;
        expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true); // not prevented: the browser presses it
        expect(onSelect).not.toHaveBeenCalled();
    });
});
