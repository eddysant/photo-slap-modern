import { describe, expect, it } from 'vitest';
import { ServedMedia } from '../electron/servedMedia';

const all = () => true;
const disk = (stamps: Record<string, string>) => async (p: string) => {
    if (!(p in stamps)) throw new Error('ENOENT');
    return stamps[p];
};

describe('what the window was given, against the disk', () => {
    it('finds a file that has changed since, and says what it is now', async () => {
        const served = new ServedMedia();
        served.note('/a.jpg', '1:1');
        served.note('/b.jpg', '1:1');
        const now = disk({ '/a.jpg': '2:2', '/b.jpg': '1:1' });
        expect(await served.findEdited([], all, now)).toEqual(['/a.jpg']);
        expect(await served.announce(['/a.jpg'], now)).toEqual([{ path: '/a.jpg', stamp: '2:2' }]);
        expect(await served.findEdited([], all, now)).toEqual([]);
    });

    it('says nothing about a file the window never had', async () => {
        expect(await new ServedMedia().findEdited(['/a.jpg'], all, disk({ '/a.jpg': '2:2' }))).toEqual([]);
    });

    it('leaves a file that is gone to the scan', async () => {
        const served = new ServedMedia();
        served.note('/a.jpg', '1:1');
        expect(await served.findEdited(['/a.jpg'], all, disk({}))).toEqual([]);
        expect(await served.announce(['/a.jpg'], disk({}))).toEqual([]);
    });

    it('says nothing about a file emptied on its way to being written again', async () => {
        const served = new ServedMedia();
        served.note('/a.jpg', '1:1');
        expect(await served.findEdited(['/a.jpg'], all, disk({ '/a.jpg': '0:2' }))).toEqual([]);
    });

    it('looks only in the folder it was asked about', async () => {
        const served = new ServedMedia();
        served.note('/x/a.jpg', '1:1');
        served.note('/y/a.jpg', '1:1');
        const now = disk({ '/x/a.jpg': '2:2', '/y/a.jpg': '2:2' });
        expect(await served.findEdited([], p => p.startsWith('/x/'), now)).toEqual(['/x/a.jpg']);
    });

    /**
     * The slide was painted from the old file, and then the grid asked for a
     * thumbnail and was given the new one. The last version served is then the
     * one on disk, and the slide is still the old photo.
     */
    it('finds a file the window was given in two versions', async () => {
        const served = new ServedMedia();
        served.note('/a.jpg', '1:1');
        served.note('/a.jpg', '2:2');
        const now = disk({ '/a.jpg': '2:2' });
        expect(await served.findEdited([], all, now)).toEqual(['/a.jpg']);
        await served.announce(['/a.jpg'], now);
        served.note('/a.jpg', '2:2');
        expect(await served.findEdited([], all, now)).toEqual([]);
    });

    it('checks the last few served, and any other only when it is named', async () => {
        const served = new ServedMedia(100, 2);
        for (const p of ['/a.jpg', '/b.jpg', '/c.jpg']) served.note(p, '1:1');
        const asked: string[] = [];
        const now = async (p: string) => { asked.push(p); return '2:2'; };
        expect(await served.findEdited([], all, now)).toEqual(['/b.jpg', '/c.jpg']);
        expect(asked).toEqual(['/b.jpg', '/c.jpg']);
        expect(await served.findEdited(['/a.jpg'], all, now)).toContain('/a.jpg');
    });

    it('forgets the oldest once it is full', () => {
        const served = new ServedMedia(2);
        for (const p of ['/a.jpg', '/b.jpg', '/a.jpg', '/c.jpg']) served.note(p, '1:1');
        expect(['/a.jpg', '/b.jpg', '/c.jpg'].filter(p => served.has(p))).toEqual(['/a.jpg', '/c.jpg']);
    });
});
