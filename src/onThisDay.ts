/**
 * On This Day: the photos taken around today's date in earlier years.
 *
 * Dates are the ones a date sort uses, so a file that carries none goes by
 * when it was last changed.
 */

/** Days either side of today. One day alone is empty most of the year. */
export const DAYS_AROUND = 3;

const DAY_MS = 86_400_000;
const YEAR_MS = 365.2425 * DAY_MS;

/** A local calendar day, as a day number: no clock changes, no time of day. */
const dayNumber = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS;

/** Today, as something that changes when the day does. */
export const dayKey = (now = new Date()) => `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;

/** How many years ago this was, and how many days off today's date; null when it is not from around this day. */
export function anniversary(taken: number | undefined, now: Date): { years: number; daysOff: number } | null {
    if (!taken || taken <= 0) return null;
    // The nearest one, so that New Year's Eve counts on New Year's Day.
    const years = Math.round((now.getTime() - taken) / YEAR_MS);
    if (years < 1) return null;
    const then = new Date(now.getFullYear() - years, now.getMonth(), now.getDate());
    const daysOff = Math.abs(dayNumber(new Date(taken)) - dayNumber(then));
    return daysOff <= DAYS_AROUND ? { years, daysOff } : null;
}

export const fromThisDay = <T extends { path: string }>(
    files: readonly T[], dates: Readonly<Record<string, number>>, now: Date,
): T[] => files.filter(f => anniversary(dates[f.path], now) !== null);

export function anniversaryLabel(taken: number | undefined, now: Date): string | null {
    const found = anniversary(taken, now);
    if (!found) return null;
    const ago = `${found.years} year${found.years === 1 ? '' : 's'} ago`;
    return found.daysOff === 0 ? `${ago} today` : `${ago} this week`;
}
