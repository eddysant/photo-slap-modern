import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Reads the stylesheets. The app had thirty font sizes from 0.48rem to 6rem
 * and the pixel face declared forty-one separate times, so the same kind of
 * thing — a window title, a hint, a badge — came out differently in every
 * window. Six sizes and two roles now (index.css); this keeps it that way.
 */
const css = fs.readFileSync(path.join(import.meta.dirname, '../src/App.css'), 'utf8');
const tokens = fs.readFileSync(path.join(import.meta.dirname, '../src/index.css'), 'utf8');

/** Sizes that are not type: the logo, the photo-frame clock, emoji and icon glyphs. */
const NOT_TYPE = new Set(['6rem', '3.2rem', '44px', '22px', '16px', '0']);

describe('the type scale', () => {
    it('defines six sizes and nothing below 10px', () => {
        const sizes = [...tokens.matchAll(/--text-[a-z0-9]+:\s*([\d.]+)rem/g)].map(m => parseFloat(m[1]));
        expect(sizes).toHaveLength(6);
        expect(Math.min(...sizes) * 16).toBeGreaterThanOrEqual(10);
    });

    it('is the only source of font sizes in the app stylesheet', () => {
        const strays = [...css.matchAll(/font-size:\s*([^;]+);/g)]
            .map(m => m[1].trim())
            .filter(v => !/^var\(--text-(xs|sm|md|lg|xl|2xl)\)$/.test(v) && !NOT_TYPE.has(v));
        expect(strays).toEqual([]);
    });

    it('uses one of the two roles for every font family', () => {
        const strays = [...css.matchAll(/font-family:\s*([^;]+);/g)]
            .map(m => m[1].trim())
            .filter(v => !['var(--font-display)', 'var(--font-body)', 'inherit'].includes(v));
        expect(strays).toEqual([]);
    });

    it('gives every window title the same treatment', () => {
        const rule = css.slice(css.indexOf('.dedupe-header > span:first-child,'));
        for (const sel of ['.settings-header > div > span', '.health-header > div > span', '.shortcuts-header > strong']) {
            expect(rule.slice(0, 300)).toContain(sel);
        }
    });

    it('keeps the looping effects behind the reduce-motion preference', () => {
        const gated = css.slice(css.indexOf('@media (prefers-reduced-motion: no-preference)'));
        expect(gated).toMatch(/title-glitch-in/);
        expect(gated).toMatch(/animation: float/);
        expect(gated).toMatch(/split-flicker/);
    });
});
