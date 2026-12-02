import { describe, it, expect } from 'vitest';
import { scanEta, formatRemaining } from '../src/scanEta';

describe('scanEta', () => {
    it('promises nothing in the first few seconds', () => {
        expect(scanEta(50, 1000, 1000)).toEqual({ rate: null, remainingMs: null, label: '50 / 1,000 · working out how long…' });
    });

    it('promises nothing on a handful of files', () => {
        expect(scanEta(5, 1000, 10_000).remainingMs).toBeNull();
    });

    it('extrapolates the average rate so far', () => {
        const eta = scanEta(100, 1100, 10_000); // 10 files/s, 1000 to go
        expect(eta.rate).toBe(10);
        expect(eta.remainingMs).toBe(100_000);
        expect(eta.label).toBe('100 / 1,100 · 10 files/s · about 2 min left');
    });

    it('shows a slow rate with a decimal, so it does not read as zero', () => {
        expect(scanEta(20, 1000, 40_000).label).toMatch(/0\.5 files\/s/);
    });

    it('stops estimating once the scan is done', () => {
        expect(scanEta(1000, 1000, 60_000)).toEqual({ rate: null, remainingMs: null, label: '1,000 / 1,000' });
    });

    it('reads a library-sized scan in hours', () => {
        // 50,000 photos at 8 a second
        expect(scanEta(800, 50_800, 100_000).label).toBe('800 / 50,800 · 8.0 files/s · about 1 h 44 min left');
    });
});

describe('formatRemaining', () => {
    it('rounds to something a person would say', () => {
        expect(formatRemaining(30_000)).toBe('less than a minute left');
        expect(formatRemaining(90_000)).toBe('about 2 min left');
        expect(formatRemaining(3_600_000)).toBe('about 1 h left');
        expect(formatRemaining(5_400_000)).toBe('about 1 h 30 min left');
    });
});
