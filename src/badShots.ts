import type { Quality } from './quality';

/**
 * Which photos look like shots that went wrong. A guess every time: soft
 * focus can be meant, and so can a dark room. So nothing here is ever picked
 * for the user, only put in front of them, likeliest first.
 */

export const SHOT_KINDS = ['blurry', 'dark', 'blank', 'screenshot'] as const;
export type ShotKind = (typeof SHOT_KINDS)[number];

export const KIND_TITLE: Record<ShotKind, string> = {
    blurry: 'Blurry',
    dark: 'Too dark',
    blank: 'Nothing in it',
    screenshot: 'Screenshots',
};

export const KIND_NOTE: Record<ShotKind, string> = {
    blurry: 'Blurriest first. Some will be soft on purpose.',
    dark: 'Nearly black all over. Some will be a dark room or a night sky.',
    blank: 'One flat colour: a pocket, a wall, a finger over the lens.',
    screenshot: 'Going by the name, or a PNG the exact size of an iPhone or iPad screen.',
};

/**
 * From 900 ordinary photos off Flickr and copies of them blurred on purpose:
 * this finds 99% of the clearly out of focus, 4 in 5 of the shaken and a third
 * of the slightly soft, and suggests 2% of the photos nobody blurred.
 */
const BLURRY = 46;
/** Brightest 2% of the photo, of 255. */
const DARK = 32;
/** Spread of brightness, of 255. */
const BLANK = 8;

const SCREENSHOT_NAME = new RegExp([
    'screen[ _-]?shots?', 'screen[ _-]?capture', 'screengrab', 'bildschirmfoto', "capture d.?écran",
    'captura de (pantalla|ecrã|tela)', 'schermata', 'schermafbeelding', 'skärmavbild', 'skärmbild', 'zrzut ekranu',
    'снимок экрана', 'スクリーンショット', '스크린샷', '屏幕快照', '截屏', '截圖',
].join('|'), 'i');

/** iPhone and iPad screens in pixels, upright. Sizes other pictures commonly have are left out. */
const SCREENS = new Set([
    '640x1136', '750x1334', '828x1792', '1125x2436', '1170x2532', '1179x2556', '1206x2622', '1242x2208', '1242x2688',
    '1260x2736', '1284x2778', '1290x2796', '1320x2868',
    '1488x2266', '1536x2048', '1620x2160', '1640x2360', '1668x2224', '1668x2388', '1668x2420', '2048x2732', '2064x2752',
]);

const nameOf = (path: string) => path.split(/[/\\]/).pop() ?? path;

export const isPng = (path: string) => /\.png$/i.test(path);

export function isScreenshot(path: string, size?: { w: number; h: number }): boolean {
    // macOS hands accents over in two pieces.
    if (SCREENSHOT_NAME.test(nameOf(path).normalize('NFC'))) return true;
    return isPng(path) && size !== undefined && SCREENS.has(`${Math.min(size.w, size.h)}x${Math.max(size.w, size.h)}`);
}

export function kindOf([blur, brightest, spread]: Quality): Exclude<ShotKind, 'screenshot'> | null {
    if (brightest < DARK) return 'dark';
    if (blur === null || spread < BLANK) return 'blank';
    return blur >= BLURRY ? 'blurry' : null;
}

export type Suggestions = Record<ShotKind, string[]>;

export const NO_SUGGESTIONS: Suggestions = { blurry: [], dark: [], blank: [], screenshot: [] };

/** Each kind with the likeliest first; screenshots by name, so a run of them stays together. */
export function suggest(screenshots: Iterable<string>, looked: ReadonlyMap<string, Quality>, isKept: (path: string) => boolean): Suggestions {
    const out: Suggestions = { blurry: [], dark: [], blank: [], screenshot: [] };
    const shots = new Set(screenshots);
    out.screenshot = [...shots].filter(path => !isKept(path)).sort();
    for (const [path, quality] of looked) {
        const kind = shots.has(path) ? null : kindOf(quality);
        if (kind !== null && !isKept(path)) out[kind].push(path);
    }
    const by = (value: (q: Quality) => number) => (a: string, b: string) =>
        value(looked.get(a)!) - value(looked.get(b)!) || (a < b ? -1 : 1);
    out.blurry.sort(by(q => -(q[0] ?? 0)));
    out.dark.sort(by(q => q[1]));
    out.blank.sort(by(q => q[2]));
    return out;
}

export const countOf = (found: Suggestions) => SHOT_KINDS.reduce((n, kind) => n + found[kind].length, 0);

export const without = (found: Suggestions, gone: ReadonlySet<string>): Suggestions => ({
    blurry: found.blurry.filter(p => !gone.has(p)),
    dark: found.dark.filter(p => !gone.has(p)),
    blank: found.blank.filter(p => !gone.has(p)),
    screenshot: found.screenshot.filter(p => !gone.has(p)),
});

/** What is marked and is still the file that was looked at, going by its stamp then and now. */
export function stillTheSame(paths: readonly string[], then: ReadonlyMap<string, string>, now: Record<string, string>): string[] {
    return paths.filter(path => then.has(path) && then.get(path) === now[path]);
}
