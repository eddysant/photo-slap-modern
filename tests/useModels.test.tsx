// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useModels } from '../src/hooks/useModels';

const NAMES = ['a', 'b'];
let answers: Record<string, (answer: { ok: boolean }) => void>;
let hear: (p: { name: string; share: number }) => void;
const mount = () => {
    answers = {};
    Object.assign(window, { api: {
        ensureModel: (name: string) => new Promise(done => { answers[name] = done; }),
        onModelProgress: (cb: typeof hear) => { hear = cb; return () => { hear = () => { }; }; },
    } });
    return renderHook(() => useModels(NAMES, true));
};
const say = (what: () => void) => act(async () => what());
afterEach(cleanup);

it('says how far all of them are together', async () => {
    const { result } = mount();
    await say(() => hear({ name: 'a', share: 0.5 }));
    expect(result.current.state).toEqual({ is: 'fetching', share: 0.25 });
    await say(() => hear({ name: 'other', share: 1 }));
    await say(() => answers.a({ ok: true }));
    expect(result.current.state).toEqual({ is: 'fetching', share: 0.5 });
});

it('is not taken back to fetching by word that comes late', async () => {
    const { result } = mount();
    await say(() => answers.a({ ok: true }));
    await say(() => answers.b({ ok: true }));
    expect(result.current.state.is).toBe('ready');
    await say(() => hear({ name: 'b', share: 0.9 }));
    expect(result.current.state.is).toBe('ready');
});

it('stays failed until it is asked again', async () => {
    const { result } = mount();
    await say(() => answers.a({ ok: false }));
    await say(() => hear({ name: 'a', share: 0.4 }));
    expect(result.current.state.is).toBe('failed');
    await say(() => result.current.tryAgain());
    expect(result.current.state.is).toBe('fetching');
});
