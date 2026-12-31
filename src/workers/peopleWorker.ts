import { groupFaces, unpackFaces, whoIsWho, type FoundPeople, type Person } from '../people';

// Which faces are the same person. A worker, because it is about 20 seconds'
// work in a library of 50,000 photos. The groups depend on the faces alone,
// so that putting a name to one does not mean finding them all again.

export interface PeopleRequest {
    /**
     * Left out when they are the ones sent before. All the looks in one text,
     * each as long as the others, and which photo (or frame) and which file
     * each is in: as a list of 75,000 faces it held up the window for a fifth
     * of a second.
     */
    faces?: { looks: string; photos: Int32Array; files: Int32Array };
    people: Person[];
}
/** Faces by their place in that list. */
export type PeopleMessage = FoundPeople<number>;

let faces: string[] = [];
let looks = new Float32Array(0);
let groupOf = new Int32Array(0);
let fileOf = new Int32Array(0);

self.onmessage = (e: MessageEvent<PeopleRequest>) => {
    if (e.data.faces) {
        const { looks: all, photos, files } = e.data.faces;
        const length = all.length / (photos.length || 1);
        faces = Array.from(photos, (_, i) => all.slice(i * length, (i + 1) * length));
        looks = unpackFaces(faces) as typeof looks;
        groupOf = groupFaces(looks, photos) as typeof groupOf;
        fileOf = files as typeof fileOf;
    }
    (self as unknown as { postMessage(m: PeopleMessage): void }).postMessage(whoIsWho(faces, looks, groupOf, fileOf, e.data.people));
};
