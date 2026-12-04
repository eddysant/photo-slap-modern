import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { canUndoMove, parentDir, undoMoves, undoMoveReport, type HeldMove } from '../src/moveUndo';
import { relocateMetadata, type LibraryMetaState } from '../src/hooks/useLibraryMeta';

/** A `file:move` that records what it was asked and follows its real rules: keeps the name, never overwrites. */
function fakeDisk(present: string[]) {
    const files = new Set(present);
    const calls: [string, string][] = [];
    const moveFile = async (p: string, destDir: string) => {
        calls.push([p, destDir]);
        const dest = `${destDir}/${p.split('/').pop()}`;
        if (!files.has(p)) return { ok: false, error: 'ENOENT: no such file' };
        if (files.has(dest)) return { ok: false, error: 'A file with that name already exists there' };
        files.delete(p);
        files.add(dest);
        return { ok: true, dest };
    };
    return { files, calls, moveFile };
}

describe('undoing a quick-move', () => {
    it('moves each file back to the folder it came from, under its old name', async () => {
        const disk = fakeDisk(['/lib/Keep/a.jpg', '/lib/Keep/b.jpg']);
        const outcome = await undoMoves([
            { from: '/lib/2024/a.jpg', to: '/lib/Keep/a.jpg' },
            { from: '/lib/2023/b.jpg', to: '/lib/Keep/b.jpg' },
        ], disk.moveFile);
        expect(disk.calls).toEqual([['/lib/Keep/a.jpg', '/lib/2024'], ['/lib/Keep/b.jpg', '/lib/2023']]);
        expect([...disk.files].sort()).toEqual(['/lib/2023/b.jpg', '/lib/2024/a.jpg']);
        expect(outcome).toEqual({
            back: [{ from: '/lib/Keep/a.jpg', to: '/lib/2024/a.jpg' }, { from: '/lib/Keep/b.jpg', to: '/lib/2023/b.jpg' }],
            failed: [],
        });
    });

    it('leaves a file filed when its old name has been taken, and says why', async () => {
        const disk = fakeDisk(['/lib/Keep/a.jpg', '/lib/2024/a.jpg']);
        const outcome = await undoMoves([{ from: '/lib/2024/a.jpg', to: '/lib/Keep/a.jpg' }], disk.moveFile);
        expect(outcome.back).toEqual([]);
        expect(disk.files.has('/lib/Keep/a.jpg')).toBe(true);
        expect(undoMoveReport(outcome, '/lib/Keep')).toBe("Couldn't move it back from Keep — a file with that name is already in its old folder");
    });

    it('does not trust a move that lands anywhere but the old path', async () => {
        const outcome = await undoMoves([{ from: '/lib/x/a.jpg', to: '/lib/Keep/a.jpg' }],
            async () => ({ ok: true, dest: '/lib/x/a (1).jpg' }));
        expect(outcome.back).toEqual([]);
        expect(outcome.failed).toHaveLength(1);
    });

    it('counts a partial undo in one sentence', () => {
        expect(undoMoveReport({ back: [{ from: 'k/a', to: 'x/a' }], failed: [] }, '/lib/Keep')).toBe('Moved back from Keep');
        expect(undoMoveReport({ back: [{ from: 'k/a', to: 'x/a' }, { from: 'k/b', to: 'x/b' }], failed: [{ path: 'x/c', error: 'A file with that name already exists there' }] }, '/lib/Keep'))
            .toBe("Moved 2 back from Keep — 1 couldn't be moved back: a file with that name is already in its old folder");
    });

    it('finds the folder on either separator', () => {
        expect(parentDir('/lib/2024/a.jpg')).toBe('/lib/2024');
        expect(parentDir('/a.jpg')).toBe('/');
        expect(parentDir('C:\\Photos\\a.jpg')).toBe('C:\\Photos');
    });

    it('has the same window as a delete', () => {
        const held: HeldMove = { moves: [], files: [], destDir: '/k', at: 1000 };
        expect(canUndoMove(held, 1000 + 7000, 7000)).toBe(true);
        expect(canUndoMove(held, 1000 + 7001, 7000)).toBe(false);
    });

    it('brings the favorite, tags, rating and decision back with the file', () => {
        const state = {
            favorites: new Set(['/lib/2024/a.jpg']),
            fileTags: { '/lib/2024/a.jpg': ['beach'] },
            ratings: { '/lib/2024/a.jpg': 4 },
            cullingDecisions: { '/lib/2024/a.jpg': 'keep' },
        } as unknown as LibraryMetaState;
        const out = relocateMetadata(state, [{ from: '/lib/2024/a.jpg', to: '/lib/Keep/a.jpg' }]);
        expect(out.favorites.has('/lib/Keep/a.jpg')).toBe(true);
        const back = relocateMetadata(out, [{ from: '/lib/Keep/a.jpg', to: '/lib/2024/a.jpg' }]);
        expect([...back.favorites]).toEqual(['/lib/2024/a.jpg']);
        expect(back.fileTags).toEqual({ '/lib/2024/a.jpg': ['beach'] });
        expect(back.ratings).toEqual({ '/lib/2024/a.jpg': 4 });
        expect(back.cullingDecisions).toEqual({ '/lib/2024/a.jpg': 'keep' });
    });

    it('is offered by both quick-move paths, and ⌘Z and the menu reach it', () => {
        const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.tsx'), 'utf8');
        const body = (name: string) => app.slice(app.indexOf(`const ${name} = useCallback`), app.indexOf('}, [', app.indexOf(`const ${name} = useCallback`)));
        expect(body('quickMove')).toMatch(/announceMove\(/);
        expect(body('batchMove')).toMatch(/announceMove\(/);
        expect(app).toMatch(/if \(isUndoChord\(e\)\) \{[\s\S]{0,80}undoLast\(\)/);
        expect(app).toContain("'undo-delete': undoLast,");
    });
});
