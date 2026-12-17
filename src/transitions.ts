import type { Variants, Transition } from 'framer-motion';

export type TransitionStyle =
    | 'fade' | 'slide' | 'zoom' | 'flip' | 'star' | 'crt'
    | 'crtOff' | 'vhs' | 'iris' | 'blinds' | 'random';

/** The concrete styles — everything `random` can actually pick from. */
export type ConcreteTransitionStyle = Exclude<TransitionStyle, 'random'>;

// Classic 5-point star, as [x, y] percentages of the slide box.
const STAR_POINTS = [
    [50, 0], [61, 35], [98, 35], [68, 57], [79, 91],
    [50, 70], [21, 91], [32, 57], [2, 35], [39, 35],
];

// Star scaled around the center. scale 0 = collapsed to a point,
// scale 4 = big enough that the star's inner edges clear the screen corners.
export const starPolygon = (scale: number) =>
    `polygon(${STAR_POINTS.map(([x, y]) => `${50 + (x - 50) * scale}% ${50 + (y - 50) * scale}%`).join(', ')})`;

/**
 * Venetian blinds: `count` horizontal slats, each open to `open` (0..1) of
 * its height, as one polygon. Every slat is four points and they are joined
 * along the left edge by zero-width runs, so the point count never changes —
 * which is what lets framer-motion interpolate one state into the other, the
 * same way the star's polygon does. Fully open, each slat overlaps the next
 * by a hair, or the seams show as lines of the slide underneath.
 */
export const BLIND_COUNT = 8;
export const blindsPolygon = (open: number, count = BLIND_COUNT) => {
    const pitch = 100 / count;
    const height = open >= 1 ? pitch + 0.2 : pitch * open;
    const points: string[] = [];
    for (let i = 0; i < count; i++) {
        const top = i * pitch;
        const bottom = Math.min(100, top + height);
        points.push(`0% ${top}%`, `100% ${top}%`, `100% ${bottom}%`, `0% ${bottom}%`);
    }
    return `polygon(${points.join(', ')})`;
};

/**
 * Iris: a circle from the centre. A circle's percentage radius is measured
 * against the box's diagonal over root two, so the corners sit at 70.7%;
 * 72% clears them with nothing to spare.
 */
export const irisCircle = (radius: number) => `circle(${radius}% at 50% 50%)`;
export const IRIS_OPEN = 72;

/**
 * The outgoing slide of a reveal (star, iris, blinds) stays fully visible
 * underneath while the new one is uncovered over it, and disappears only
 * once covered. `hideAfter` must outlast the reveal; tests hold every style
 * to that at every speed, because a slide hidden early turns any reveal
 * into a crossfade.
 */
const stayUnderneath = (hideAfter: number) => ({
    zIndex: 1,
    opacity: 0,
    transition: { duration: 0.01, delay: hideAfter },
});

export interface SlideTransition {
    variants: Variants;
    transition: Transition;
}

/**
 * Slide transitions as framer-motion variants. The `custom` value is the
 * navigation direction (1 = forward, -1 = backward); directional styles are
 * mirrored when going back. Passing direction through AnimatePresence's
 * `custom` prop (not baked into the exit prop at render time) is what keeps
 * the *outgoing* slide's exit correct when the direction just changed.
 */
