/**
 * What a delete says when some of it cannot go to the Trash.
 *
 * The check runs when Delete is pressed (electron/trashCheck.ts), so a file
 * the Trash would refuse never leaves the show and the user is told why at
 * once — instead of "Deleted", then seven seconds later "Couldn't move it to
 * the Trash" and the photo back on screen. Pure, so the wording is tested.
 */

export interface BlockedDelete {
    file: MediaFile;
    block: TrashBlock;
}

export type DeleteNoticeAction = 'undo' | 'unlock' | 'reveal';

export interface DeleteNotice {
    text: string;
    action: DeleteNoticeAction;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** Why these files stayed, in a clause. */
export function blockedReason(blocked: BlockedDelete[]): string {
    const locked = blocked.filter(b => b.block === 'locked' || b.block === 'locked-system').length;
    const readOnly = blocked.length - locked;
    const parts: string[] = [];
    if (locked) parts.push(blocked.length === 1
        ? (blocked[0].block === 'locked-system' ? 'it is locked by the system' : 'it is locked')
        : `${locked} ${plural(locked, 'is', 'are')} locked`);
    if (readOnly) parts.push(blocked.length === 1
        ? 'its folder is read-only'
        : `${readOnly} ${plural(readOnly, 'is', 'are')} in a read-only folder`);
    return parts.join(', ');
}

/**
 * The one toast a delete shows. Undo leads whenever anything was deleted —
 * it is the only way back, and it lives only in this toast. When nothing
 * was, the action is the way out of the refusal: unlocking, when a lock the
 * user may clear is the cause, or Finder.
 */
export function deleteNotice(deleted: MediaFile[], blocked: BlockedDelete[]): DeleteNotice | null {
    if (deleted.length === 0 && blocked.length === 0) return null;
    const deletedText = deleted.length === 1 ? `Deleted ${deleted[0].name}` : `Deleted ${deleted.length} files`;
    if (blocked.length === 0) return { text: deletedText, action: 'undo' };
    if (deleted.length > 0) {
        const stayed = blocked.length === 1 ? `${blocked[0].file.name} stayed` : `${blocked.length} stayed`;
        return { text: `${deletedText} — ${stayed} in the show: ${blockedReason(blocked)}`, action: 'undo' };
    }
    const what = blocked.length === 1 ? blocked[0].file.name : `${blocked.length} files`;
    const canUnlock = blocked.some(b => b.block === 'locked');
    return {
        text: `Can't move ${what} to the Trash — ${blockedReason(blocked)}.`,
        action: canUnlock ? 'unlock' : 'reveal',
    };
}
