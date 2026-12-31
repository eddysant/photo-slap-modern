import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { searchStatus } from '../src/searchStatus';
import { SettingsMenu } from '../src/components/SettingsMenu';
import { TRANSITION_LABELS, TRANSITION_SPEED_LABELS, TRANSITION_SPEED_NAMES } from '../src/transitions';

const noop = () => {};

type Props = React.ComponentProps<typeof SettingsMenu>;

const render = (overrides: Partial<Props> = {}) => {
    const props: Props = {
        isOpen: true, onClose: noop, hasFiles: false, mediaFilter: 'both', onMediaFilterChange: noop,
        isShuffle: false, onToggleShuffle: noop, shuffleProgress: { viewed: 0, total: 0 }, onResetShuffle: noop,
        isSmart: false, onToggleSmart: noop, isAmbientColor: false, onToggleAmbientColor: noop,
        isSmartVideoEnabled: true, onToggleSmartVideo: noop, isStretch: false, onToggleStretch: noop,
        isKenBurns: false, isSubjectZoom: false, onToggleSubjectZoom: noop, isUpscale: false, onToggleUpscale: noop, isVideoUpscale: false, onToggleVideoUpscale: noop, showUpscaleIcon: true, onToggleUpscaleIcon: noop, onToggleKenBurns: noop, isExifEnabled: false, onToggleExif: noop,
        transitionStyle: 'fade', onTransitionChange: noop, sortOrder: 'name', onSortChange: noop,
        transitionSpeed: 'normal', onTransitionSpeedChange: noop,
        slideDuration: 3000, onDurationChange: noop, controlsPosition: 'bottom', onControlsPositionChange: noop, controlsSize: 'medium', onControlsSizeChange: noop,
        quickMoveFolders: [null, null, null], onSetQuickMoveFolder: noop, showSlideTimer: true, onToggleSlideTimer: noop,
        frameMode: false, onToggleFrameMode: noop, autoPlayOnOpen: false, onToggleAutoPlayOnOpen: noop, reopenOnLaunch: false, onToggleReopenOnLaunch: noop,
        resumeSearch: false, onToggleResumeSearch: noop,
        remoteEnabled: false, onToggleRemote: noop, remoteUrl: null, remoteQr: null,
        favoritesOnly: false, onToggleFavoritesOnly: noop, isThingSearch: false, isPeopleSearch: false, isPlaceSearch: false, onTogglePlaceSearch: () => {}, isVideoSearch: false, onToggleVideoSearch: noop, searchStatus: [], onToggleThingSearch: noop, onTogglePeopleSearch: noop, onPeople: noop, onThisDay: false, onToggleOnThisDay: noop, tagFilter: '', onTagFilterChange: noop, tagNames: [],
        cullingMode: false, onToggleCullingMode: noop,
        metadataStorage: 'sidecar', onMetadataStorageChange: noop,
        onApplyPreset: noop, onShowInFinder: noop, onFindDuplicates: noop, onScanHealth: noop, onSpaceReport: () => {}, onBadShots: () => {},
    };
    return renderToStaticMarkup(<SettingsMenu {...props} {...overrides} />);
};

describe('options menu organization', () => {
    it('groups controls by workflow in a predictable order', () => {
        const html = render();
        const headings = ['Quick presets', 'Library &amp; order', 'Presentation', 'Playback &amp; display', 'Review workflow', 'Library tools'];
        let previous = -1;
        for (const heading of headings) {
            const index = html.indexOf(heading);
            expect(index).toBeGreaterThan(previous);
            previous = index;
        }
    });
});

describe('library tools', () => {
    it('offers mediate only where it can run', () => {
        expect(render()).not.toContain('Clean Up with mediate');
        expect(render({ onCleanUp: noop })).toContain('Clean Up with mediate');
    });
});

describe('what the options say about the searches', () => {
    it('says how many files know where they were taken, once they have been read', () => {
        const said = (places: Parameters<typeof searchStatus>[2]) => searchStatus(null, null, places).map(s => s.text).join(' ');
        expect(said(null)).not.toContain('where they were taken');
        expect(said({ located: null, of: 2000 })).not.toContain('where they were taken');
        expect(said({ located: 340, of: 2000 })).toContain('340 of 2,000 photos and videos say where they were taken.');
    });
});

describe('upscaling', () => {
    it('offers the icon only while something can be upscaled', () => {
        expect(render()).not.toContain('Show an icon when upscaled');
        expect(render({ isUpscale: true })).toContain('Show an icon when upscaled');
        expect(render({ isVideoUpscale: true })).toContain('Show an icon when upscaled');
    });
});

describe('metadata storage control', () => {
    it('offers every transition style, by name', () => {
        const html = render();
        for (const [style, label] of Object.entries(TRANSITION_LABELS)) {
            expect(html, style).toContain(`<option value="${style}"`);
            expect(html, style).toContain(`>${label}</option>`);
        }
    });

    it('offers both places metadata can live', () => {
        const html = render();
        expect(html).toContain('Save tags &amp; favorites');
        expect(html).toContain('value="sidecar"');
        expect(html).toContain('value="memory"');
    });

    it('shows the mode that is actually in effect', () => {
        expect(render({ metadataStorage: 'memory' })).toContain('<option value="memory" selected="">');
        expect(render({ metadataStorage: 'sidecar' })).toContain('<option value="sidecar" selected="">');
    });

    /**
     * Session-only metadata is lost on quit. That is the whole trade and the
     * user has to be able to read it before choosing, not discover it after.
     */
    it('says plainly that session-only changes do not survive a quit', () => {
        expect(render()).toMatch(/gone when you quit/);
    });

    it('names the file it would otherwise write', () => {
        expect(render()).toContain('.photo-slap.json');
    });
});

describe('transition speed control', () => {
    it('offers every speed, labelled, next to the transition itself', () => {
        const html = render();
        expect(html).toContain('Transition speed');
        for (const speed of TRANSITION_SPEED_NAMES) {
            expect(html).toContain(`value="${speed}"`);
            expect(html).toContain(TRANSITION_SPEED_LABELS[speed]);
        }
        // It is a presentation choice, so it belongs with Transition rather
        // than off in another section.
        expect(html.indexOf('Transition speed')).toBeGreaterThan(html.indexOf('Playback &amp; display'));
    });

    it('shows the speed currently in force', () => {
        const html = render({ transitionSpeed: 'faster' });
        expect(html).toMatch(/<option[^>]*value="faster"[^>]*selected/);
    });
});

describe('recent notices', () => {
    it('lists what went past, and hides the section when there is nothing', () => {
        expect(render({ recentNotices: [] })).not.toContain('Recent notices');
        const html = render({ recentNotices: [{ message: "Skipping b.jpg — it can't be displayed", at: Date.UTC(2026, 0, 1, 15, 4) }] });
        expect(html).toContain('Recent notices');
        expect(html).toContain('Skipping b.jpg');
    });
});
