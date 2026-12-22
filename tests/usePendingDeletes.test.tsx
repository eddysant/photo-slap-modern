// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePendingDeletes } from '../src/hooks/usePendingDeletes';

afterEach(cleanup);

describe('quitting inside the undo window', () => {
    /**
     * They used to be sent one after another, each waiting for the last to be
     * answered — and the page is gone before the first answer comes back, so
     * a batch of three left two files where they were.
     */
    it('asks for the whole batch at once', () => {
        const deleteFile = vi.fn(() => new Promise(() => { })); // never answered
        (window as unknown as { api: unknown }).api = { deleteFile };
        const { result } = renderHook(() => usePendingDeletes({ onRemoved: () => { }, onRestored: () => { } }));
        const files = ['a', 'b', 'c'].map(n => ({ name: `${n}.jpg`, path: `/lib/${n}.jpg`, type: 'image' as const }));
        act(() => { result.current.requestDelete(files); });
        expect(deleteFile).not.toHaveBeenCalled();
        window.dispatchEvent(new Event('beforeunload'));
        expect(deleteFile.mock.calls).toEqual(files.map(f => [f.path]));
    });
});
