import { describe, expect, it } from 'vitest';
import {
    coverOf, facesOfVideo, forgetPerson, groupFaces, isFaces, isPeople, LOOK_LENGTH, nameFaces, namesIn, notThem, packFace, renamePerson,
    MOST_FACES, unpackFaces, whoIsWho, type FaceIn, type Person,
} from '../src/people';

/** Made-up people: a direction each, and faces that stray from it. */
function crowd(people: number, facesEach: number, stray: number) {
    let seed = 7;
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
    const unit = (v: number[]) => { const l = Math.hypot(...v); return v.map(n => n / l); };
    const them = Array.from({ length: people }, () => unit(Array.from({ length: LOOK_LENGTH }, random)));
    const faces: (FaceIn & { who: number })[] = [];
    for (let k = 0; k < facesEach; k++) {
        them.forEach((v, who) => {
            const off = unit(Array.from({ length: LOOK_LENGTH }, random));
            faces.push({ path: `/${who}-${k}.jpg`, at: [100, 100, 200 + k, 200], look: packFace(unit(v.map((n, i) => n + stray * off[i]))), who });
        });
    }
    return faces;
}
const looksOf = (faces: FaceIn[]) => faces.map(f => f.look);
const sort = (faces: FaceIn[], people: Person[]) => {
    const looks = unpackFaces(looksOf(faces));
    return whoIsWho(looksOf(faces), looks, groupFaces(looks, faces.map((_, i) => i)), faces.map((_, i) => i), people);
};

describe('a face as text', () => {
    it('comes back as it was, at the length of one', () => {
        const [face] = crowd(1, 1, 0);
        const back = unpackFaces([face.look]);
        expect(Math.hypot(...back)).toBeCloseTo(1, 5);
        expect(packFace(back)).toBe(face.look);
        expect(isFaces([{ at: face.at, look: face.look }])).toBe(true);
    });

    it('is refused when it is anything else', () => {
        const [{ look }] = crowd(1, 1, 0);
        for (const bad of [null, {}, [null], [{ look, at: [1, 2, 3] }], [{ look: 'x', at: [1, 2, 3, 4] }], [{ look, at: [1, 2, 3, 'a'] }]]) expect(isFaces(bad)).toBe(false);
        expect(isPeople([{ id: 'a', name: 'Dad', looks: [look], not: [] }])).toBe(true);
        for (const bad of [null, [null], [{ id: 'a', name: 'Dad', looks: ['x'], not: [] }], [{ id: 'a', name: 3, looks: [], not: [] }]]) expect(isPeople(bad)).toBe(false);
    });
});

describe('putting faces together', () => {
    it('takes the frames of a video for photos, and a stranger in one video for a passer-by', () => {
        const faces = crowd(3, 6, 0.7);
        // Person 0 in one clip's six frames; person 1 in a clip and a photo; person 2 in six photos.
        const filed = faces.map((f, i) => ({ ...f, file: f.who === 0 ? 0 : f.who === 1 ? (i > 14 ? 2 : 1) : 10 + i }));
        const looks = unpackFaces(looksOf(faces));
        const { groups } = whoIsWho(looksOf(faces), looks, groupFaces(looks, faces.map((_, i) => i)), filed.map(f => f.file), []);
        expect(groups.map(g => [...new Set(g.map(i => faces[i].who))])).toEqual([[2], [1]]);
        expect(groups[1]).toHaveLength(6);
    });

    it('keeps when each face of a video was, and the largest when there are too many', () => {
        const [a, b] = crowd(2, 1, 0).map(({ look }) => look);
        const face = (look: string, size: number) => ({ look, at: [0, 0, size, size] as [number, number, number, number] });
        const few = facesOfVideo([{ at: 1.23456, seen: { faces: [face(a, 9)] } }, { at: 4, seen: {} }, { at: 7, seen: { faces: [face(b, 9)] } }]);
        expect(few.map(f => [f.t, f.look])).toEqual([[1.23, a], [7, b]]);
        expect(isFaces(few)).toBe(true);
        expect(isFaces([{ ...few[0], t: 'x' }])).toBe(false);
        const many = facesOfVideo([1, 2, 3].map(at => ({ at, seen: { faces: Array.from({ length: 50 }, (_, i) => face(a, i + at)) } })));
        expect(many).toHaveLength(MOST_FACES);
        expect(isFaces(many)).toBe(true);
        expect(Math.min(...many.map(f => f.at[2]))).toBeGreaterThan(17);
        expect(many.map(f => f.t)).toEqual(many.map(f => f.t).sort());
    });

    it('makes one group of each person', () => {
        const faces = crowd(12, 9, 0.7);
        const { groups, known } = sort(faces, []);
        expect(known).toEqual([]);
        expect(groups).toHaveLength(12);
        for (const g of groups) {
            expect(g).toHaveLength(9);
            expect(new Set(g.map(i => faces[i].who)).size).toBe(1);
        }
    });

    it('does not take two people in one photo for the same one', () => {
        const faces = crowd(1, 2, 0.3);
        const looks = unpackFaces(looksOf(faces));
        expect(new Set(groupFaces(looks, [0, 1])).size).toBe(1);
        expect(new Set(groupFaces(looks, [0, 0])).size).toBe(2);
    });

    it('keeps two who look alike apart when they are in the same photos', () => {
        const faces = crowd(1, 20, 0.3);
        const looks = unpackFaces(looksOf(faces));
        const groupOf = groupFaces(looks, faces.map((_, i) => Math.floor(i / 2)));
        expect(new Set(groupOf).size).toBeGreaterThan(1);
        for (let i = 0; i < 20; i += 2) expect(groupOf[i]).not.toBe(groupOf[i + 1]);
        // Somebody seen twice in one photo, as in a mirror, loses no more than that one.
        const mirrored = groupFaces(looks, faces.map((_, i) => Math.max(1, i)));
        expect([...mirrored].filter(g => g === mirrored[19])).toHaveLength(19);
    });

    it('leaves out a face that is there only once', () => {
        expect(sort(crowd(5, 1, 0), []).groups).toEqual([]);
        expect(sort([], [])).toEqual({ known: [], groups: [] });
    });
});

