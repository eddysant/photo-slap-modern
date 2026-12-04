/**
 * The one-time pointer to the keyboard shortcuts.
 *
 * Nearly everything in the app has a key, and the list of them is one key
 * away — but only for someone who already knows `?` exists. So the first time
 * a show starts, a toast says so, once, and is never shown again: the store
 * remembers it was shown, and opening the list unprompted counts as having
 * found it. It waits a moment after the first slide so it does not land on
 * top of what opening a folder has to say ("Reading photo dates…", folders
 * that could not be read), and it carries a button because a mouse user may
 * never press a key at all.
 */

export const SHORTCUTS_HINT_KEY = 'shortcutsHintSeen';
export const SHORTCUTS_HINT = 'Tip: press ? to see every keyboard shortcut';
export const SHORTCUTS_HINT_ACTION = 'Show shortcuts';
export const SHORTCUTS_HINT_DELAY_MS = 2500;
export const SHORTCUTS_HINT_DURATION_MS = 8000;

/** Whether the hint is still owed, given what the store holds for it. */
export const shortcutsHintOwed = (stored: unknown) => stored !== true;
