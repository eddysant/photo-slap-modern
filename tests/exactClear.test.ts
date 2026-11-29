import { describe, it, expect } from 'vitest';
import {
    looksLikeCopy, pickExactKeeper, planExactClear, confirmPlan, displayPath, duplicateFolders, isInside,
} from '../src/exactClear';

const st = (size: number, mtimeMs = 1) => ({ size, mtimeMs });

describe('looksLikeCopy', () => {
    it('recognises the markers file managers add', () => {
        for (const p of ['/l/IMG_1 copy.jpg', '/l/IMG_1 copy 2.jpg', '/l/IMG_1 (1).jpg', '/l/Copy of IMG_1.jpg', '/l/IMG_1_copy.JPG']) {
            expect(looksLikeCopy(p), p).toBe(true);
        }
    });

    it('never mistakes a camera’s own numbering for a copy', () => {
        for (const p of ['/l/IMG_1234.jpg', '/l/IMG_1234-1.jpg', '/l/DSC_0001_2.jpg', '/l/copycat.jpg', '/l/photocopy.jpg']) {
            expect(looksLikeCopy(p), p).toBe(false);
        }
    });
});

describe('pickExactKeeper', () => {
    it('keeps the name without a copy marker', () => {
        expect(pickExactKeeper(['/l/a (1).jpg', '/l/a copy.jpg', '/l/a.jpg'])).toBe('/l/a.jpg');
    });

    it('keeps the first when nothing tells the copies apart', () => {
        expect(pickExactKeeper(['/l/x/a.jpg', '/l/y/a.jpg'])).toBe('/l/x/a.jpg');
    });

    it('prefers the chosen folder over everything else', () => {
        expect(pickExactKeeper(['/l/Inbox/a.jpg', '/l/Photos/a copy.jpg'], '/l/Photos')).toBe('/l/Photos/a copy.jpg');
    });

    it('falls back to the default rule when the chosen folder has no copy', () => {
        expect(pickExactKeeper(['/l/x/a copy.jpg', '/l/y/a.jpg'], '/l/Photos')).toBe('/l/y/a.jpg');
    });

    it('does not take a folder that merely shares a name prefix', () => {
        expect(isInside('/l/Photos2/a.jpg', '/l/Photos')).toBe(false);
        expect(pickExactKeeper(['/l/Photos2/a.jpg', '/l/z/a.jpg'], '/l/Photos')).toBe('/l/Photos2/a.jpg');
        expect(pickExactKeeper(['/l/z/a.jpg', '/l/Photos2/a.jpg'], '/l/Photos')).toBe('/l/z/a.jpg');
    });
});

describe('planExactClear', () => {
    it('keeps exactly one of every group and trashes the rest', () => {
        const plan = planExactClear([['/a', '/b', '/c'], ['/d', '/e']]);
        expect(plan).toEqual([{ keep: '/a', trash: ['/b', '/c'] }, { keep: '/d', trash: ['/e'] }]);
        for (const { keep, trash } of plan) expect(trash).not.toContain(keep);
    });

    it('ignores a group with nothing to clear', () => {
        expect(planExactClear([['/only']])).toEqual([]);
    });
});

describe('confirmPlan', () => {
    const plan = [{ keep: '/k', trash: ['/t1', '/t2'] }];
    const atScan = { '/k': st(10), '/t1': st(10), '/t2': st(10) };

    it('keeps the plan when nothing changed', () => {
        expect(confirmPlan(plan, atScan, atScan)).toEqual(plan);
    });

    it('drops the whole group when the keeper is gone, so no photo loses its last copy', () => {
        expect(confirmPlan(plan, atScan, { '/t1': st(10), '/t2': st(10) })).toEqual([]);
    });

    it('drops the whole group when the keeper was edited', () => {
        expect(confirmPlan(plan, atScan, { ...atScan, '/k': st(10, 2) })).toEqual([]);
    });

    it('leaves a copy alone once it is no longer the file that was compared', () => {
        expect(confirmPlan(plan, atScan, { ...atScan, '/t2': st(11) })).toEqual([{ keep: '/k', trash: ['/t1'] }]);
    });

    it('treats a file it could not stat at scan time as changed', () => {
        expect(confirmPlan(plan, { '/k': st(10), '/t1': st(10) }, atScan)).toEqual([{ keep: '/k', trash: ['/t1'] }]);
    });
});

describe('displayPath', () => {
    it('shows a path relative to its root', () => {
        expect(displayPath('/lib/2019/a.jpg', ['/lib'])).toBe('2019/a.jpg');
    });

    it('names the root when there are several', () => {
        expect(displayPath('/x/lib/a.jpg', ['/x/lib', '/y/other'])).toBe('lib/a.jpg');
    });
});

describe('duplicateFolders', () => {
    it('offers the top-level folders that copies are spread across, busiest first', () => {
        const groups = [
            ['/lib/Photos/a.jpg', '/lib/Backup/a.jpg'],
            ['/lib/Photos/b.jpg', '/lib/Backup/b.jpg', '/lib/Backup/old/b.jpg'],
            ['/lib/Inbox/c.jpg', '/lib/Inbox/c copy.jpg'], // one folder: nothing to choose
        ];
        expect(duplicateFolders(groups, ['/lib'])).toEqual([
            { folder: '/lib/Backup', files: 3 },
            { folder: '/lib/Photos', files: 2 },
        ]);
    });

    it('counts a file directly in the root as the root itself', () => {
        expect(duplicateFolders([['/lib/a.jpg', '/lib/Photos/a.jpg']], ['/lib'])).toEqual([
            { folder: '/lib', files: 1 },
            { folder: '/lib/Photos', files: 1 },
        ]);
    });
});
