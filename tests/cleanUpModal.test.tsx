// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CleanUpModal } from '../src/components/CleanUpModal';

const ready: MediateStatus = { state: 'ready', command: '/opt/homebrew/bin/mediate', version: '0.29.0', unplayable: null };
const roots = ['/Photos/Summer', '/Photos/Winter'];
let status: MediateStatus;
let cleanUp: ReturnType<typeof vi.fn>;

beforeEach(() => {
    status = ready;
    cleanUp = vi.fn(async () => null);
    (window as any).api = { mediateStatus: async () => status, cleanUpWithMediate: cleanUp };
});
afterEach(cleanup);

const open = (props: Partial<React.ComponentProps<typeof CleanUpModal>> = {}) => render(
    <CleanUpModal isOpen roots={roots} rejectedCount={3} sessionOnly={false} onClose={() => { }} {...props} />,
);
const start = () => screen.findByRole('button', { name: /Open Terminal/ }) as Promise<HTMLButtonElement>;
const box = (name: RegExp) => screen.getByRole('checkbox', { name }) as HTMLInputElement;

describe('Clean up with mediate', () => {
    it('sends the open folders and what was chosen, once', async () => {
        open();
        const button = await start();
        fireEvent.click(box(/Tidy file names/));
        fireEvent.click(button);
        await waitFor(() => expect(cleanUp).toHaveBeenCalledWith(roots, { convert: true, rename: false, skipRejected: true }));
        expect(button.disabled).toBe(true); // the app is closing
    });

    it('needs something to do, and offers rejects only when converting', async () => {
        open();
        const button = await start();
        expect(box(/rejects \(3\)/).checked).toBe(true);
        fireEvent.click(box(/Convert photos/));
        expect(box(/rejects/).disabled).toBe(true);
        expect(box(/rejects/).checked).toBe(false);
        expect(button.disabled).toBe(false);
        fireEvent.click(box(/Tidy file names/));
        expect(button.disabled).toBe(true);
    });

    it('says how to get mediate instead of closing the app for nothing', async () => {
        status = { state: 'missing' };
        const { unmount } = open();
        await screen.findByText('brew install eddysant/tap/mediate');
        expect(screen.queryByRole('button', { name: /Open Terminal/ })).toBeNull();
        unmount();
        status = { state: 'old', version: '0.26.0' };
        open();
        await screen.findByText(/brew upgrade mediate/);
        expect(screen.getByText(/0\.26\.0/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: /Open Terminal/ })).toBeNull();
    });

    it('stays open with the reason when Terminal could not be opened', async () => {
        cleanUp.mockResolvedValue("Summer can't be reached.");
        open();
        const button = await start();
        fireEvent.click(button);
        expect((await screen.findByRole('alert')).textContent).toBe("Summer can't be reached.");
        expect(button.disabled).toBe(false);
    });

    it('warns about marks that are not saved, and formats it cannot show', async () => {
        const { unmount } = open();
        await start();
        expect(screen.queryByText(/this session only/)).toBeNull();
        expect(screen.queryByText(/can't show/)).toBeNull();
        unmount();
        status = { ...ready, unplayable: 'AVIF' };
        open({ sessionOnly: true, rejectedCount: null });
        await start();
        expect(screen.getByText(/this session only/)).toBeTruthy();
        expect(screen.getByText(/AVIF, which photo-slap can't show/)).toBeTruthy();
        expect(box(/rejects/).closest('label')?.textContent).not.toContain('(');
    });

    it('keeps its keys from the slide behind it, and closes on Escape', async () => {
        const behind = vi.fn(), onClose = vi.fn();
        window.addEventListener('keydown', behind);
        open({ onClose });
        await start();
        fireEvent.keyDown(document.body, { key: 'Backspace' });
        fireEvent.keyDown(document.body, { key: 'Escape' });
        window.removeEventListener('keydown', behind);
        expect(behind).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