export const slideTransitions: Record<ConcreteTransitionStyle, SlideTransition> = {
    fade: {
        variants: {
            enter: { opacity: 0 },
            center: { opacity: 1 },
            exit: { opacity: 0 },
        },
        transition: { duration: 0.3 },
    },
    slide: {
        variants: {
            enter: (dir: number) => ({ x: dir >= 0 ? '100%' : '-100%', opacity: 0 }),
            center: { x: 0, opacity: 1 },
            exit: (dir: number) => ({ x: dir >= 0 ? '-100%' : '100%', opacity: 0 }),
        },
        transition: { type: 'tween', duration: 0.4, ease: 'easeInOut' },
    },
    zoom: {
        variants: {
            enter: (dir: number) => ({ scale: dir >= 0 ? 0.8 : 1.2, opacity: 0 }),
            center: { scale: 1, opacity: 1 },
            exit: (dir: number) => ({ scale: dir >= 0 ? 1.2 : 0.8, opacity: 0 }),
        },
        transition: { duration: 0.4 },
    },
    flip: {
        variants: {
            enter: (dir: number) => ({ rotateY: dir >= 0 ? 90 : -90, opacity: 0 }),
            center: { rotateY: 0, opacity: 1 },
            exit: (dir: number) => ({ rotateY: dir >= 0 ? -90 : 90, opacity: 0 }),
        },
        transition: { duration: 0.5 },
    },
    /*
     * CRT power-on: the slide collapses to a horizontal line and snaps back
     * out, overshooting sideways the way an old tube did. Not directional — a
     * tube doesn't care which way you navigated.
     *
     * The glow is a fixed box-shadow on .slide-frame::before (App.css), faded
     * by --crt-glow. Animating the slide's own boxShadow repainted the whole
     * window-sized slide on every frame, and Chromium's GPU process held on to
     * the discarded tiles: ~115MB more GPU memory for as long as the show ran.
     */
    crt: {
        variants: {
            enter: { scaleY: 0.004, scaleX: 1.4, opacity: 1, '--crt-glow': 1 },
            center: { scaleY: 1, scaleX: 1, opacity: 1, '--crt-glow': 0 },
            exit: { scaleY: 0.004, scaleX: 1.4, opacity: 0, '--crt-glow': 1 },
        },
        transition: { duration: 0.42, ease: [0.16, 1, 0.3, 1] },
    },
    /*
     * CRT power-off, the other half of the tube: the old picture is pulled
     * into a bright line, the line into a dot, and the dot goes out; then the
     * next picture flickers on. Keyframes rather than three variants, because
     * the line and the dot are moments in one exit, not states to rest in.
     * Not directional.
     */
    crtOff: {
        variants: {
            enter: { opacity: 0, scaleX: 1, scaleY: 1, '--crt-flash': 0 },
            center: {
                opacity: [0, 1, 0.35, 1],
                scaleX: 1,
                scaleY: 1,
                transition: { duration: 0.3, times: [0, 0.3, 0.55, 1], ease: 'linear' },
            },
            exit: {
                scaleY: [1, 0.006, 0.006],
                scaleX: [1, 1, 0],
                opacity: [1, 1, 0],
                // The picture burns out to white as it collapses, so the line
                // and the dot are bright rather than a sliver of the photo.
                // A white layer (.slide-frame::after in App.css) reads this;
                // a box-shadow glow does not work here, because the squash
                // scales the shadow down to nothing along with the slide.
                '--crt-flash': [0, 1, 1],
                transition: { duration: 0.42, times: [0, 0.55, 1], ease: 'easeIn' },
            },
        },
        transition: { duration: 0.3 },
    },
    /*
     * VHS tracking glitch: the new picture arrives in torn horizontal bands
     * that jump about before the tape locks on. The bands are clip-path
     * insets, and the tear is a sideways jitter with a skew. A colour fringe
     * would have been the obvious touch, but a box-shadow fringe on a slide
     * that fills the window sits entirely off-screen, and `filter` does not
     * animate here (see the CRT note in CLAUDE.md). Not directional.
     */
    vhs: {
        variants: {
            enter: { opacity: 0, x: 0, skewX: 0, clipPath: 'inset(0% 0% 0% 0%)' },
            center: {
                opacity: [0, 1, 1, 1, 1, 1],
                x: [-40, 26, -14, 8, -3, 0],
                skewX: [14, -9, 6, -3, 1, 0],
                clipPath: [
                    'inset(38% 0% 44% 0%)',
                    'inset(8% 0% 62% 0%)',
                    'inset(55% 0% 12% 0%)',
                    'inset(0% 0% 35% 0%)',
                    'inset(0% 0% 6% 0%)',
                    'inset(0% 0% 0% 0%)',
                ],
                transition: { duration: 0.5, ease: 'linear' },
            },
            exit: { opacity: 0, x: 24, skewX: -10, transition: { duration: 0.12 } },
        },
        transition: { duration: 0.5 },
    },
    /*
     * Iris: the silent-film circle, opening from the middle over the old
     * slide. A reveal like the star: both slides mounted (presenceModeFor),
     * the old one held underneath until covered. Not directional.
     */
    iris: {
        variants: {
            enter: { clipPath: irisCircle(0), zIndex: 2 },
            center: { clipPath: irisCircle(IRIS_OPEN), zIndex: 2 },
            exit: stayUnderneath(0.6),
        },
        transition: { duration: 0.55, ease: 'easeInOut' },
    },
    /*
     * Venetian blinds: the slats open together over the old slide. A reveal,
     * like the iris. Not directional — blinds open the same way whichever way
     * you came.
     */
    blinds: {
        variants: {
            enter: { clipPath: blindsPolygon(0), zIndex: 2 },
            center: { clipPath: blindsPolygon(1), zIndex: 2 },
            exit: stayUnderneath(0.6),
        },
        transition: { duration: 0.55, ease: 'easeInOut' },
    },
    // Star wipe: the incoming slide is revealed through a growing star
    // while the outgoing slide stays fully visible underneath. Requires
    // AnimatePresence mode "sync" so both slides are mounted at once.
    // Do NOT add an opacity fade to enter/center — it degrades the wipe
    // into a crossfade. Not directional (a star grows the same both ways).
    star: {
        variants: {
            enter: { clipPath: starPolygon(0), zIndex: 2 },
            center: { clipPath: starPolygon(4), zIndex: 2 },
            exit: {
                zIndex: 1,
                // Stay visible under the wipe, then disappear once fully covered.
                opacity: 0,
                transition: { duration: 0.01, delay: 0.65 },
            },
        },
        transition: { duration: 0.6, ease: 'easeInOut' },
    },
};

