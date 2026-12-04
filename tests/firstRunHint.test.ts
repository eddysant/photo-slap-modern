import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { shortcutsHintOwed, SHORTCUTS_HINT, SHORTCUTS_HINT_KEY } from '../src/firstRunHint';
import { SHORTCUTS } from '../src/shortcuts';

describe('the first-run pointer to the shortcuts', () => {
    it('is owed until the store says it was given', () => {
        expect(shortcutsHintOwed(undefined)).toBe(true);
        expect(shortcutsHintOwed(false)).toBe(true);
        expect(shortcutsHintOwed(true)).toBe(false);
    });

    it('names the key the help list is really on', () => {
        const helpKey = SHORTCUTS.find(s => s.label === 'Show this list')?.keys[0];
        expect(helpKey).toBe('?');
        expect(SHORTCUTS_HINT).toContain(`press ${helpKey} `);
    });

    it('is read from the store and never shown over a toast with a button', () => {
        // A persisted state still holds its default when a launch-time
        // auto-open starts the show, so the hint would show on every launch;
        // and a toast with a button is someone's Undo.
        const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.tsx'), 'utf8');
        expect(app).toContain(`getStore(SHORTCUTS_HINT_KEY)`);
        expect(app).not.toMatch(/usePersistedState[^\n]*SHORTCUTS_HINT_KEY|usePersistedState\('shortcutsHintSeen'/);
        const effect = app.slice(app.indexOf('getStore(SHORTCUTS_HINT_KEY)') - 400, app.indexOf('getStore(SHORTCUTS_HINT_KEY)'));
        expect(effect).toMatch(/toastHasAction/);
        expect(SHORTCUTS_HINT_KEY).toBe('shortcutsHintSeen');
    });
});
