import { AnimatePresence, motion } from 'framer-motion';
import { FiActivity, FiFolder, FiLayers, FiPieChart, FiThumbsDown, FiUsers, FiWind, FiX } from 'react-icons/fi';
import { SETTINGS_PRESETS, type SettingsPresetName } from '../settingsPresets';
import type { MetadataStorage } from '../hooks/useLibraryMeta';
import {
    TRANSITION_LABELS, TRANSITION_SPEED_LABELS, TRANSITION_SPEED_NAMES,
    type TransitionSpeed, type TransitionStyle,
} from '../transitions';

export type MediaFilter = 'both' | 'photos' | 'videos';
export type ControlsPosition = 'bottom' | 'left';
/** How big the slideshow's control bar is drawn. Medium is the original size. */
export type ControlsSize = 'small' | 'medium' | 'large';
export type SortOrder = 'name' | 'date-desc' | 'date-asc';

interface SettingsMenuProps {
    isOpen: boolean;
    onClose: () => void;
    hasFiles: boolean;
    mediaFilter: MediaFilter;
    onMediaFilterChange: (filter: MediaFilter) => void;
    isShuffle: boolean;
    onToggleShuffle: () => void;
    shuffleProgress: { viewed: number; total: number };
    onResetShuffle: () => void;
    isSmart: boolean;
    onToggleSmart: () => void;
    isAmbientColor: boolean;
    onToggleAmbientColor: () => void;
    isSmartVideoEnabled: boolean;
    onToggleSmartVideo: () => void;
    isStretch: boolean;
    onToggleStretch: () => void;
    isKenBurns: boolean;
    onToggleKenBurns: () => void;
    isSubjectZoom: boolean;
    onToggleSubjectZoom: () => void;
    isUpscale: boolean;
    onToggleUpscale: () => void;
    isVideoUpscale: boolean;
    onToggleVideoUpscale: () => void;
    showUpscaleIcon: boolean;
    onToggleUpscaleIcon: () => void;
    isExifEnabled: boolean;
    onToggleExif: () => void;
    transitionStyle: TransitionStyle;
    onTransitionChange: (style: TransitionStyle) => void;
    transitionSpeed: TransitionSpeed;
    onTransitionSpeedChange: (speed: TransitionSpeed) => void;
    sortOrder: SortOrder;
    onSortChange: (order: SortOrder) => void;
    slideDuration: number;
    onDurationChange: (duration: number) => void;
    controlsPosition: ControlsPosition;
    onControlsPositionChange: (position: ControlsPosition) => void;
    controlsSize: ControlsSize;
    onControlsSizeChange: (size: ControlsSize) => void;
    quickMoveFolders: (string | null)[];
    onSetQuickMoveFolder: (slot: number, path: string | null) => void;
    showSlideTimer: boolean;
    onToggleSlideTimer: () => void;
    frameMode: boolean;
    onToggleFrameMode: () => void;
    autoPlayOnOpen: boolean;
    onToggleAutoPlayOnOpen: () => void;
    reopenOnLaunch: boolean;
    onToggleReopenOnLaunch: () => void;
    resumeSearch: boolean;
    onToggleResumeSearch: () => void;
    remoteEnabled: boolean;
    onToggleRemote: () => void;
    remoteUrl: string | null;
    remoteQr: string | null;
    favoritesOnly: boolean;
    onToggleFavoritesOnly: () => void;
    isThingSearch: boolean;
    onToggleThingSearch: () => void;
    isPeopleSearch: boolean;
    onTogglePeopleSearch: () => void;
    /** By when and where they were taken. */
    isPlaceSearch: boolean;
    onTogglePlaceSearch: () => void;
    /** Whether the searches by what and by who look in videos as well. */
    isVideoSearch: boolean;
    onToggleVideoSearch: () => void;
    /** What there is to say about searching by what, and by who, is in photos. */
    searchStatus: { text: string; tryAgain?: () => void }[];
    onThisDay: boolean;
    onToggleOnThisDay: () => void;
    tagFilter: string;
    onTagFilterChange: (tag: string) => void;
    tagNames: string[];
    cullingMode: boolean;
    onToggleCullingMode: () => void;
    metadataStorage: MetadataStorage;
    onMetadataStorageChange: (storage: MetadataStorage) => void;
    onApplyPreset: (name: SettingsPresetName) => void;
    onShowInFinder: () => void;
    onFindDuplicates: () => void;
    onScanHealth: () => void;
    onSpaceReport: () => void;
    onBadShots: () => void;
    onPeople: () => void;
    /** Absent where mediate cannot run, which is everywhere but macOS. */
    onCleanUp?: () => void;
    /** Notices that went past, newest first — including any held back behind an Undo. */
    recentNotices?: { message: string; at: number }[];
}

