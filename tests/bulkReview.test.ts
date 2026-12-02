import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
    initialRow, toggleInRow, setRowMode, rowDecision, pageTotals, confirmTrash,
    pageCount, pageSlice, BULK_PAGE_SIZE, type BulkRow,
} from '../src/bulkReview';

const st = (size: number, mtimeMs = 1) => ({ size, mtimeMs });
const kept = (row: BulkRow) => [...row.keep].sort();

describe('paging', () => {
    it('counts pages, and an empty review is still one page', () => {
        expect(pageCount(0)).toBe(1);
        expect(pageCount(BULK_PAGE_SIZE)).toBe(1);
        expect(pageCount(BULK_PAGE_SIZE + 1)).toBe(2);
    });

    it('slices a page', () => {
        expect(pageSlice([1, 2, 3, 4, 5], 1, 2)).toEqual([3, 4]);
        expect(pageSlice([1, 2, 3, 4, 5], 2, 2)).toEqual([5]);
    });
});

describe('a row', () => {
    const files = ['/a', '/b', '/c'];

    it('starts with the pre-pick kept and the rest going', () => {
        const row = initialRow(files, '/b');
        expect(kept(row)).toEqual(['/b']);
        expect(rowDecision(row)).toEqual({ kind: 'trash', keep: ['/b'], trash: ['/a', '/c'] });
    });

    it('falls back to the first photo when nothing could be picked', () => {
        expect(kept(initialRow(files, null))).toEqual(['/a']);
    });

    it('toggles a photo between kept and going', () => {
        let row = initialRow(files, '/a');
        row = toggleInRow(row, '/c');
        expect(kept(row)).toEqual(['/a', '/c']);
        row = toggleInRow(row, '/a');
        expect(kept(row)).toEqual(['/c']);
    });

    it('never lets the last kept photo go — that would trash the photo, not a duplicate', () => {
        const row = initialRow(files, '/a');
        expect(toggleInRow(row, '/a')).toBe(row);
        expect(kept(toggleInRow(row, '/a'))).toEqual(['/a']);
    });

    it('ignores a path that is not in the row', () => {
        const row = initialRow(files, '/a');
        expect(toggleInRow(row, '/elsewhere')).toBe(row);
    });

    it('keeps everything, or nothing is decided, by mode', () => {
        const row = initialRow(files, '/a');
        expect(rowDecision(setRowMode(row, 'keepAll'))).toEqual({ kind: 'keepAll', files });
        expect(rowDecision(setRowMode(row, 'skip'))).toEqual({ kind: 'skip', files });
    });

    it('switches a mode off when it is chosen again', () => {
        const row = setRowMode(initialRow(files, '/a'), 'skip');
        expect(setRowMode(row, 'skip').mode).toBe('pick');
    });

    it('goes back to picking from the photo clicked in a kept-all row', () => {
        const row = toggleInRow(setRowMode(initialRow(files, '/a'), 'keepAll'), '/c');
        expect(row.mode).toBe('pick');
        expect(kept(row)).toEqual(['/c']);
    });

    it('treats a pick that keeps everything as a keep-all', () => {
        let row = initialRow(['/a', '/b'], '/a');
        row = toggleInRow(row, '/b');
        expect(rowDecision(row)).toEqual({ kind: 'keepAll', files: ['/a', '/b'] });
    });
});

describe('pageTotals', () => {
    it('adds up what the page will send to the Trash, and only that', () => {
        const rows = [
            initialRow(['/a', '/b'], '/a'),                              // trashes /b
            setRowMode(initialRow(['/c', '/d'], '/c'), 'keepAll'),       // nothing
            setRowMode(initialRow(['/e', '/f'], '/e'), 'skip'),          // nothing
            initialRow(['/g', '/h', '/i'], '/g'),                        // trashes /h and /i
        ];
        expect(pageTotals(rows, { '/b': st(100), '/h': st(10), '/i': st(1) })).toEqual({ files: 3, bytes: 111, groups: 2 });
    });
});

