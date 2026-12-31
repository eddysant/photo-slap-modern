// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PeopleModal } from '../src/components/PeopleModal';
import { REGROUP_AFTER_MS, usePeople } from '../src/hooks/usePeople';
import { START_AFTER_MS } from '../src/photoLooker';
import { packFace, type Person } from '../src/people';

const lookOf = (who: number, k: number) => packFace(Float32Array.from({ length: 128 }, (_, i) => (i % 4 === who ? 1 : 0) + (i === k ? 0.5 : 0)));

let faceWorkers: number;
let sorted: unknown[];
let kept: Person[];
/** Looked at in an earlier session. */
let knownFaces: Record<string, unknown>;
let fetched: { ok: boolean; reason?: string };

/** Either worker: the one that looks at photos, and the one that sorts faces, which runs the real code. */
class FakeWorker {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: unknown = null;
    isGone = false;
    private sorter: { onmessage: (e: unknown) => void } | null = null;
    constructor(private url: URL) { if (/facesWorker/.test(String(url))) faceWorkers++; }
    async postMessage(data: { url: string }) {
        const say = (answer: unknown) => { if (!this.isGone) this.onmessage?.({ data: answer }); };
        if (/facesWorker/.test(String(this.url))) {
            const [, who, k] = /(\d)-(\d)\.jpg/.exec(data.url)!;
            setTimeout(() => say({ seen: { faces: [{ at: [100, 100, 300, 300], look: lookOf(+who, +k) }] } }), 10);
            return;
        }
        sorted.push(data);
        const scope = { postMessage: say, location: window.location, onmessage: (() => { }) as (e: unknown) => void };
        if (!this.sorter) {
            vi.stubGlobal('self', scope);
            vi.resetModules();
            await import('../src/workers/peopleWorker');
            this.sorter = scope;
        }
        this.sorter.onmessage({ data });
    }
    terminate() { this.isGone = true; }
}

const files = [0, 1].flatMap(who => [0, 1, 2].map(k => ({ name: `${who}-${k}.jpg`, path: `/${who}-${k}.jpg`, type: 'image' }) as MediaFile));
const pass = async (ms: number) => { for (let i = 0; i < 4; i++) await act(() => vi.advanceTimersByTimeAsync(ms / 4)); };
const settle = async () => { for (let i = 0; i < 6; i++) { await pass(REGROUP_AFTER_MS + START_AFTER_MS); await act(() => vi.dynamicImportSettled()); } };

