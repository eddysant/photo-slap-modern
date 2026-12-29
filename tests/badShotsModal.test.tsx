// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BadShotsModal, PAGE_SIZE } from '../src/components/BadShotsModal';
import { UNDO_WINDOW_MS } from '../src/hooks/usePendingDeletes';
import type { Quality } from '../src/quality';

let quality: Record<string, Quality | null>;
let disk: Record<string, string>;
let notes: Record<string, Record<string, unknown>>;
let trashed: string[];
let refuse: Record<string, string>;
let workers: { terminated: boolean }[];
let slow = 0;

class FakeWorker {
    terminated = false;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror = null;
    constructor() { workers.push(this); }
    postMessage({ id, url }: { id: number; url: string }) {
        const path = decodeURIComponent(/local(\/[^?]+)/.exec(url)![1]);
        setTimeout(() => { if (!this.terminated) this.onmessage?.({ data: { id, quality: quality[path] } }); }, slow);
    }
    terminate() { this.terminated = true; }
}

const pass = (ms = 50) => act(() => vi.advanceTimersByTimeAsync(ms));
const key = (k: string, more = {}) => act(async () => { fireEvent.keyDown(document.body, { key: k, ...more }); await vi.advanceTimersByTimeAsync(10); });
const tiles = () => [...document.querySelectorAll('.shot-tile')].map(t => (t as HTMLElement).title);
const tile = (path: string) => document.querySelector(`.shot-tile[title="${path}"]`)!;
const onFilesDeleted = vi.fn();
const roots = ['/lib'];
const open = async (isOpen = true) => {
    const view = render(<BadShotsModal isOpen={isOpen} roots={roots} onClose={() => view.rerender(<BadShotsModal isOpen={false} roots={roots} onClose={() => {}} onFilesDeleted={onFilesDeleted} />)} onFilesDeleted={onFilesDeleted} />);
    await pass();
    return view;
};

const BLURRY = (n: number): Quality => [90 - n, 200, 60];