describe('confirmTrash', () => {
    const decision = { kind: 'trash' as const, keep: ['/k1', '/k2'], trash: ['/t1', '/t2'] };
    const atScan = { '/k1': st(10), '/k2': st(10), '/t1': st(10), '/t2': st(10) };

    it('keeps the decision when nothing changed', () => {
        expect(confirmTrash([decision], atScan, atScan)).toEqual({ confirmed: [decision], leftAlone: 0 });
    });

    it('still trashes when one keeper changed but another is intact', () => {
        const now = { ...atScan, '/k1': st(10, 2) };
        expect(confirmTrash([decision], atScan, now).confirmed).toEqual([decision]);
    });

    it('drops the row when every keeper has changed or gone, so no photo loses its last copy', () => {
        const now = { '/k1': st(10, 2), '/t1': st(10), '/t2': st(10) };
        expect(confirmTrash([decision], atScan, now)).toEqual({ confirmed: [], leftAlone: 2 });
    });

    it('leaves alone a photo edited since the scan', () => {
        const now = { ...atScan, '/t2': st(11) };
        expect(confirmTrash([decision], atScan, now)).toEqual({ confirmed: [{ ...decision, trash: ['/t1'] }], leftAlone: 1 });
    });

    it('treats a photo it could not stat as changed', () => {
        const now = { '/k1': st(10), '/k2': st(10), '/t1': st(10) };
        expect(confirmTrash([decision], atScan, now)).toEqual({ confirmed: [{ ...decision, trash: ['/t1'] }], leftAlone: 1 });
    });
});

/**
 * Reads the source. The page view trashes many files in one action, so the
 * order inside it is the safety: the disk is re-checked before anything is
 * trashed, and every row's answer is remembered so a re-scan does not ask.
 */
describe('applying a page in the duplicate finder', () => {
    const source = fs.readFileSync(path.join(import.meta.dirname, '../src/components/DedupeModal.tsx'), 'utf8');
    const body = source.slice(source.indexOf('const applyBulkPage'), source.indexOf('const reviewOneByOne'));

    it('re-checks the disk before the first trash', () => {
        expect(body.indexOf('confirmTrash(')).toBeGreaterThan(-1);
        expect(body.indexOf('confirmTrash(')).toBeLessThan(body.indexOf('deleteFile('));
        expect(body.indexOf('getFileInfo(')).toBeLessThan(body.indexOf('confirmTrash('));
    });

    it('trashes only what the re-check confirmed', () => {
        expect(body).toMatch(/for \(const d of confirmed\)/);
    });

    it('remembers every kind of answer', () => {
        expect(body).toMatch(/remember\(d\.files, 'kept'\)/);
        expect(body).toMatch(/remember\(d\.files, 'skipped'\)/);
        expect(body).toMatch(/remember\(d\.keep, 'kept'\)/);
    });

    it('tells the slideshow once, after the page, not once a file', () => {
        expect(body.match(/onFilesDeleted/g)).toHaveLength(1);
    });
});

describe('bulkKeyAction', () => {
    it('maps the page keys', async () => {
        const { bulkKeyAction } = await import('../src/bulkReview');
        expect(bulkKeyAction('Enter')).toEqual({ kind: 'apply' });
        expect(bulkKeyAction('ArrowDown')).toEqual({ kind: 'focus', delta: 1 });
        expect(bulkKeyAction('ArrowUp')).toEqual({ kind: 'focus', delta: -1 });
        expect(bulkKeyAction('K')).toEqual({ kind: 'keepAll' });
        expect(bulkKeyAction('s')).toEqual({ kind: 'skip' });
        expect(bulkKeyAction(' ')).toEqual({ kind: 'preview' });
        expect(bulkKeyAction('1')).toEqual({ kind: 'toggle', index: 0 });
        expect(bulkKeyAction('0')).toEqual({ kind: 'toggle', index: 9 });
        expect(bulkKeyAction('Backspace')).toBeNull();
    });
});