beforeEach(() => {
    vi.useFakeTimers();
    faceWorkers = 0; sorted = []; kept = []; knownFaces = {}; fetched = { ok: true };
    vi.stubGlobal('Worker', FakeWorker);
    Object.assign(window, { api: {
        ensureModel: async () => fetched,
        onModelProgress: () => () => { },
        getPeople: async () => kept,
        putPeople: async (people: Person[]) => { kept = people; },
        getPhotoNotes: async (_: string, paths: string[]) => ({ known: Object.fromEntries(paths.filter(p => p in knownFaces).map(p => [p, knownFaces[p]])), stamps: Object.fromEntries(paths.map(p => [p, '1:1'])) }),
        putPhotoNotes: async () => 0,
        fileAvailability: async () => 'present',
    } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('who is in the photos', () => {
    it('fetches and looks at nothing while it is off', async () => {
        const hook = renderHook(() => usePeople(files, false, false));
        await settle();
        expect(hook.result.current).toBeNull();
        expect(faceWorkers).toBe(0);
    });

    it('looks at nothing without its model, says why, and tries again when asked or back online', async () => {
        fetched = { ok: false, reason: 'the server answered 500' };
        const hook = renderHook(() => usePeople(files, true, false));
        await settle();
        expect(hook.result.current!.model).toEqual({ is: 'failed', reason: 'the server answered 500' });
        expect(faceWorkers).toBe(0);
        fetched = { ok: true };
        act(() => { window.dispatchEvent(new Event('online')); });
        await settle();
        expect(hook.result.current!.model.is).toBe('ready');
        expect(hook.result.current!.found.groups).toHaveLength(2);
    });

    it('finds a named person in the photos of the open folder, and keeps the name', async () => {
        const hook = renderHook(p => usePeople(p.files, true, false), { initialProps: { files } });
        await settle();
        const { groups } = hook.result.current!.found;
        expect(groups.map(g => g.map(f => f.path[1]).join(''))).toEqual(expect.arrayContaining(['000', '111']));
        const mine = groups.find(g => g[0].path.startsWith('/1'))!;
        const { nameFaces } = await import('../src/people');
        const before = sorted.length;
        act(() => hook.result.current!.change(all => nameFaces(all, mine, 'Dad', 'a')));
        await settle();
        expect(kept).toMatchObject([{ id: 'a', name: 'Dad' }]);
        expect(hook.result.current!.named.map(n => [n.name, [...n.paths].sort()])).toEqual([['Dad', ['/1-0.jpg', '/1-1.jpg', '/1-2.jpg']]]);
        // A name does not send every face again.
        expect(sorted.slice(before).every(r => (r as { faces?: unknown }).faces === undefined)).toBe(true);
        hook.rerender({ files: files.slice(0, 3) });
        await settle();
        expect(hook.result.current!.named[0].paths.size).toBe(0);
        expect(hook.result.current!.people).toHaveLength(1);
    });

    it('finds them in videos while those are looked in, and shows every frame of one', async () => {
        // The same face to the last number in both frames, as a still shot gives.
        const frames = [1, 6].map(t => ({ at: [100, 100, 300, 300], look: lookOf(0, 9), t }));
        knownFaces = { '/v.mp4': frames };
        const all = [files[0], { name: 'v.mp4', path: '/v.mp4', type: 'video' } as MediaFile];
        const said = vi.spyOn(console, 'error');
        function Window({ withVideos }: { withVideos: boolean }) {
            return <PeopleModal isOpen search={usePeople(all, true, withVideos)} onTurnOn={() => { }} onClose={() => { }} onSearch={() => { }} onForgetEveryone={() => { }} />;
        }
        const view = render(<Window withVideos />);
        await settle();
        expect(screen.getByText('1 photo, 1 video')).toBeTruthy();
        fireEvent.click(document.querySelector('.person-face')!);
        expect(document.querySelectorAll('.people-faces .person-face')).toHaveLength(3);
        expect(said.mock.calls.filter(c => /same key/.test(String(c[0])))).toEqual([]);
        view.rerender(<Window withVideos={false} />);
        await settle();
        expect(screen.queryByText(/video/)).toBeNull();
        said.mockRestore();
    });
});

describe('the People window', () => {
    function Window({ onSearch = () => { }, onClose = () => { }, onForget = () => { } }) {
        const search = usePeople(files, true, false);
        return <PeopleModal isOpen search={search} onTurnOn={() => { }} onClose={onClose} onSearch={onSearch} onForgetEveryone={onForget} />;
    }

    it('offers to turn it on, and says what that takes', () => {
        const onTurnOn = vi.fn();
        render(<PeopleModal isOpen search={null} onTurnOn={onTurnOn} onClose={() => { }} onSearch={() => { }} onForgetEveryone={() => { }} />);
        expect(screen.getByText(/19 MB download/)).toBeTruthy();
        fireEvent.click(screen.getByText('TURN ON'));
        expect(onTurnOn).toHaveBeenCalledOnce();
    });

    it('takes a name, searches by it, and takes a face off it', async () => {
        const onSearch = vi.fn();
        render(<Window onSearch={onSearch} />);
        await settle();
        const boxes = screen.getAllByPlaceholderText('Name…');
        expect(boxes).toHaveLength(2);
        fireEvent.change(boxes[0], { target: { value: 'Dad' } });
        fireEvent.submit(boxes[0].closest('form')!);
        // Gone from the ones to name before anything has been sorted again.
        expect(screen.getAllByPlaceholderText('Name…')).toHaveLength(1);
        await settle();
        fireEvent.click(screen.getByText('Show'));
        expect(onSearch).toHaveBeenCalledWith('Dad');
        fireEvent.click(document.querySelector('[data-person="Dad"] .person-face')!);
        fireEvent.click(document.querySelector('.people-faces .person-face')!);
        fireEvent.click(screen.getByText('NOT DAD (1)'));
        await settle();
        expect(kept[0].not).toHaveLength(1);
        expect(document.querySelectorAll('.people-faces .person-face')).toHaveLength(2);
    });

    it('keeps still while a name is being typed', () => {
        const face = (path: string, k: number) => ({ path, at: [1, 1, 9, 9] as [number, number, number, number], look: lookOf(0, k) });
        const change = vi.fn();
        const search = (groups: ReturnType<typeof face>[][]) => ({
            model: { is: 'ready' as const }, progress: 0.5, found: { known: [], groups }, people: [], named: [], change, tryAgain: () => { },
        });
        const page = (groups: ReturnType<typeof face>[][]) =>
            <PeopleModal isOpen search={search(groups)} onTurnOn={() => { }} onClose={() => { }} onSearch={() => { }} onForgetEveryone={() => { }} />;
        const hook = render(page([[face('/a.jpg', 1), face('/b.jpg', 2)]]));
        const box = screen.getByPlaceholderText('Name…') as HTMLInputElement;
        act(() => box.focus());
        fireEvent.change(box, { target: { value: 'Da' } });
        hook.rerender(page([[face('/c.jpg', 3), face('/a.jpg', 1), face('/b.jpg', 2)]]));
        expect(screen.getByPlaceholderText('Name…')).toBe(box);
        fireEvent.change(box, { target: { value: 'Dad' } });
        fireEvent.submit(box.closest('form')!);
        expect(change).toHaveBeenCalledOnce();
        expect(screen.getByText('3 photos')).toBeTruthy();
    });

    it('asks before it forgets everyone, and keeps its keys to itself', async () => {
        const onForget = vi.fn();
        const onClose = vi.fn();
        const behind = vi.fn();
        window.addEventListener('keydown', behind);
        render(<Window onForget={onForget} onClose={onClose} />);
        await settle();
        fireEvent.click(screen.getByText('Forget everyone'));
        expect(onForget).not.toHaveBeenCalled();
        fireEvent.click(screen.getByText('Delete them'));
        expect(onForget).toHaveBeenCalledOnce();
        fireEvent.keyDown(document.body, { key: 'Backspace' });
        fireEvent.keyDown(document.body, { key: 'Escape' });
        expect(behind).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledOnce();
        window.removeEventListener('keydown', behind);
    });
});
