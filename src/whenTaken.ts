/**
 * Finding dates in a search: "july 2019", "last summer", "2015-2018".
 */

/** In local time, as the camera wrote it. Months are 1 to 12. */
interface Day { year: number; month: number; day: number }
type Test = (day: Day) => boolean;

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const SEASONS: Record<string, number[]> = { winter: [12, 1, 2], spring: [3, 4, 5], summer: [6, 7, 8], autumn: [9, 10, 11], fall: [9, 10, 11] };

const YEAR = '(?:19|20)\\d\\d';
const FULL = MONTHS.join('|');
/** "Jan" and "mar" by themselves are the beginnings of other words, so these want a year or a day beside them. */
const MONTH = `(?:${FULL}|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\\.?`;
const SEASON = Object.keys(SEASONS).join('|');
const DAY = '(?:0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?';
const TO = '\\s*(?:-|–|—|to|until|till|through|and|&)\\s*';
const LIST = `${MONTH}(?:(?:${TO}|\\s*,\\s*|\\s+)${MONTH})*`;
/** What may stand before a date and goes with it. */
const SAID = '(?:(?:taken|in|on|from|during|of|the)\\s+)*';
const pattern = (text: string) => new RegExp(`(?<![\\p{L}\\p{N}])${SAID}${text}(?![\\p{L}\\p{N}])`, 'iu');

const monthOf = (word: string) => MONTHS.findIndex(m => m.startsWith(word.toLowerCase().slice(0, 3))) + 1;
const at = ({ year, month, day }: Day) => year * 10_000 + month * 100 + day;
const dayOf = (date: Date): Day => ({ year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() });
const between = (from: Date, to: Date): Test => {
    const [a, b] = [at(dayOf(from)), at(dayOf(to))];
    return day => at(day) >= a && at(day) <= b;
};
const inMonth = (year: number, month: number): Test => d => d.year === year && d.month === month;

/** "June, July and August", and "June to August". */
function monthsOf(list: string): Set<number> {
    const months = new Set<number>();
    const isRange = new RegExp(`^\\s*(?:-|–|—|to|until|till|through)\\s*$`, 'i');
    let last: { month: number; end: number } | null = null;
    for (const m of list.matchAll(new RegExp(MONTH, 'gi'))) {
        const month = monthOf(m[0]);
        if (last && isRange.test(list.slice(last.end, m.index))) for (let between: number = last.month; between !== month; between = between % 12 + 1) months.add(between);
        months.add(month);
        last = { month, end: m.index + m[0].length };
    }
    return months;
}

function lastSeason(name: string, now: Date): Test {
    const months = SEASONS[name];
    let year = now.getFullYear();
    /** The first of the month after it. */
    const end = () => new Date(year, months[2], 1);
    while (end() > now) year--;
    return between(new Date(end().getFullYear(), end().getMonth() - 3, 1), new Date(year, months[2], 0));
}

const daysAgo = (now: Date, days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);

function agoOf(count: number, unit: string, now: Date): Date {
    if (unit === 'day') return daysAgo(now, count);
    if (unit === 'week') return daysAgo(now, count * 7);
    const months = unit === 'month' ? count : count * 12;
    return new Date(now.getFullYear(), now.getMonth() - months, now.getDate());
}