describe('names', () => {
    const faces = crowd(4, 6, 0.6);
    const of = (who: number) => faces.filter(f => f.who === who);
    const whose = (which: number[]) => [...new Set(which.map(i => faces[i].who))];

    it('finds every photo of somebody named by one group', () => {
        const people = nameFaces([], of(2).slice(0, 2), ' Dad ', 'a');
        expect(people).toMatchObject([{ id: 'a', name: 'Dad' }]);
        const { known, groups } = sort(faces, people);
        expect(known[0].faces).toHaveLength(6);
        expect(whose(known[0].faces)).toEqual([2]);
        expect(groups).toHaveLength(3);
    });

    it('makes one person of two given the same name, either way', () => {
        const both = nameFaces(nameFaces([], of(0), 'Dad', 'a'), of(1), 'dad', 'b');
        expect(both).toHaveLength(1);
        expect(whose(sort(faces, both).known[0].faces).sort()).toEqual([0, 1]);
        const two = nameFaces(nameFaces([], of(0), 'Dad', 'a'), of(1), 'Mum', 'b');
        expect(two).toHaveLength(2);
        expect(renamePerson(two, 'b', 'DAD')).toMatchObject([{ id: 'a', name: 'Dad' }]);
        expect(renamePerson(two, 'b', 'Mam')).toMatchObject([{ name: 'Dad' }, { name: 'Mam' }]);
    });

    it('takes a face off somebody for good', () => {
        const people = nameFaces([], of(0), 'Dad', 'a');
        const wrong = of(0)[3];
        const after = notThem(people, 'a', [wrong.look]);
        const { known } = sort(faces, after);
        expect(known[0].faces.map(i => faces[i].look)).not.toContain(wrong.look);
        expect(known[0].faces).toHaveLength(5);
        // Until it is said to be them after all.
        expect(sort(faces, nameFaces(after, [wrong], 'Dad', 'b')).known[0].faces).toHaveLength(6);
    });

    it('and still does once the photo has been converted', () => {
        const people = nameFaces([], of(0), 'Dad', 'a');
        const wrong = of(0)[3];
        const after = notThem(people, 'a', [wrong.look]);
        const read = [...unpackFaces([wrong.look])].map((n, i) => n + (i % 2 ? 0.004 : -0.004));
        const converted = { ...wrong, path: '/converted.webp', look: packFace(read) };
        expect(converted.look).not.toBe(wrong.look);
        const now = faces.map(f => (f.look === wrong.look ? { ...converted, who: 0 } : f));
        expect(sort(now, after).known[0].faces.map(i => now[i].path)).not.toContain('/converted.webp');
        expect(sort(now, after).known[0].faces).toHaveLength(5);
    });

    it('keeps the hidden apart from each other, and lets go of a name', () => {
        const people = nameFaces(nameFaces([], of(0), '', 'a'), of(1), '', 'b');
        expect(people).toHaveLength(2);
        expect(sort(faces, people).groups).toHaveLength(2);
        expect(sort(faces, forgetPerson(people, 'a')).groups).toHaveLength(3);
    });

    it('shows a group by a large face', () => {
        expect(coverOf(of(1)).at[2]).toBe(205);
    });
});

describe('a search with a name in it', () => {
    const named = [
        { name: 'Dad', paths: new Set(['/a.jpg', '/b.jpg']) },
        { name: 'Zoë', paths: new Set(['/b.jpg']) },
        { name: 'Zoë Smith', paths: new Set(['/c.jpg']) },
    ];
    const found = (query: string) => {
        const { is, rest } = namesIn(query, named);
        return [is && ['a', 'b', 'c'].filter(n => is({ path: `/${n}.jpg`, name: `${n}.jpg` })).join(''), rest];
    };

    it('takes the names out and leaves the rest', () => {
        expect(found('dad')).toEqual(['ab', '']);
        expect(found('Dad swimming')).toEqual(['ab', 'swimming']);
        expect(found('swimming with dad')).toEqual(['ab', 'swimming']);
        expect(found('dad and zoë')).toEqual(['b', '']);
        expect(found('zoë smith')).toEqual(['c', '']);
    });

    it('knows no name inside another word', () => {
        expect(found('daddy')).toEqual([null, 'daddy']);
        expect(found('beach')).toEqual([null, 'beach']);
    });

    it('still finds a file called after them', () => {
        expect(namesIn('dad', named).is!({ path: '/x.jpg', name: 'dad at home.jpg' })).toBe(true);
    });
});
