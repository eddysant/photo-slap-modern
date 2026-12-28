import { describe, it, expect } from 'vitest';
import { type DedupeSession, SESSION_VERSION, describeSession, loadSession, resumeSession, saveRow } from '../src/dedupeSession';
import { initialRow, setRowMode, toggleInRow } from '../src/bulkReview';
import { recordGroup } from '../src/dedupeHistory';

const stat = (size: number) => ({ size, mtimeMs: 1 });
const groups = [['/a1', '/a2', '/a3'], ['/b1', '/b2'], ['/c1', '/c2']];
const stats = Object.fromEntries(groups.flat().map((f, i) => [f, stat(i + 1)]));
const rows = [toggleInRow(initialRow(groups[0], '/a1'), '/a3'), setRowMode(initialRow(groups[1], '/b2'), 'skip')];
const session: DedupeSession = {
    version: SESSION_VERSION, savedAt: 5, roots: ['/lib'], strictness: 2, step: 'bulk', type: 'similar',
    total: 40, groups, stats, rows: rows.map(saveRow), preferFolder: null, freedBytes: 10, trashedCount: 1,
};
/** Out to the disk and back. */
const back = (s: unknown) => loadSession(JSON.parse(JSON.stringify(s)));

describe('a review put down half-way', () => {
    it('comes back as it was, picks and all', () => {
        const loaded = back(session)!;
        expect(loaded).toEqual(session);
        expect(resumeSession(loaded, stats, {})).toEqual({ groups, rows: [...rows, undefined] });
        expect(rows[0].keep).toEqual(new Set(['/a1', '/a3'])); // and there was something to lose
    });

    it('leaves out a photo that has gone or changed, and a group with nothing left to choose', () => {
        const now = { ...stats, '/a2': stat(99), '/b2': undefined } as unknown as typeof stats;
        const { groups: open, rows: left } = resumeSession(session, now, {});
        expect(open).toEqual([['/a1', '/a3'], ['/c1', '/c2']]);
        // The picks were made on another group than this one now is.
        expect(left).toEqual([undefined, undefined]);
    });

    it('keeps each row with its own group when an earlier one has gone', () => {
        const { groups: open, rows: left } = resumeSession(session, { ...stats, '/a1': stat(0), '/a2': stat(0) }, {});
        expect(open[0]).toEqual(groups[1]);
        expect(left[0]).toEqual(rows[1]);
    });

    it('does not ask again what has been answered since', () => {
        const history = recordGroup({}, groups[1], 'kept', stats);
        expect(resumeSession(session, stats, history).groups).toEqual([groups[0], groups[2]]);
    });

    it('is nothing at all when every photo has gone', () => {
        expect(resumeSession(session, {}, {})).toEqual({ groups: [], rows: [] });
    });

    it('brings back what the slider works from, and an older one without it', () => {
        const matches = { files: ['/a1', '/a2', '/b1'], links: [[0, 1, 10], [1, 2, 33]] as [number, number, number][], loosest: 4 };
        expect(back({ ...session, strictness: 2.4, matches, includeVideos: false })).toEqual({ ...session, strictness: 2.4, matches, includeVideos: false });
        expect(back(session)).not.toHaveProperty('matches');
        for (const bad of [{ ...matches, links: [[0, 9, 10]] }, { ...matches, links: [[0, 1]] }, { ...matches, files: [1] }, { ...matches, loosest: null }, 7]) {
            expect(back({ ...session, matches: bad })).toEqual(session); // the review is still good
        }
    });

    it('says how much is left', () => {
        expect(describeSession(session)).toBe('3 of 40 groups left');
        expect(describeSession({ ...session, total: 3 })).toBe('3 groups to go through');
        expect(describeSession({ ...session, total: 1, groups: [groups[0]] })).toBe('1 group to go through');
    });
});

describe('a file that is not a review', () => {
    it.each<[string, unknown]>([
        ['nothing', null],
        ['text', 'review'],
        ['another version', { ...session, version: 99 }],
        ['no folders', { ...session, roots: [] }],
        ['no groups', { ...session, groups: [] }],
        ['groups of something else', { ...session, groups: [[1, 2]] }],
        ['a step there is not', { ...session, step: 'done' }],
        ['a row with no picks', { ...session, rows: [{ files: ['/a1'], mode: 'pick' }] }],
        ['no sizes', { ...session, stats: null }],
        ['a count that is not one', { ...session, total: 'many' }],
    ])('is ignored: %s', (_what, raw) => { expect(back(raw)).toBeNull(); });
});