beforeEach(() => {
    vi.useFakeTimers();
    onFilesDeleted.mockClear();
    vi.spyOn(console, 'error');
    workers = []; trashed = []; refuse = {}; slow = 0;
    notes = { quality: {}, kept: {} };
    quality = { '/lib/b1.jpg': BLURRY(1), '/lib/b2.jpg': BLURRY(2), '/lib/b3.jpg': BLURRY(3), '/lib/fine.jpg': [15, 220, 60], '/lib/black.jpg': [null, 1, 0], '/lib/broken.jpg': null };
    disk = Object.fromEntries([...Object.keys(quality), '/lib/Screenshot 1.png', '/lib/a.gif'].map(p => [p, '10:1']));
    vi.stubGlobal('Worker', FakeWorker);
    (globalThis as any).window.api = {
        scanDedupeFiles: async () => Object.keys(disk),
        getFileDimensions: async () => ({}),
        getFileInfo: async (paths: string[]) => Object.fromEntries(paths.map(p => [p, { size: 1000, mtimeMs: 1 }])),
        getPhotoNotes: async (kind: string, paths: string[]) => ({
            known: Object.fromEntries(paths.filter(p => p in disk && p in notes[kind]).map(p => [p, notes[kind][p]])),
            stamps: Object.fromEntries(paths.filter(p => p in disk).map(p => [p, disk[p]])),
        }),
        putPhotoNotes: async (kind: string, entries: any[]) => { for (const e of entries) notes[kind][e.path] = e.value; return entries.length; },
        fileAvailability: async () => 'present',
        deleteFile: async (path: string) => {
            if (refuse[path]) return { ok: false, reason: refuse[path] };
            trashed.push(path); delete disk[path];
            return { ok: true };
        },
    };
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the bad shots window', () => {
    it('does nothing while it is closed', async () => {
        await open(false);
        expect(workers).toHaveLength(0);
    });

    it('shows each kind, worst first, with nothing marked', async () => {
        await open();
        expect(tiles()).toEqual(['/lib/b1.jpg', '/lib/b2.jpg', '/lib/b3.jpg']);
        expect(document.querySelectorAll('.marked')).toHaveLength(0);
        expect(screen.getByText(/KEEP THESE 3/)).toBeTruthy();
        expect(screen.getByText('Too dark (1)')).toBeTruthy();
        expect(screen.getByText('Screenshots (1)')).toBeTruthy();
        expect(workers.map(w => w.terminated)).toEqual([true]);
    });

    it('trashes what was marked once the undo window is over, and remembers the rest as kept', async () => {
        await open();
        fireEvent.click(tile('/lib/b2.jpg'));
        await key('Enter');
        expect(tiles()).toEqual(['/lib/black.jpg']);
        await pass(UNDO_WINDOW_MS - 500);
        expect(trashed).toEqual([]);
        expect(notes.kept).toEqual({});
        await pass(1000);
        expect(trashed).toEqual(['/lib/b2.jpg']);
        expect(onFilesDeleted.mock.calls).toEqual([[['/lib/b2.jpg']]]);
        expect(notes.kept).toEqual({ '/lib/b1.jpg': true, '/lib/b3.jpg': true });

        cleanup();
        await open();
        expect(screen.queryByText('Blurry (0)')).toBeTruthy();
        expect(screen.getByText(/2 photos you've kept/)).toBeTruthy();
        await act(async () => { fireEvent.click(screen.getByText('Show again')); await vi.advanceTimersByTimeAsync(50); });
        expect(tiles()).toEqual(['/lib/b1.jpg', '/lib/b3.jpg']);
    });

    it('takes a page back, marks and all, with nothing trashed or remembered', async () => {
        await open();
        fireEvent.click(tile('/lib/b1.jpg'));
        await key('Enter');
        await key('z', { metaKey: true });
        await pass(UNDO_WINDOW_MS * 2);
        expect(tiles()).toHaveLength(3);
        expect(tile('/lib/b1.jpg').className).toContain('marked');
        expect(trashed).toEqual([]);
        expect(notes.kept).toEqual({});
    });

    it('leaves alone a photo edited since, and says which the Trash refused', async () => {
        refuse['/lib/b3.jpg'] = 'it is locked';
        await open();
        await key('a');
        expect(document.querySelectorAll('.marked')).toHaveLength(3);
        disk['/lib/b1.jpg'] = '11:2';
        await key('Enter');
        await pass(UNDO_WINDOW_MS + 100);
        expect(trashed).toEqual(['/lib/b2.jpg']);
        expect(screen.getByText(/b3.jpg could not be moved to the Trash — it is locked/)).toBeTruthy();
        expect(screen.getByText(/1 photo left alone/)).toBeTruthy();
    });

    it('keeps every page while the one before is still being trashed', async () => {
        quality = Object.fromEntries(Array.from({ length: PAGE_SIZE * 3 }, (_, i) => [`/lib/n${String(i).padStart(3, '0')}.jpg`, BLURRY(i / 3)]));
        disk = Object.fromEntries(Object.keys(quality).map(p => [p, '10:1']));
        await open();
        const { deleteFile } = window.api;
        window.api.deleteFile = async path => { await new Promise(resolve => setTimeout(resolve, 20)); return deleteFile(path); };
        for (let i = 0; i < 3; i++) { await key('a'); await key('Enter'); }
        const isLeft = new Set(tiles());
        await pass(UNDO_WINDOW_MS * 2);
        expect(trashed.sort()).toEqual(Object.keys(quality).filter(p => !isLeft.has(p)));
        expect(trashed.length).toBeGreaterThanOrEqual(PAGE_SIZE * 2);
    });

    it('stopped, shows what it has and what is left is looked at next time', async () => {
        slow = 1000;
        await open();
        await pass(1000);
        await act(async () => { fireEvent.click(screen.getByText(/Stop and show/)); await vi.advanceTimersByTimeAsync(1100); });
        const seen = Object.keys(notes.quality).length;
        expect(seen).toBeGreaterThanOrEqual(3);
        expect(tiles().length + 1).toBeGreaterThan(1);
        expect(screen.getByText(/Stopped after/)).toBeTruthy();
    });

    it('keeps every key from the slide behind it, and trashes at once when it is closed', async () => {
        const behind = vi.fn();
        window.addEventListener('keydown', behind);
        await open();
        for (const k of ['Backspace', '1', 'x', 'ArrowRight', ' ', 'Escape']) await key(k);
        expect(document.querySelector('.dedupe-preview')).toBeNull();
        expect(tiles()).toHaveLength(3);
        fireEvent.click(tile('/lib/b1.jpg'));
        await key('Enter');
        await key('Escape');
        await pass(10);
        expect(document.querySelector('.dedupe-modal')).toBeNull();
        expect(trashed).toEqual(['/lib/b1.jpg']);
        expect(behind).not.toHaveBeenCalled();
        window.removeEventListener('keydown', behind);
    });

    it('stops looking when it is closed', async () => {
        slow = 1000;
        await open();
        await key('Escape');
        await pass(5000);
        expect(workers.every(w => w.terminated)).toBe(true);
        expect(Object.keys(notes.quality).length).toBeLessThan(6);
    });
});
