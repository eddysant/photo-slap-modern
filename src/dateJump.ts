/**
 * Jumping through a large grid by month.
 *
 * With tens of thousands of photos the grid is a long scroll, and "last
 * summer" is somewhere in it. The grid lists every month its photos were
 * taken in, and choosing one lands on the first photo of that month in the
 * grid's own order — whatever that order is. Under a date sort the month is
 * contiguous and this is a timeline; under a name sort it is the first photo
 * from that month the grid shows, which is still the answer to "take me to
 * July". Dates are the same ones a date sort uses: EXIF date taken, falling
 * back to the file's modification time.
 */

export interface MonthJump {
    /** `YYYY-MM`, in local time — the month the photo was taken in where it was looked at. */
    key: string;
    year: number;
    /** 0-11. */
    month: number;
    /** How many of the grid's files are from this month. */
    count: number;
    /** Where the first of them sits in the grid's list. */
    firstPos: number;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const monthName = (month: number) => MONTHS[month] ?? '';
export const monthKey = (ms: number) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
export const monthLabel = (ms: number) => {
    const d = new Date(ms);
    return `${monthName(d.getMonth())} ${d.getFullYear()}`;
};

/**
 * Every month among these files, newest first, each with its first position
 * in the list. Files with no date are left out rather than filed under 1970.
 */
export function monthJumps(list: { file: MediaFile }[], dates: Record<string, number>): MonthJump[] {
    const byKey = new Map<string, MonthJump>();
    list.forEach(({ file }, pos) => {
        const ms = dates[file.path];
        if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return;
        const key = monthKey(ms);
        const hit = byKey.get(key);
        if (hit) { hit.count++; return; }
        const d = new Date(ms);
        byKey.set(key, { key, year: d.getFullYear(), month: d.getMonth(), count: 1, firstPos: pos });
    });
    return [...byKey.values()].sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
}

/** The jumps grouped by year, newest year first, for the menu's sections. */
export function byYear(jumps: MonthJump[]): { year: number; months: MonthJump[] }[] {
    const years = new Map<number, MonthJump[]>();
    for (const j of jumps) {
        if (!years.has(j.year)) years.set(j.year, []);
        years.get(j.year)!.push(j);
    }
    return [...years.entries()].map(([year, months]) => ({ year, months }));
}