/**
 * How fast a transition runs, as a multiplier on every duration and delay in
 * it. The styles above carry the timings that look right at `normal`; a
 * faster setting scales them rather than replacing them, so a new style only
 * has to state its own natural timing once.
 *
 * Scaling **everything** is the point. The star wipe's outgoing slide hides
 * itself on a delay that has to outlast the wipe covering it (see the `star`
 * variant); scaling the duration alone would uncover the slide underneath
 * mid-wipe, which is the crossfade bug the star was written to avoid.
 */
export const TRANSITION_SPEEDS = {
    normal: 1,
    fast: 0.6,
    faster: 0.35,
    instant: 0.15,
} as const;

export type TransitionSpeed = keyof typeof TRANSITION_SPEEDS;

export const TRANSITION_SPEED_NAMES = Object.keys(TRANSITION_SPEEDS) as TransitionSpeed[];

/**
 * How each speed reads in the options panel. It lives beside the multipliers
 * rather than in the component, both because a component file may not export
 * values (react-refresh) and because a speed then cannot be added without
 * being named.
 */
export const TRANSITION_SPEED_LABELS: Record<TransitionSpeed, string> = {
    normal: 'Normal',
    fast: 'Fast',
    faster: 'Faster',
    instant: 'Nearly instant',
};

/** Scale the timings of one timing object, leaving easing and type alone. */
function scaleTiming(timing: Transition, factor: number): Transition {
    const scaled: Record<string, unknown> = { ...timing };
    for (const key of ['duration', 'delay'] as const) {
        const value = (timing as Record<string, unknown>)[key];
        if (typeof value === 'number') scaled[key] = value * factor;
    }
    return scaled as Transition;
}

/**
 * The same transition, run at `speed`.
 *
 * `normal` returns the original object rather than a copy: it is the default,
 * and framer-motion reads `variants` when the incoming slide mounts, so
 * handing it an identical-but-new object every render is work for nothing.
 * A function variant (the directional styles take the nav direction) is
 * passed through untouched — none of them carry their own timing, and
 * calling one here would mean guessing a direction.
 */
export function scaleSlideTransition(
    base: SlideTransition,
    speed: TransitionSpeed,
): SlideTransition {
    const factor = TRANSITION_SPEEDS[speed];
    if (!factor || factor === 1) return base;

    const variants: Variants = {};
    for (const [name, variant] of Object.entries(base.variants)) {
        if (typeof variant !== 'object' || variant === null) {
            variants[name] = variant;
            continue;
        }
        const { transition, ...rest } = variant as Record<string, unknown>;
        variants[name] = transition
            ? { ...rest, transition: scaleTiming(transition as Transition, factor) }
            : variant;
    }

    return { variants, transition: scaleTiming(base.transition, factor) };
}

export const CONCRETE_TRANSITIONS: ConcreteTransitionStyle[] =
    Object.keys(slideTransitions) as ConcreteTransitionStyle[];

/**
 * Resolve the configured style to the one a given slide should actually use.
 *
 * `random` picks per slide, avoiding an immediate repeat so a long slideshow
 * doesn't land on the same wipe twice in a row (which is the monotony the
 * setting exists to break). Anything else resolves to itself.
 */
export function resolveTransition(
    style: TransitionStyle,
    previous: ConcreteTransitionStyle | null,
    random: () => number = Math.random,
): ConcreteTransitionStyle {
    if (style !== 'random') return style;
    const pool = CONCRETE_TRANSITIONS.filter(name => name !== previous);
    return pool[Math.floor(random() * pool.length)] ?? CONCRETE_TRANSITIONS[0];
}

/**
 * AnimatePresence mode for a given transition. The star wipe needs both
 * slides mounted at once ("sync") so the outgoing one stays visible under the
 * growing clip-path; everything else reads better with the outgoing slide
 * gone first ("wait").
 */
export const REVEAL_TRANSITIONS: readonly ConcreteTransitionStyle[] = ['star', 'iris', 'blinds'];
export const presenceModeFor = (style: ConcreteTransitionStyle): 'sync' | 'wait' =>
    (REVEAL_TRANSITIONS.includes(style) ? 'sync' : 'wait');

/**
 * How each style reads in the options panel, in the order it is offered.
 * Here rather than in the component for the same reasons as the speeds, and
 * so a style cannot be added without being offered: the menu is built from
 * this, and a test holds it to every style there is.
 */
export const TRANSITION_LABELS: Record<TransitionStyle, string> = {
    fade: 'Fade',
    slide: 'Slide',
    zoom: 'Zoom',
    flip: 'Flip',
    star: 'Star Wipe',
    iris: 'Iris',
    blinds: 'Venetian Blinds',
    crt: 'CRT Power-On',
    crtOff: 'CRT Power-Off',
    vhs: 'VHS Glitch',
    random: 'Surprise Me',
};