/** Each takes one way of saying a date; the ones that say more come first, since they hold the others. */
const SAYINGS: [RegExp, (m: RegExpExecArray, now: Date) => Test][] = [
    // 2019-07-04, 2019-07
    [pattern(`(${YEAR})[-/.](0?[1-9]|1[0-2])(?:[-/.](0?[1-9]|[12]\\d|3[01]))?`), ([, y, m, d]) =>
        day => day.year === +y && day.month === +m && (!d || day.day === +d)],
    // before 2015, since July 2019
    [pattern(`(before|until|after|since)\\s+(?:(${MONTH})\\s+)?(${YEAR})`), ([, word, m, y]) => {
        const isAfter = /after|since/i.test(word);
        const first = m ? monthOf(m) : 1;
        const last = m ? first : 12;
        const [from, to] = [at({ year: +y, month: first, day: 1 }), at({ year: +y, month: last, day: 31 })];
        const isIn = /until|since/i.test(word);
        return day => (isAfter ? (isIn ? at(day) >= from : at(day) > to) : (isIn ? at(day) <= to : at(day) < from));
    }],
    // 2015-2018, between 2015 and 2018
    [pattern(`(?:between\\s+)?(${YEAR})${TO}(${YEAR})`), ([, a, b]) =>
        ({ year }) => year >= Math.min(+a, +b) && year <= Math.max(+a, +b)],
    // 4 July 2019, 4th of July
    [pattern(`(${DAY})\\s+(?:of\\s+)?(${MONTH})(?:,?\\s+(${YEAR}))?`), ([, d, m, y]) =>
        day => day.day === parseInt(d) && day.month === monthOf(m) && (!y || day.year === +y)],
    // July 4, 2019
    [pattern(`(${MONTH})\\s+(${DAY})(?:,?\\s+(${YEAR}))?`), ([, m, d, y]) =>
        day => day.day === parseInt(d) && day.month === monthOf(m) && (!y || day.year === +y)],
    // July 2019, June to August 2019
    [pattern(`(${LIST})(?:\\s+of)?,?\\s+(${YEAR})`), ([, list, y]) => {
        const months = monthsOf(list);
        return ({ year, month }) => year === +y && months.has(month);
    }],
    // summer 2019
    [pattern(`(${SEASON})(?:\\s+of)?\\s+(${YEAR})`), ([, season, y]) =>
        ({ year, month }) => year === +y && SEASONS[season.toLowerCase()].includes(month)],
    // the last 3 months
    [pattern('(?:last|past)\\s+(\\d{1,3})\\s+(day|week|month|year)s?'), ([, n, unit], now) => between(agoOf(+n, unit.toLowerCase(), now), now)],
    // last year, this month, last summer, last July
    [pattern(`(last|past|this)\\s+(week|month|year|${SEASON}|${FULL})`), ([, which, what], now) => {
        const word = what.toLowerCase();
        const isLast = which.toLowerCase() !== 'this';
        const today = dayOf(now);
        if (word === 'week') return isLast ? between(daysAgo(now, 7), now) : between(daysAgo(now, now.getDay()), now);
        if (word === 'year') return ({ year }) => year === today.year - Number(isLast);
        if (word === 'month') return inMonth(today.month === 1 && isLast ? today.year - 1 : today.year, (today.month - 1 - Number(isLast) + 12) % 12 + 1);
        if (word in SEASONS) return isLast ? lastSeason(word, now) : ({ year, month }) => year === today.year && SEASONS[word].includes(month);
        const month = monthOf(word);
        return inMonth(isLast && month >= today.month ? today.year - 1 : today.year, month);
    }],
    [pattern('(yesterday|today)'), ([, word], now) => {
        const day = daysAgo(now, Number(/yesterday/i.test(word)));
        return between(day, day);
    }],
    // the 1990s, the 90s
    [pattern("(19|20)?(\\d)0['’]?s"), ([, century, tens], now) => {
        const start = century ? +`${century}${tens}0` : 1900 + +tens * 10 + (1900 + +tens * 10 + 100 <= now.getFullYear() ? 100 : 0);
        return ({ year }) => year >= start && year < start + 10;
    }],
];

const LONE_YEARS = pattern(`(${YEAR}(?:(?:\\s*,\\s*|\\s+)${YEAR})*)`);
/** People are called April, May, June and Summer, so these wait until the names have been taken out. */
const LONE_MONTHS = pattern(`((?:${FULL}|${SEASON})(?:(?:${TO}|\\s*,\\s*|\\s+)(?:${FULL}|${SEASON}))*)`);

export type IsTaken = (file: { path: string; name: string }) => boolean;

/** 20190704, 2019-07-04: messaging apps take the date out of a photo and leave it in the name. */
const NAMED_DAY = /(?<!\d)((?:19|20)\d\d)([-_. ]?)(0[1-9]|1[0-2])\2(0[1-9]|[12]\d|3[01])(?!\d)/;

const passes = (test: Test, dates: ReadonlyMap<string, number>): IsTaken => ({ path, name }) => {
    const ms = dates.get(path);
    if (ms !== undefined && ms > 0 && test(dayOf(new Date(ms)))) return true;
    const said = NAMED_DAY.exec(name);
    return said !== null && test({ year: +said[1], month: +said[3], day: +said[4] });
};

/**
 * Takes the dates out of a search. `isLone` is the second pass, for a month or
 * a season by itself.
 */
export function datesIn(query: string, dates: ReadonlyMap<string, number>, now: Date, isLone: boolean): { tests: IsTaken[]; rest: string } {
    const tests: IsTaken[] = [];
    let rest = query;
    const take = (said: RegExp, read: (m: RegExpExecArray) => IsTaken) => {
        for (let m = said.exec(rest); m; m = said.exec(rest)) {
            tests.push(read(m));
            rest = `${rest.slice(0, m.index)} , ${rest.slice(m.index + m[0].length)}`;
        }
    };
    if (isLone) {
        take(LONE_MONTHS, ([, list]) => {
            const months = monthsOf(list.replace(new RegExp(SEASON, 'gi'), ' '));
            for (const [season] of list.matchAll(new RegExp(SEASON, 'gi'))) SEASONS[season.toLowerCase()].forEach(m => months.add(m));
            return passes(({ month }) => months.has(month), dates);
        });
        return { tests, rest };
    }
    for (const [said, read] of SAYINGS) take(said, m => passes(read(m, now), dates));
    take(LONE_YEARS, ([, list]) => {
        const years = list.split(/[\s,]+/).map(Number);
        const inName = new RegExp(`(?<!\\d)(?:${years.join('|')})(?!\\d)`);
        const isTaken = passes(({ year }) => years.includes(year), dates);
        return file => isTaken(file) || inName.test(file.name);
    });
    return { tests, rest };
}
