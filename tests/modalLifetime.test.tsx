// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DedupeModal } from '../src/components/DedupeModal';
import { GridView } from '../src/components/GridView';
import { LibraryHealthModal } from '../src/components/LibraryHealthModal';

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
