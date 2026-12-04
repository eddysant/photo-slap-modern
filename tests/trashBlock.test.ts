import { describe, it, expect } from 'vitest';
import { deleteNotice, blockedReason, type BlockedDelete } from '../src/trashBlock';

const f = (name: string): MediaFile => ({ name, path: `/lib/${name}`, type: 'image' });
const b = (name: string, block: TrashBlock): BlockedDelete => ({ file: f(name), block });

describe('what a delete says', () => {
    it('is the plain Undo toast when nothing stands in the way', () => {
        expect(deleteNotice([f('a.jpg')], [])).toEqual({ text: 'Deleted a.jpg', action: 'undo' });
        expect(deleteNotice([f('a.jpg'), f('b.jpg')], [])).toEqual({ text: 'Deleted 2 files', action: 'undo' });
    });

    it('names a locked file at once and offers to unlock it, never claiming it was deleted', () => {
        const n = deleteNotice([], [b('IMG_1.jpg', 'locked')])!;
        expect(n.text).toBe("Can't move IMG_1.jpg to the Trash — it is locked.");
        expect(n.text).not.toMatch(/Deleted/);
        expect(n.action).toBe('unlock');
    });

    it('does not offer an unlock the user is not allowed to do', () => {
        expect(deleteNotice([], [b('a.jpg', 'locked-system')])).toEqual({
            text: "Can't move a.jpg to the Trash — it is locked by the system.", action: 'reveal',
        });
        expect(deleteNotice([], [b('a.jpg', 'folder-read-only')])).toEqual({
            text: "Can't move a.jpg to the Trash — its folder is read-only.", action: 'reveal',
        });
    });

    it('keeps Undo when part of a batch went, and says what stayed and why', () => {
        const n = deleteNotice([f('a.jpg'), f('b.jpg'), f('c.jpg')], [b('d.jpg', 'locked'), b('e.jpg', 'locked'), b('g.jpg', 'folder-read-only')])!;
        expect(n).toEqual({ text: 'Deleted 3 files — 3 stayed in the show: 2 are locked, 1 is in a read-only folder', action: 'undo' });
        expect(deleteNotice([f('a.jpg')], [b('d.jpg', 'locked')])!.text).toBe('Deleted a.jpg — d.jpg stayed in the show: it is locked');
    });

    it('counts a batch where nothing could go', () => {
        expect(blockedReason([b('a.jpg', 'locked'), b('c.jpg', 'locked')])).toBe('2 are locked');
        expect(deleteNotice([], [b('a.jpg', 'locked'), b('c.jpg', 'folder-read-only')])).toEqual({
            text: "Can't move 2 files to the Trash — 1 is locked, 1 is in a read-only folder.", action: 'unlock',
        });
    });

    it('says nothing when there was nothing to delete', () => {
        expect(deleteNotice([], [])).toBeNull();
    });
});
