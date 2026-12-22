import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startRemoteServer, stopRemoteServer } from '../electron/remoteServer';

/** The server itself, over real sockets: what reaches it is not only its own page. */
type Callbacks = Parameters<typeof startRemoteServer>[0];
let port: number;
let token: string;
let saveUpload: ReturnType<typeof vi.fn>;
const unhandled = vi.fn();

beforeEach(async () => {
    process.on('unhandledRejection', unhandled);
    saveUpload = vi.fn(async () => ({ ok: true, bytes: 1 }));
    const url = new URL(await startRemoteServer({
        getStatus: () => ({ name: 'a.jpg', index: 0, total: 1, playing: false, favorite: false, queued: 0 }),
        getLibrary: () => ({ items: [], total: 0 }),
        getThumb: async () => null,
        getThumbAt: async () => null,
        queueSlide: () => false,
        dispatchAction: () => { },
        sendReaction: () => { },
        saveUpload,
    } as unknown as Callbacks));
    port = Number(url.port);
    token = url.searchParams.get('t')!;
});
afterEach(() => {
    stopRemoteServer();
    process.off('unhandledRejection', unhandled);
    unhandled.mockClear();
});

const raw = (request: string) => new Promise<string>((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(request));
    let answer = '';
    socket.setTimeout(2000, () => { socket.destroy(); resolve(answer || 'no answer'); });
    socket.on('data', d => { answer += d; });
    socket.on('close', () => resolve(answer));
    socket.on('error', reject);
});
const post = (path: string, body: string) =>
    fetch(`http://127.0.0.1:${port}${path}${path.includes('?') ? '&' : '?'}t=${token}`, { method: 'POST', body });

describe('the remote server', () => {
    /** No token needed: it failed before the token was looked at. */
    it('refuses a request line that is not an address, and carries on', async () => {
        expect(await raw('GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n')).toMatch(/^HTTP\/1\.1 400/);
        expect(unhandled).not.toHaveBeenCalled();
        expect((await fetch(`http://127.0.0.1:${port}/api/status?t=${token}`)).status).toBe(200);
    });

    it.each(['null', '', 'not json', '[]'])('answers a body of %j as a bad request, not a fault', async body => {
        for (const path of ['/api/action', '/api/react', '/api/queue']) {
            expect((await post(path, body)).status, path).toBe(400);
        }
    });

    /** Each failure used to keep its reservation, until every upload was refused. */
    it('gives back what an upload that failed had reserved', async () => {
        const quiet = vi.spyOn(console, 'error').mockImplementation(() => { });
        saveUpload.mockRejectedValue(new Error('drive gone'));
        const declared = 190 * 1024 * 1024;
        for (let i = 0; i < 30; i++) {
            const answer = await raw(`POST /api/upload?name=a.jpg&t=${token} HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Length: ${declared}\r\n\r\n`);
            expect(answer, `upload ${i + 1}`).toMatch(/^HTTP\/1\.1 500/);
        }
        quiet.mockRestore();
    });
});