const Toggle = ({ checked, onChange, children }: { checked: boolean; onChange: () => void; children: React.ReactNode }) => (
    <label className="checkbox-control">
        <input type="checkbox" checked={checked} onChange={onChange} />
        <span>{children}</span>
    </label>
);

export function SettingsMenu(props: SettingsMenuProps) {
    return (
        <AnimatePresence>
            {props.isOpen && (
                <motion.aside
                    className="settings-menu"
                    initial={{ x: '100%' }}
                    animate={{ x: 0 }}
                    exit={{ x: '100%' }}
                    transition={{ type: 'spring', stiffness: 300, damping: 30 }}
                    aria-label="Options"
                >
                    <div className="settings-header">
                        <div><span>Options</span><small>Shape the current experience</small></div>
                        <button className="control-btn" onClick={props.onClose} aria-label="Close options"><FiX size={22} /></button>
                    </div>

                    <section className="settings-section preset-section">
                        <div className="settings-section-title">Quick presets</div>
                        <div className="preset-grid">
                            {(Object.keys(SETTINGS_PRESETS) as SettingsPresetName[]).map(name => (
                                <button key={name} className="preset-card" onClick={() => props.onApplyPreset(name)}>
                                    <strong>{name}</strong>
                                    <span>{SETTINGS_PRESETS[name].description}</span>
                                </button>
                            ))}
                        </div>
                    </section>

                    <section className="settings-section">
                        <div className="settings-section-title">Library & order</div>
                        <div className="settings-grid">
                            <label className="setting-item"><span className="setting-label">Media</span>
                                <select className="setting-control" value={props.mediaFilter} onChange={e => props.onMediaFilterChange(e.target.value as MediaFilter)}>
                                    <option value="both">Photos & Videos</option><option value="photos">Photos Only</option><option value="videos">Videos Only</option>
                                </select>
                            </label>
                            <label className="setting-item"><span className="setting-label">Sort</span>
                                <select className="setting-control" value={props.sortOrder} onChange={e => props.onSortChange(e.target.value as SortOrder)}>
                                    <option value="name">Name</option><option value="date-desc">Newest First</option><option value="date-asc">Oldest First</option>
                                </select>
                            </label>
                        </div>
                        <div className="toggle-grid">
                            <Toggle checked={props.isShuffle} onChange={props.onToggleShuffle}>No-repeat shuffle</Toggle>
                            <Toggle checked={props.favoritesOnly} onChange={props.onToggleFavoritesOnly}>Favorites only</Toggle>
                            <Toggle checked={props.onThisDay} onChange={props.onToggleOnThisDay}>On this day</Toggle>
                            <Toggle checked={props.isThingSearch} onChange={props.onToggleThingSearch}>Search by what's in photos</Toggle>
                            <Toggle checked={props.isPeopleSearch} onChange={props.onTogglePeopleSearch}>Search by who's in photos</Toggle>
                            <Toggle checked={props.isPlaceSearch} onChange={props.onTogglePlaceSearch}>Search by place and date</Toggle>
                            {(props.isThingSearch || props.isPeopleSearch) && <Toggle checked={props.isVideoSearch} onChange={props.onToggleVideoSearch}>Search in videos too</Toggle>}
                        </div>
                        {props.searchStatus.map(({ text, tryAgain }) => (
                            <p key={text} className="settings-help search-status">{text}{tryAgain && <> <button className="text-btn" onClick={tryAgain}>Try again</button></>}</p>
                        ))}
                        {props.isShuffle && (
                            <div className="shuffle-setting-progress">
                                <div><span>{props.shuffleProgress.viewed} of {props.shuffleProgress.total} viewed this cycle</span><button className="text-btn" onClick={props.onResetShuffle}>Reset history</button></div>
                                <progress max={Math.max(1, props.shuffleProgress.total)} value={props.shuffleProgress.viewed} />
                            </div>
                        )}
                        {props.tagNames.length > 0 && (
                            <label className="setting-item"><span className="setting-label">Tag filter</span>
                                <select className="setting-control" value={props.tagFilter} onChange={e => props.onTagFilterChange(e.target.value)}>
                                    <option value="">All Tags</option>{props.tagNames.map(tag => <option key={tag} value={tag}>{tag}</option>)}
                                </select>
                            </label>
                        )}
                    </section>

                    <section className="settings-section">
                        <div className="settings-section-title">Presentation</div>
                        <div className="toggle-grid">
                            <Toggle checked={props.isSmart} onChange={props.onToggleSmart}>Smart background</Toggle>
                            <Toggle checked={props.isStretch} onChange={props.onToggleStretch}>Fit edge to edge</Toggle>
                            <Toggle checked={props.isKenBurns} onChange={props.onToggleKenBurns}>Ken Burns motion</Toggle>
                            <Toggle checked={props.isSubjectZoom} onChange={props.onToggleSubjectZoom}>Zoom to subject</Toggle>
                            <Toggle checked={props.isUpscale} onChange={props.onToggleUpscale}>Upscale small photos</Toggle>
                            <Toggle checked={props.isVideoUpscale} onChange={props.onToggleVideoUpscale}>Upscale small videos</Toggle>
                            <Toggle checked={props.isExifEnabled} onChange={props.onToggleExif}>EXIF details</Toggle>
                            <Toggle checked={props.showSlideTimer} onChange={props.onToggleSlideTimer}>Timer bar</Toggle>
                            <Toggle checked={props.frameMode} onChange={props.onToggleFrameMode}>Photo frame overlay</Toggle>
                        </div>
                        {props.isSmart && <div className="nested-setting"><Toggle checked={props.isSmartVideoEnabled} onChange={props.onToggleSmartVideo}>Also blur video backgrounds</Toggle></div>}
                        {(props.isUpscale || props.isVideoUpscale) && <div className="nested-setting"><Toggle checked={props.showUpscaleIcon} onChange={props.onToggleUpscaleIcon}>Show an icon when upscaled</Toggle></div>}
                        {/* Fills the same space as the blur, so it only applies when that is off */}
                        {!props.isSmart && <Toggle checked={props.isAmbientColor} onChange={props.onToggleAmbientColor}>Ambient background colour</Toggle>}
                    </section>

                    <section className="settings-section">
                        <div className="settings-section-title">Playback & display</div>
                        <div className="settings-grid">
                            <label className="setting-item"><span className="setting-label">Transition</span>
                                <select className="setting-control" value={props.transitionStyle} onChange={e => props.onTransitionChange(e.target.value as TransitionStyle)}>
                                    {(Object.keys(TRANSITION_LABELS) as TransitionStyle[]).map(style => (
                                        <option key={style} value={style}>{TRANSITION_LABELS[style]}</option>
                                    ))}
                                </select>
                            </label>
                            <label className="setting-item"><span className="setting-label">Transition speed</span>
                                <select className="setting-control" value={props.transitionSpeed} onChange={e => props.onTransitionSpeedChange(e.target.value as TransitionSpeed)}>
                                    {TRANSITION_SPEED_NAMES.map(speed => (
                                        <option key={speed} value={speed}>{TRANSITION_SPEED_LABELS[speed]}</option>
                                    ))}
                                </select>
                            </label>
                            <label className="setting-item"><span className="setting-label">Photo duration</span>
                                <select className="setting-control" value={props.slideDuration} onChange={e => props.onDurationChange(parseInt(e.target.value))}>
                                    <option value={2000}>2 Seconds</option><option value={3000}>3 Seconds</option><option value={5000}>5 Seconds</option><option value={10000}>10 Seconds</option><option value={30000}>30 Seconds</option><option value={60000}>1 Minute</option>
                                </select>
                            </label>
                            <label className="setting-item"><span className="setting-label">Controls</span>
                                <select className="setting-control" value={props.controlsPosition} onChange={e => props.onControlsPositionChange(e.target.value as ControlsPosition)}>
                                    <option value="bottom">Bottom Center</option><option value="left">Left Side</option>
                                </select>
                            </label>
                            <label className="setting-item"><span className="setting-label">Controls size</span>
                                <select className="setting-control" value={props.controlsSize} onChange={e => props.onControlsSizeChange(e.target.value as ControlsSize)}>
                                    <option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option>
                                </select>
                            </label>
                        </div>
                        <div className="toggle-grid">
                            <Toggle checked={props.autoPlayOnOpen} onChange={props.onToggleAutoPlayOnOpen}>Auto-play on open</Toggle>
                            <Toggle checked={props.reopenOnLaunch} onChange={props.onToggleReopenOnLaunch}>Reopen last folder at launch</Toggle>
                            <Toggle checked={props.resumeSearch} onChange={props.onToggleResumeSearch}>Resume search at launch</Toggle>
                            <Toggle checked={props.remoteEnabled} onChange={props.onToggleRemote}>Phone remote (LAN)</Toggle>
                        </div>
                        {props.remoteEnabled && props.remoteUrl && (
                            <div className="remote-info">
                                {props.remoteQr && <img className="remote-qr" src={props.remoteQr} alt="Remote control QR code" />}
                                <div><div className="remote-url" title={props.remoteUrl}>{props.remoteUrl}</div><small>Same Wi-Fi network</small></div>
                            </div>
                        )}
                    </section>

                    <section className="settings-section">
                        <div className="settings-section-title">Review workflow</div>
                        <Toggle checked={props.cullingMode} onChange={props.onToggleCullingMode}>Photo culling mode</Toggle>
                        <p className="settings-help">Culling pauses playback and records Keep (K/Enter) or Reject (X) decisions without deleting files. Assign 1–5 star ratings from the review bar.</p>
                        <label className="setting-item"><span className="setting-label">Save tags &amp; favorites</span>
                            <select className="setting-control" value={props.metadataStorage} onChange={e => props.onMetadataStorageChange(e.target.value as MetadataStorage)}>
                                <option value="sidecar">In the library (.photo-slap.json)</option><option value="memory">This session only</option>
                            </select>
                        </label>
                        <p className="settings-help">Favorites, tags, ratings and culling decisions normally live in a hidden <code>.photo-slap.json</code> beside your photos. Session only writes nothing to your folders — existing files are still read, but anything you change is gone when you quit.</p>
                        <div className="setting-item">
                            <span className="setting-label">Quick-move folders · keys 1–3</span>
                            {props.quickMoveFolders.map((folder, i) => (
                                <div key={i} className="quick-move-row">
                                    <span className="quick-move-key">{i + 1}</span>
                                    <span className="quick-move-path" title={folder ?? ''}>{folder ? folder.split(/[/\\]/).pop() : 'Not set'}</span>
                                    <button className="text-btn" onClick={async () => { const dir = await window.api.pickDirectory(); if (dir) props.onSetQuickMoveFolder(i, dir); }}>Set</button>
                                    {folder && <button className="text-btn" onClick={() => props.onSetQuickMoveFolder(i, null)}>Clear</button>}
                                </div>
                            ))}
                        </div>
                    </section>

                    <section className="settings-section settings-tools">
                        <div className="settings-section-title">Library tools</div>
                        <div className="tool-grid">
                            {props.hasFiles && <button className="retro-button compact" onClick={props.onShowInFinder}><FiFolder /> Show in Finder</button>}
                            <button className="retro-button compact" onClick={props.onFindDuplicates}><FiLayers /> Find Duplicates</button>
                            <button className="retro-button compact" onClick={props.onBadShots}><FiThumbsDown /> Find Bad Shots</button>
                            <button className="retro-button compact" onClick={props.onPeople}><FiUsers /> People</button>
                            <button className="retro-button compact" onClick={props.onScanHealth}><FiActivity /> Library Health</button>
                            <button className="retro-button compact" onClick={props.onSpaceReport}><FiPieChart /> Space Report</button>
                            {props.onCleanUp && <button className="retro-button compact" onClick={props.onCleanUp}><FiWind /> Clean Up with mediate</button>}
                        </div>
                    </section>

                    {props.recentNotices && props.recentNotices.length > 0 && (
                        <section className="settings-section">
                            <div className="settings-section-title">Recent notices</div>
                            <ul className="recent-notices">
                                {props.recentNotices.map((n, i) => (
                                    <li key={`${n.at}-${i}`}>
                                        <time>{new Date(n.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
                                        {n.message}
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}
                </motion.aside>
            )}
        </AnimatePresence>
    );
}
