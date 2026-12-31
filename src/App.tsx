import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { FiSettings, FiPlay, FiPause, FiSkipBack, FiSkipForward, FiTrash2, FiVolume2, FiVolumeX, FiGrid, FiHeart, FiCheck, FiFolder, FiX, FiChevronsUp } from 'react-icons/fi'
import './App.css'
import { DedupeModal } from './components/DedupeModal'
import { FrameOverlay } from './components/FrameOverlay'
import { GridView } from './components/GridView'
import { IntroScreen } from './components/IntroScreen'
import { LibraryHealthModal } from './components/LibraryHealthModal'
import { SpaceReportModal } from './components/SpaceReportModal'
import { BadShotsModal } from './components/BadShotsModal'
import { CleanUpModal } from './components/CleanUpModal'
import { TagEditor } from './components/TagEditor'
import { SettingsMenu, MediaFilter, ControlsPosition, ControlsSize, SortOrder } from './components/SettingsMenu'
import { ShortcutsOverlay } from './components/ShortcutsOverlay'
import { Toast } from './components/Toast'
import { SlidePhoto } from './components/SlidePhoto'
import { VideoUpscaler } from './components/VideoUpscaler'
import { ZoomPan } from './components/ZoomPan'
import { useAmbientColor } from './hooks/useAmbientColor'
import { useImagePreloader } from './hooks/useImagePreloader'
import { useLibraryMeta, type MetadataMove, type MetadataStorage } from './hooks/useLibraryMeta'
import {
  usePendingDeletes, UNDO_WINDOW_MS, trashFailureMessage, type RestoreReason,
} from './hooks/usePendingDeletes'
import { deleteNotice, type BlockedDelete } from './trashBlock'
import { useRemote } from './hooks/useRemote'
import { useShuffleCycle } from './hooks/useShuffleCycle'
import { useSlideNavigation } from './hooks/useSlideNavigation'
import { useVideoElement } from './hooks/useVideoElement'
import { usePlayableList } from './hooks/usePlayableList'
import { useShowSearch } from './hooks/useShowSearch'
import { useKeptSearch } from './hooks/useKeptSearch'
import { useSlideDecorations } from './hooks/useSlideDecorations'
import { useShownPhotos } from './hooks/useShownPhotos'
import { useSlideBox, useSlideSource } from './hooks/useSlideSource'
import { useThings } from './hooks/useThings'
import { usePeople } from './hooks/usePeople'
import { useWhenAndWhere } from './hooks/useWhenAndWhere'
import { PeopleModal } from './components/PeopleModal'
import { searchStatus } from './searchStatus'
import { useSubjects } from './hooks/useSubjects'
import { useUpscaled } from './hooks/useUpscaled'
import { useVideoUpscaling } from './hooks/useVideoUpscaling'
import { useSlideZoom } from './hooks/useSlideZoom'
import { createSlideTrace, type TraceCause } from './slideTrace'
import { useToday } from './hooks/useToday'
import { useToast } from './hooks/useToast'
import { useSlideshowPlayback } from './hooks/useSlideshowPlayback'
import { useLibraryOutage } from './hooks/useLibraryOutage'
import { folderWaitMessage, useFolderWait } from './hooks/useFolderWait'
import { usePersistedState } from './hooks/usePersistedState'
import { useResumePositions } from './hooks/useResumePositions'
import { anniversaryLabel } from './onThisDay'
import { clampIndex, sortPlayable } from './playlist'
import {
  slideTransitions, presenceModeFor, resolveTransition, scaleSlideTransition,
  type ConcreteTransitionStyle, type TransitionStyle, type TransitionSpeed,
} from './transitions'
import { getFileUrl, getDisplayUrl, isUpscaledUrl } from './utils'
import { setMediaVersion } from './mediaVersions'
import { folderLabel, moveFailure, moveReport } from './quickMove'
import { canUndoMove, undoMoves, undoMoveReport, type HeldMove } from './moveUndo'
import { cullingActionForKey } from './culling'
import { isUndoChord } from './shortcuts'
import { SHORTCUTS_HINT, SHORTCUTS_HINT_ACTION, SHORTCUTS_HINT_DELAY_MS, SHORTCUTS_HINT_DURATION_MS, SHORTCUTS_HINT_KEY, shortcutsHintOwed } from './firstRunHint'
import { SETTINGS_PRESETS, type SettingsPresetName } from './settingsPresets'
import { makeShuffleHistoryKey } from './shuffleHistory'
import { healthIssuesByPath, type GridFilterState } from './gridFilters'
import { namesIn } from './people'

/** Each file once: a folder opened beside its own subfolder lists it twice. */
const uniqueByPath = (files: MediaFile[]): MediaFile[] => {
  const seen = new Set<string>();
  return files.filter(f => !seen.has(f.path) && seen.add(f.path));
};

/** Where a folder set was left off, and where the search played in it was. */
const resumeKey = (dirs: string[], isSearch: boolean) => dirs.join('|') + (isSearch ? '::search' : '');

const mergeScans = (results: ScanResult[]): ScanResult => ({
  paths: results.flatMap(r => r.paths),
  files: uniqueByPath(results.flatMap(r => r.files)),
  errors: results.flatMap(r => r.errors),
})


function App() {
  const [allFiles, setAllFiles] = useState<MediaFile[]>([])
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [currentDirs, setCurrentDirs] = useState<string[]>([])
  const [isDedupeOpen, setIsDedupeOpen] = useState(false)
  const [isGridOpen, setIsGridOpen] = useState(false)
  const [isTagEditorOpen, setIsTagEditorOpen] = useState(false)
  const [isHealthOpen, setIsHealthOpen] = useState(false)
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false)
  const [healthRoots, setHealthRoots] = useState<string[]>([])
  const [isSpaceOpen, setIsSpaceOpen] = useState(false)
  const [spaceRoots, setSpaceRoots] = useState<string[]>([])
  const [isBadShotsOpen, setIsBadShotsOpen] = useState(false)
  const [badShotsRoots, setBadShotsRoots] = useState<string[]>([])
  const [isCleanUpOpen, setIsCleanUpOpen] = useState(false)
  const [cleanUpRoots, setCleanUpRoots] = useState<string[]>([])

  const [healthReport, setHealthReport] = useState<LibraryHealthReport | null>(null)
  const healthIssues = useMemo(() => healthIssuesByPath(healthReport), [healthReport])
  // Session-only view filters (not persisted — a hidden filter across
  // launches would look like lost photos)
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [tagFilter, setTagFilter] = useState('')

  // Settings (persisted across launches via electron-store)
  const [isShuffle, setIsShuffle] = usePersistedState('isShuffle', false)
  const [slideDuration, setSlideDuration] = usePersistedState('slideDuration', 3000)
  const [mediaFilter, setMediaFilter] = usePersistedState<MediaFilter>('mediaFilter', 'both')
  const [isSmart, setIsSmart] = usePersistedState('isSmart', false)
  // Fills the letterbox with the photo's own average colour. Mutually
  // exclusive with the blurred smart background, which fills the same space.
  const [isAmbientColor, setIsAmbientColor] = usePersistedState('isAmbientColor', false)
  const [isSmartVideoEnabled, setIsSmartVideoEnabled] = usePersistedState('isSmartVideoEnabled', true)
  const [isStretch, setIsStretch] = usePersistedState('isStretch', false)
  const [isKenBurns, setIsKenBurns] = usePersistedState('isKenBurns', false)
  const [isSubjectZoom, setIsSubjectZoom] = usePersistedState('isSubjectZoom', false)
  const [isUpscale, setIsUpscale] = usePersistedState('isUpscale', false)
  const [isVideoUpscale, setIsVideoUpscale] = usePersistedState('isVideoUpscale', false)
  const [showUpscaleIcon, setShowUpscaleIcon] = usePersistedState('showUpscaleIcon', true)
  const [isExifEnabled, setIsExifEnabled] = usePersistedState('isExifEnabled', false)
  const [transitionStyle, setTransitionStyle] = usePersistedState<TransitionStyle>('transitionStyle', 'fade')
  const [transitionSpeed, setTransitionSpeed] = usePersistedState<TransitionSpeed>('transitionSpeed', 'normal')
  const [volume, setVolume] = usePersistedState('volume', 1)
  const [isMuted, setIsMuted] = usePersistedState('isMuted', false)
  const [controlsPosition, setControlsPosition] = usePersistedState<ControlsPosition>('controlsPosition', 'bottom')
  // A personal preference about legibility, so presets deliberately leave it alone.
  const [controlsSize, setControlsSize] = usePersistedState<ControlsSize>('controlsSize', 'medium')
  const [sortOrder, setSortOrder] = usePersistedState<SortOrder>('sortOrder', 'name')
  const [quickMoveFolders, setQuickMoveFolders] = usePersistedState<(string | null)[]>('quickMoveFolders', [null, null, null])
  const [showSlideTimer, setShowSlideTimer] = usePersistedState('showSlideTimer', true)
  const [isThingSearch, setIsThingSearch] = usePersistedState('isThingSearch', false)
  const [isPeopleSearch, setIsPeopleSearch] = usePersistedState('isPeopleSearch', false)
  const [isPlaceSearch, setIsPlaceSearch] = usePersistedState('isPlaceSearch', false)
  const [isVideoSearch, setIsVideoSearch] = usePersistedState('isVideoSearch', false)
  const [isPeopleOpen, setIsPeopleOpen] = useState(false)
  /** What the grid opens searching for, when it is opened for that. */
  const [gridSearch, setGridSearch] = useState('')
  const [onThisDay, setOnThisDay] = usePersistedState('onThisDay', false)
  const today = useToday(onThisDay)
  const [frameMode, setFrameMode] = usePersistedState('frameMode', false)
  const [autoPlayOnOpen, setAutoPlayOnOpen] = usePersistedState('autoPlayOnOpen', false)
  const [reopenOnLaunch, setReopenOnLaunch] = usePersistedState('reopenOnLaunch', false)
  const [resumeSearch, setResumeSearch] = usePersistedState('resumeSearch', false)
  const [remoteEnabled, setRemoteEnabled] = usePersistedState('remoteEnabled', false)
  const [cullingMode, setCullingMode] = usePersistedState('cullingMode', false)
  const [metadataStorage, setMetadataStorage] = usePersistedState<MetadataStorage>('metadataStorage', 'sidecar')

  // Shuffle bookkeeping: what has been seen, in what order, under which
  // seed, and when a cycle is over. Keyed by library roots + media filter.
  const shuffle = useShuffleCycle()
  const shuffleProgress = shuffle.progress
  // The callbacks are stable; `shuffle` itself is not, because `progress`
  // changes with every slide. An effect or callback naming `shuffle` re-runs
  // on every slide, and an effect that also reports progress re-runs forever.
  const {
    ready: shuffleReady, recordView, seenEverything, startNewCycle, clearViewed, forgetOrder,
  } = shuffle
  const shuffleOps = useMemo(
    () => ({ seenEverything, startNewCycle, clearViewed, forgetOrder }),
    [seenEverything, startNewCycle, clearViewed, forgetOrder],
  )

  /**
   * The style the next slide change will actually use. With `random` this is
   * re-rolled per slide; with a fixed style it just tracks the setting.
   *
   * It is chosen for the *next* change rather than the current one on purpose:
   * framer-motion reads `variants` when the incoming slide mounts, so the
   * value has to be settled before the key changes. Picking it here — after a
   * slide has landed — means it always is, and AnimatePresence's `mode` never
   * flips in the same render as the key.
   */
  const [activeTransition, setActiveTransition] = useState<ConcreteTransitionStyle>('fade')


  // Last opened folder(s), for the intro screen's Resume button
  const [lastDirs, setLastDirs] = useState<string[]>([])
  useEffect(() => {
    window.api.getStore('lastDirs')
      .then(v => { if (Array.isArray(v) && v.length > 0) setLastDirs(v); })
      .catch(() => { });
  }, []);

  // Toast — optionally with a single action button (used by undo)
  const { toast, showToast, dismissToast, notices } = useToast()

  // A mirror for callbacks that must stay referentially stable: `allFiles`
  // changes often, and a callback closing over it re-registers the IPC
  // listener that owns it — the churn `useRemote` and `usePendingDeletes`
  // keep their callbacks in refs to avoid. (`files` and `currentIndex` are
  // mirrored by useSlidePosition, which is why nothing needs them here.)
  const allFilesRef = useRef(allFiles);
  useEffect(() => { allFilesRef.current = allFiles; }, [allFiles]);




  // Favorites, tags, ratings and culling decisions. Sidecar-backed unless
  // the user has asked for this library to be left alone.
  const meta = useLibraryMeta(currentDirs, metadataStorage);
  const { favorites, fileTags, tagNames, ratings, cullingDecisions } = meta;

  const things = useThings(allFiles, isThingSearch, isVideoSearch);
  const peopleSearch = usePeople(allFiles, isPeopleSearch, isVideoSearch);
  const whenAndWhere = useWhenAndWhere(allFiles, isPlaceSearch);
  useEffect(() => { if (!isGridOpen) setGridSearch(''); }, [isGridOpen]);

  // The playable list: everything the open folders hold, narrowed by the
  // filters and put in order, with the viewer's position resolved against it
  // in the same batch. It owns the date-taken cache the date sorts need.
  const searchMetadata = useMemo(() => ({
    favorites, tags: fileTags, ratings, culling: cullingDecisions, healthIssues: healthReport ? healthIssues : null,
  }), [favorites, fileTags, ratings, cullingDecisions, healthReport, healthIssues]);
  const { playing: playingSearch, play: playSearch, resume: playAgain, stop: stopSearch } = useShowSearch({
    allFiles, currentDirs, metadata: searchMetadata, things, people: peopleSearch?.named ?? null, whenAndWhere,
  });
  useKeptSearch(resumeSearch, currentDirs, playingSearch);

  const { files, position, dayDates, unsearched, replaceFiles, resetDateCache } = usePlayableList({
    allFiles, currentDirs, mediaFilter, sortOrder, isShuffle,
    favoritesOnly, tagFilter, today, search: playingSearch, onSearchOver: stopSearch, favorites, fileTags, shuffle, showToast,
  });
  const {
    index: currentIndex, goTo, pinPath, pinIndex, hold, pinSurvivorOf,
  } = position;

  /**
   * Where the show goes next, and whether it is going anywhere by itself:
   * direction, the play flag, the guest queue and the shuffle-cycle wrap.
   * The key is null with no folders open, which is what makes a history
   * reset a no-op rather than a reset of nothing.
   */
  const shuffleKey = currentDirs.length > 0 ? makeShuffleHistoryKey(currentDirs, mediaFilter, onThisDay, playingSearch !== null) : null;
  const nav = useSlideNavigation({
    files, goTo, replaceFiles, isShuffle, shuffleKey, shuffle: shuffleOps, cullingMode,
    onQueued: file => showToast(`\u{1F4FA} ${file.name} — queued by a guest`),
  });
  const {
    direction, isPlaying, setIsPlaying, queuedCount,
    nextSlide, prevSlide, togglePlay, jumpTo, resetHistory,
  } = nav;

  // What moved the show, kept for the log when a slide is skipped
  // (slideTrace.ts). Every caller that moves the show says why.
  const slideTrace = useMemo(() => createSlideTrace({ write: p => window.api.logSlideTrace(p) }), []);
  const nextFrom = useCallback((cause: TraceCause) => { slideTrace.request(cause, 'next'); nextSlide(); }, [slideTrace, nextSlide]);
  const prevFrom = useCallback((cause: TraceCause) => { slideTrace.request(cause, 'prev'); prevSlide(); }, [slideTrace, prevSlide]);
  const jumpFrom = useCallback((cause: TraceCause, index: number, from: number) => { slideTrace.request(cause, 'jump'); jumpTo(index, from); }, [slideTrace, jumpTo]);

  // The grid is for finding things, so it holds the whole library even while
  // the show is held to a search.
  const gridFiles = useMemo(
    () => (isGridOpen && unsearched ? sortPlayable(unsearched.files, mediaFilter, sortOrder, unsearched.dates) : files),
    [isGridOpen, unsearched, mediaFilter, sortOrder, files],
  );
  const showSearch = useCallback((filters: GridFilterState, paths: string[]) => {
    slideTrace.request('grid', 'jump');
    if (isShuffle) startNewCycle(makeShuffleHistoryKey(currentDirs, mediaFilter, onThisDay, true), paths.map(path => ({ path })));
    playSearch(filters, paths);
    setIsGridOpen(false);
    if (!cullingMode) setIsPlaying(true);
  }, [slideTrace, isShuffle, startNewCycle, currentDirs, mediaFilter, onThisDay, playSearch, cullingMode, setIsPlaying]);
  /** Back to the whole library, on the photo showing. */
  const showEverything = useCallback(() => {
    hold();
    stopSearch();
  }, [hold, stopSearch]);

  // List-shaping settings just persist; the effect above re-derives the list
  const toggleShuffle = () => {
    if (isShuffle) shuffle.forgetOrder(); // re-partition when it comes back on
    setIsShuffle(!isShuffle);
  };
  const resetShuffleHistory = useCallback(() => {
    if (resetHistory()) showToast('Shuffle history reset');
  }, [resetHistory, showToast]);

  // Folders opened once they are there: a drive mounting after launch
  const { waitingFor, openWhenReady, cancel: cancelFolderWait } = useFolderWait();

  const ingestScanResult = useCallback((result: ScanResult) => {
    if (result.errors.length > 0) {
      showToast(`${result.errors.length} folder${result.errors.length > 1 ? 's' : ''} couldn't be read`);
    }

    if (result.files.length > 0) {
      cancelFolderWait(); // a folder opened by hand replaces one being waited for
      setCurrentDirs(result.paths);
      setHealthReport(null);
      resetDateCache();
      setAllFiles(uniqueByPath(result.files)); // the filter/sort effect below picks this up
      // Photo-frame setups want the show to start immediately. Read from the
      // store, not from state: the launch-time auto-open is set up on the
      // first render, before settings have hydrated, so a closed-over value
      // was always the default and Auto-Play On Open never worked for a
      // folder opened at launch — the one case a login item depends on.
      window.api.getStore('autoPlayOnOpen')
        .then(stored => setIsPlaying(stored === true))
        .catch(() => setIsPlaying(false));
      window.api.setStore('lastDirs', result.paths);
      setLastDirs(result.paths);
    } else {
      showToast('No media files found in that folder');
    }
  }, [showToast, resetDateCache, setIsPlaying, cancelFolderWait]);

  // Remember the current position per folder set (written at most once a minute)
  const isPlayingSearch = playingSearch !== null;
  const { record: recordResume, positionFor: resumePositionFor } = useResumePositions();
  useEffect(() => {
    // A place among a search's photos is no place in the library.
    if (files.length === 0 || lastDirs.length === 0) return;
    recordResume(resumeKey(lastDirs, isPlayingSearch), currentIndex);
  }, [currentIndex, lastDirs, files.length, isPlayingSearch, recordResume]);



  // Viewing a slide records it immediately, so closing the app cannot make
  // the next launch start repeating already-seen media.
  useEffect(() => {
    const file = files[currentIndex];
    if (!isShuffle || !shuffleReady || !file || !shuffleKey) return;
    recordView(shuffleKey, file.path, files);
  }, [files, currentIndex, isShuffle, shuffleKey, shuffleReady, recordView]);

  const toggleFavorite = useCallback(() => {
    const file = files[currentIndex];
    if (!file) return;
    const nowFavorite = meta.toggleFavoriteAt(file.path);
    // Un-favoriting while the favorites filter is on removes it from view
    if (!nowFavorite && favoritesOnly) {
      const remaining = files.filter(f => f.path !== file.path);
      replaceFiles(remaining);
      goTo(ci => clampIndex(ci, remaining.length));
    }
  }, [files, currentIndex, favoritesOnly, meta, goTo, replaceFiles]);

  const setTagOnCurrent = useCallback((tag: string, ensureInVocabulary = false) => {
    const file = files[currentIndex];
    if (!file) return;
    meta.setTag(file.path, tag, ensureInVocabulary);
  }, [files, currentIndex, meta]);

  const handleOpenDirectory = useCallback(async () => {
    try {
      setIsLoading(true);
      const result = await window.api.openDirectory();
      if (result) ingestScanResult(result); // null = dialog cancelled
    } catch (error) {
      console.error("Error opening directory:", error);
      showToast('Something went wrong opening that folder');
    } finally {
      setIsLoading(false);
    }
  }, [ingestScanResult, showToast]);

  // Open folders by path once they are there, waiting for a drive that is
  // not connected yet. At launch and from Resume the search that was playing
  // comes back, if that is wanted; Resume, and reopening at launch, also
  // return to the slide last left off on. The settings are read from the
  // store, since this can run before they have hydrated.
  const openFolders = useCallback((dirs: string[], how: 'fresh' | 'launch' | 'resume') => {
    const gone = () => showToast(dirs.length > 1 ? "Those folders don't exist anymore" : "That folder doesn't exist anymore");
    openWhenReady(dirs, async present => {
      try {
        setIsLoading(true);
        const results = await Promise.all(present.map(d => window.api.scanPath(d)));
        const valid = results.filter((r): r is ScanResult => r !== null);
        if (valid.length === 0) return gone();
        const found = mergeScans(valid);
        const kept = how !== 'fresh' && await window.api.getStore('resumeSearch') === true ? await window.api.getPlayedSearch() : null;
        const search = kept?.dirs.join('|') === found.paths.join('|') ? kept : null;
        // Shuffle begins a launch with what has not been seen, so a place in
        // the last order would skip those and show what has been.
        if (how === 'resume' && await window.api.getStore('isShuffle') !== true) {
          const saved = await resumePositionFor(resumeKey(dirs, search !== null));
          if (saved !== undefined) pinIndex(saved);
        }
        if (search) playAgain(search);
        ingestScanResult(found);
      } finally {
        setIsLoading(false);
      }
    }, gone);
  }, [openWhenReady, ingestScanResult, pinIndex, showToast, resumePositionFor, playAgain]);

  // Resume the folder(s) from the previous session, at the slide left off on
  const handleResume = useCallback(() => {
    if (lastDirs.length > 0) openFolders(lastDirs, 'resume');
  }, [lastDirs, openFolders]);

  /*
   * At launch: the folder passed on the command line (or PHOTO_SLAP_DIR in
   * dev), else — with Reopen At Launch on — the folders open last time, which
   * is what a login item needs, since macOS starts one with no arguments.
   * Read from the store rather than from state, for the reason
   * `autoPlayOnOpen` is: this runs before settings have hydrated.
   */
  const autoOpenedRef = useRef(false);
  useEffect(() => {
    if (autoOpenedRef.current) return;
    autoOpenedRef.current = true;
    (async () => {
      const launchDir = await window.api.getLaunchDir();
      if (launchDir) return openFolders([launchDir], 'launch');
      if (await window.api.getStore('reopenOnLaunch') !== true) return;
      const dirs = await window.api.getStore('lastDirs');
      if (Array.isArray(dirs) && dirs.length > 0) openFolders(dirs, 'resume');
    })().catch(e => console.error('Auto-open failed:', e));
  }, [openFolders]);

  // A second app launch with a folder argument opens it here
  useEffect(() => {
    return window.api.on('app:openDir', (_event, dir: string) => openFolders([dir], 'fresh'));
  }, [openFolders]);

  // Drag-and-drop folders onto the window to open them
  useEffect(() => {
    const onDragOver = (e: DragEvent) => e.preventDefault();
    const onDrop = async (e: DragEvent) => {
      e.preventDefault();
      const dropped = [...(e.dataTransfer?.files ?? [])];
      if (dropped.length === 0) return;
      const results: ScanResult[] = [];
      for (const file of dropped) {
        const path = window.api.getPathForFile(file);
        const result = path ? await window.api.scanPath(path) : null;
        if (result) results.push(result);
      }
      if (results.length > 0) {
        ingestScanResult(mergeScans(results));
      } else {
        showToast('Drop a folder to open it');
      }
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, [ingestScanResult, showToast]);

  const handleMediaFilterChange = (newFilter: MediaFilter) => setMediaFilter(newFilter);

  const applyPreset = useCallback((name: SettingsPresetName) => {
    const preset = SETTINGS_PRESETS[name];
    setMediaFilter(preset.mediaFilter);
    setIsShuffle(preset.isShuffle);
    setIsSmart(preset.isSmart);
    setIsSmartVideoEnabled(preset.isSmartVideoEnabled);
    setIsAmbientColor(preset.isAmbientColor);
    setIsStretch(preset.isStretch);
    setIsKenBurns(preset.isKenBurns);
    setIsExifEnabled(preset.isExifEnabled);
    setTransitionStyle(preset.transitionStyle);
    setTransitionSpeed(preset.transitionSpeed);
    setSortOrder(preset.sortOrder);
    setSlideDuration(preset.slideDuration);
    setControlsPosition(preset.controlsPosition);
    setShowSlideTimer(preset.showSlideTimer);
    setFrameMode(preset.frameMode);
    setAutoPlayOnOpen(preset.autoPlayOnOpen);
    setRemoteEnabled(preset.remoteEnabled);
    setCullingMode(preset.cullingMode);
    if (preset.cullingMode) setIsPlaying(false);
    showToast(`${name} preset applied`);
  }, [setMediaFilter, setIsShuffle, setIsSmart, setIsSmartVideoEnabled, setIsAmbientColor, setIsStretch, setIsKenBurns, setIsExifEnabled, setTransitionStyle, setTransitionSpeed, setSortOrder, setSlideDuration, setControlsPosition, setShowSlideTimer, setFrameMode, setAutoPlayOnOpen, setRemoteEnabled, setCullingMode, setIsPlaying, showToast]);

  const openHealthScan = useCallback(async () => {
    let roots = currentDirs;
    if (roots.length === 0) {
      const picked = await window.api.pickDirectory();
      if (!picked) return;
      roots = [picked];
    }
    setHealthRoots(roots);
    setIsSettingsOpen(false);
    setIsGridOpen(false);
    setIsHealthOpen(true);
  }, [currentDirs]);

  /** Same folder rule as the health scan: the open library, or one picked now. */
  const openSpaceReport = useCallback(async () => {
    let roots = currentDirs;
    if (roots.length === 0) {
      const picked = await window.api.pickDirectory();
      if (!picked) return;
      roots = [picked];
    }
    setSpaceRoots(roots);
    setIsSettingsOpen(false);
    setIsGridOpen(false);
    setIsSpaceOpen(true);
  }, [currentDirs]);

  const openBadShots = useCallback(async () => {
    let roots = currentDirs;
    if (roots.length === 0) {
      const picked = await window.api.pickDirectory();
      if (!picked) return;
      roots = [picked];
    }
    setBadShotsRoots(roots);
    setIsSettingsOpen(false);
    setIsGridOpen(false);
    setIsBadShotsOpen(true);
  }, [currentDirs]);

  /** And the same again. Its last step quits the app, so it always asks. */
  const openCleanUp = useCallback(async () => {
    let roots = currentDirs;
    if (roots.length === 0) {
      const picked = await window.api.pickDirectory();
      if (!picked) return;
      roots = [picked];
    }
    setCleanUpRoots(roots);
    setIsSettingsOpen(false);
    setIsGridOpen(false);
    setIsCleanUpOpen(true);
  }, [currentDirs]);

  /**
   * Take files out of the slideshow without touching disk. Only `allFiles` is
   * touched: the derive effect is the single owner of the playable list, and
   * setting `files` here too would race it.
   */
  const removeFromView = useCallback((paths: string[]) => {
    if (paths.length === 0) return;
    const gone = new Set(paths);
    pinSurvivorOf(gone);
    setAllFiles(prev => prev.filter(f => !gone.has(f.path)));
  }, [pinSurvivorOf]);

  /**
   * Put files back after an undo, or after a trash that failed.
   *
   * **Only an undo may move the viewer.** An undo is a request to see that
   * photo again, so it is pinned. A refused trash is not: the user pressed
   * Backspace seven seconds ago and has moved on, and pinning the restored
   * path dragged the show back to the very photo they tried to delete —
   * which is what "it reset the slideshow" turned out to mean. The file
   * rejoins the list wherever it belongs and the viewer stays put.
   */
  const restoreToView = useCallback((restored: MediaFile[], reason: RestoreReason) => {
    if (restored.length === 0) return;
    if (reason === 'undo') pinPath(restored[0].path);
    else hold();
    setAllFiles(prev => {
      const known = new Set(prev.map(f => f.path));
      const missing = restored.filter(f => !known.has(f.path));
      return missing.length === 0 ? prev : [...prev, ...missing];
    });
  }, [pinPath, hold]);

  /**
   * Media that appeared in, vanished from, or was edited in the folders on
   * show while the app was running — the main process watches them and reports the diff.
   *
   * Removals take files out of the view only, exactly like a photo that
   * fails to load: the sidecar metadata is NOT pruned, because a file can go
   * missing from a scan for reasons that have nothing to do with it being
   * gone for good (an unmounted volume, a sync in progress).
   *
   * An edited file gets another URL (mediaVersions.ts) and is otherwise the
   * same file: a new object for it is what has everything on show ask again.
   */
  const applyWatchChange = useCallback(({ added, removed, edited }: WatchChange) => {
    for (const { path, stamp } of edited) setMediaVersion(path, stamp);
    const known = new Set(allFilesRef.current.map(f => f.path));
    const fresh = added.filter(f => !known.has(f.path));
    const gone = new Set(removed.filter(p => known.has(p)));
    const changed = new Set(edited.map(f => f.path).filter(p => known.has(p)));
    if (fresh.length === 0 && gone.size === 0 && changed.size === 0) return;

    // Keep the viewer where it is; the re-derive would otherwise start over.
    if (gone.size > 0) pinSurvivorOf(gone); else hold();

    setAllFiles(prev => {
      const seen = new Set(prev.map(f => f.path));
      const additions = fresh.filter(f => !seen.has(f.path));
      const kept = gone.size > 0 ? prev.filter(f => !gone.has(f.path)) : prev;
      if (additions.length === 0 && kept.length === prev.length && changed.size === 0) return prev;
      return [...kept.map(f => (changed.has(f.path) ? { ...f } : f)), ...additions];
    });

    if (fresh.length === 1) showToast(`\u{1F4C2} ${fresh[0].name} joined the show`);
    else if (fresh.length > 1) showToast(`\u{1F4C2} ${fresh.length} new files joined the show`);
  }, [showToast, pinSurvivorOf, hold]);

  useEffect(() => {
    return window.api.on('app:filesChanged', (_event, change: WatchChange) => {
      applyWatchChange(change);
    });
  }, [applyWatchChange]);

  // Watch exactly the folders on show. Passing [] when none are open stops
  // the watcher rather than leaving the previous folder's watch running.
  useEffect(() => {
    window.api.watchDirs(currentDirs).catch(e => console.error('Could not watch folders:', e));
  }, [currentDirs]);

  const { requestDelete, undo: undoDelete } = usePendingDeletes({
    // Deleting also forgets the files' sidecar metadata, so favorites and tags
    // for paths that no longer exist don't accumulate into orphan entries.
    // Here, once per delete, and not in an effect: what is forgotten is kept
    // for an undo, and forgetting a file a second time drops that too.
    onRemoved: files => {
      const paths = files.map(f => f.path);
      removeFromView(paths);
      meta.forget(paths);
    },
    onRestored: (restored, reason, why) => {
      restoreToView(restored, reason);
      meta.recall(restored.map(f => f.path)); // its favorite and tags with it
      // A file that could not be trashed reappearing with no explanation is
      // indistinguishable from a bug. It happens for real: an external drive
      // formatted exFAT has no .Trashes, so macOS refuses to trash at all.
      //
      // The Reveal action is not decoration. `useToast` drops a plain message
      // that arrives while an actionable toast is still protecting itself,
      // and the delete's own Undo toast is given exactly `UNDO_WINDOW_MS` —
      // the same duration as the timer that fires this notice. Whether the
      // most important message in the app appeared therefore came down to
      // which of two equal timers ran first. Carrying an action takes it out
      // of that race entirely, and Finder is where the user has to go to
      // delete the file by hand anyway.
      if (reason === 'trash-failed') {
        showToast(trashFailureMessage(restored, why), {
          label: 'Reveal',
          onAction: () => { dismissToast(); void window.api.showInFolder(restored[0].path); },
        });
      }
    },
  });

  // Where the last delete went, so a ⌘Z that arrives after the undo window
  // can say so instead of a bare "nothing to undo".
  const lastDeletedRef = useRef<string | null>(null);
  // Which kind of action ⌘Z takes back: the most recent of a delete and a
  // quick-move (moveUndo.ts). Null falls through to the delete's answers.
  const lastUndoableRef = useRef<'delete' | 'move' | null>(null);
  const lastMoveRef = useRef<HeldMove | null>(null);

  /**
   * Undo the last delete: the toast's button, ⌘Z, and Edit → Undo Delete.
   *
   * Only possible while the delete is still pending. Once the file has gone
   * to the Trash the app cannot take it back out, so the answer then is
   * where to find it.
   */
  const undoLastDelete = useCallback(() => {
    if (undoDelete()) {
      lastDeletedRef.current = null;
      dismissToast();
      showToast('Delete undone');
    } else if (lastDeletedRef.current) {
      showToast(lastDeletedRef.current);
    } else {
      showToast('Nothing to undo');
    }
  }, [undoDelete, dismissToast, showToast]);

  /**
   * Delete, after asking whether the Trash will take the files at all.
   *
   * A locked file or a read-only folder used to be discovered when the undo
   * window ended: "Deleted", then seven seconds later "Couldn't move it to
   * the Trash" and the photo back in the show. Asked first, a file that
   * cannot go never leaves the show, and the toast says why at once
   * (`deleteNotice`, electron/trashCheck.ts). The check is a few
   * milliseconds; a trash refused for any other reason still comes back
   * through `onRestored` as before.
   */
  const checkingRef = useRef(new Set<string>());
  const deleteFilesRef = useRef<(files: MediaFile[]) => Promise<void>>(async () => {});
  const unlockAndDelete = useCallback(async (locked: MediaFile[]) => {
    dismissToast();
    const unlocked: MediaFile[] = [];
    let reason: string | undefined;
    for (const file of locked) {
      const result = await window.api.unlockFile(file.path).catch(() => ({ ok: false, reason: undefined }));
      if (result.ok) unlocked.push(file);
      else reason ??= result.reason;
    }
    if (unlocked.length > 0) await deleteFilesRef.current(unlocked);
    else showToast(`Couldn't unlock ${locked.length === 1 ? locked[0].name : `${locked.length} files`}${reason ? ` — ${reason}` : ''}.`);
  }, [dismissToast, showToast]);

  const deleteFiles = useCallback(async (toDelete: MediaFile[]) => {
    // A second press while the first is still being checked would delete
    // the same photo twice: it has not left the show yet.
    const fresh = toDelete.filter(f => !checkingRef.current.has(f.path));
    if (fresh.length === 0) return;
    fresh.forEach(f => checkingRef.current.add(f.path));
    let checks: { path: string; block: TrashBlock | null }[] = [];
    try {
      checks = await window.api.checkTrash(fresh.map(f => f.path));
    } catch {
      // No answer is not a refusal: the Trash itself stays the authority.
    } finally {
      fresh.forEach(f => checkingRef.current.delete(f.path));
    }
    const blockOf = new Map(checks.filter(c => c.block).map(c => [c.path, c.block as TrashBlock]));
    const allowed = fresh.filter(f => !blockOf.has(f.path));
    const blocked: BlockedDelete[] = fresh.filter(f => blockOf.has(f.path)).map(f => ({ file: f, block: blockOf.get(f.path)! }));

    if (allowed.length > 0) {
      requestDelete(allowed);
      lastUndoableRef.current = 'delete';
      lastDeletedRef.current = allowed.length === 1
        ? `${allowed[0].name} is already in the Trash — use Put Back in Finder to restore it`
        : `Those ${allowed.length} files are already in the Trash — use Put Back in Finder to restore them`;
    }
    const notice = deleteNotice(allowed, blocked);
    if (!notice) return;
    if (notice.action === 'undo') {
      showToast(notice.text, { label: 'Undo', onAction: undoLastDelete }, UNDO_WINDOW_MS);
    } else if (notice.action === 'unlock') {
      const locked = blocked.filter(b => b.block === 'locked').map(b => b.file);
      showToast(notice.text, { label: 'Unlock and Trash', onAction: () => { void unlockAndDelete(locked); } }, UNDO_WINDOW_MS);
    } else {
      showToast(notice.text, {
        label: 'Reveal',
        onAction: () => { dismissToast(); void window.api.showInFolder(blocked[0].file.path); },
      }, UNDO_WINDOW_MS);
    }
  }, [requestDelete, showToast, dismissToast, undoLastDelete, unlockAndDelete]);
  useEffect(() => { deleteFilesRef.current = deleteFiles; }, [deleteFiles]);

  const deleteCurrentFile = useCallback(() => {
    const file = files[currentIndex];
    if (file) void deleteFiles([file]);
  }, [files, currentIndex, deleteFiles]);

  // Dedupe and health repairs move files out from under us: drop them from
  // the slideshow and forget their metadata too.
  const handleFilesDeleted = useCallback((deleted: string[]) => {
    removeFromView(deleted);
    meta.forget(deleted);
  }, [removeFromView, meta]);

  /**
   * A file the user filed away with quick-move. It leaves the slideshow the
   * same way a deleted one does — the target often sits inside the library,
   * and the photo rejoining the show a second later is what `acknowledge` in
   * the watcher exists to prevent — but its metadata travels with it rather
   * than being forgotten. The file is not gone.
   */
  const handleFilesMoved = useCallback((moves: MetadataMove[]) => {
    if (moves.length === 0) return;
    removeFromView(moves.map(m => m.from));
    meta.relocate(moves);
  }, [removeFromView, meta]);

  const handleMetadataRemoved = useCallback((removed: string[]) => {
    meta.forgetLocally(removed); // the repair already rewrote the sidecars
  }, [meta]);

  const handleFilesRestored = useCallback(async (restored: string[]) => {
    if (restored.length === 0 || currentDirs.length === 0) return;
    hold();
    const results = await Promise.all(currentDirs.map(dir => window.api.scanPath(dir)));
    const valid = results.filter((result): result is ScanResult => result !== null);
    if (valid.length > 0) {
      resetDateCache();
      setAllFiles(mergeScans(valid).files);
      showToast(`${restored.length} file${restored.length === 1 ? '' : 's'} restored and re-scanned`);
    }
  }, [currentDirs, hold, showToast, resetDateCache]);

  const toggleSettings = () => setIsSettingsOpen(prev => !prev);

  // The current slide's EXIF and its Ken Burns pan — both keyed on the
  // file's path, so a re-derive that leaves the same photo on screen does not
  // restart its drift, and a slow EXIF read cannot land on the next slide.
  const { exifData, kenBurnsClass } = useSlideDecorations({
    currentFile: files[currentIndex] ?? null, isExifEnabled, isKenBurns,
  });

  useEffect(() => {
    const next = resolveTransition(transitionStyle, activeTransition);
    if (next !== activeTransition) setActiveTransition(next);
    // activeTransition is deliberately not a dependency: including it would
    // re-run this on its own update and re-roll on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transitionStyle, currentIndex]);

  const showCurrentInFinder = useCallback(() => {
    if (files.length > 0 && files[currentIndex]) {
      window.api.showInFolder(files[currentIndex].path);
    }
  }, [files, currentIndex]);

  const relocateMeta = meta.relocate;
  /**
   * Take back the last quick-move: the toast's Undo, and ⌘Z while it is the
   * most recent thing done. The file goes back to its old folder under its
   * old name, its metadata follows it, and the viewer goes to it — an undo is
   * a request to see that photo again, as it is for a delete.
   */
  const undoLastMove = useCallback(async () => {
    const held = lastMoveRef.current;
    lastMoveRef.current = null;
    lastUndoableRef.current = null;
    if (!held) {
      showToast('Nothing to undo');
      return;
    }
    if (!canUndoMove(held, Date.now(), UNDO_WINDOW_MS)) {
      showToast(`Already filed in ${folderLabel(held.destDir)} — move it back from there in Finder`, {
        label: 'Reveal',
        onAction: () => { dismissToast(); void window.api.showInFolder(held.moves[0].to); },
      });
      return;
    }
    dismissToast();
    const outcome = await undoMoves(held.moves, window.api.moveFile);
    if (outcome.back.length > 0) {
      relocateMeta(outcome.back);
      const home = new Set(outcome.back.map(m => m.to));
      restoreToView(held.files.filter(f => home.has(f.path)), 'undo');
    }
    showToast(undoMoveReport(outcome, held.destDir));
  }, [relocateMeta, restoreToView, showToast, dismissToast]);

  /** A move just made: remembered for undo, and announced with an Undo button. */
  const announceMove = useCallback((text: string, moves: MetadataMove[], moved: MediaFile[], destDir: string) => {
    lastMoveRef.current = { moves, files: moved, destDir, at: Date.now() };
    lastUndoableRef.current = 'move';
    showToast(text, { label: 'Undo', onAction: () => { void undoLastMove(); } }, UNDO_WINDOW_MS);
  }, [showToast, undoLastMove]);

  // Quick-move the current file into one of the configured target folders
  const quickMove = useCallback(async (slot: number) => {
    const file = files[currentIndex];
    if (!file) return;
    const destDir = quickMoveFolders[slot];
    if (!destDir) {
      showToast(`No quick-move folder set for ${slot + 1} — see Settings`);
      return;
    }
    const result = await window.api.moveFile(file.path, destDir);
    if (result.ok) {
      const moves = [{ from: file.path, to: result.dest ?? file.path }];
      handleFilesMoved(moves);
      announceMove(`Moved to ${folderLabel(destDir)}`, moves, [file], destDir);
    } else {
      showToast(moveFailure(file.name, destDir, result.error));
    }
  }, [files, currentIndex, quickMoveFolders, showToast, handleFilesMoved, announceMove]);

  // Batch operations from the grid's select mode
  const batchFavorite = meta.setFavorite;
  const batchTag = meta.addTagToAll;
  const batchRating = meta.setRating;
  const batchCulling = meta.setCulling;

  const markCurrentCulling = useCallback((decision: CullingDecision) => {
    const file = files[currentIndex];
    if (!file) return;
    meta.setCulling([file.path], decision);
    nextFrom('culling');
  }, [files, currentIndex, meta, nextFrom]);

  const batchDelete = useCallback((paths: string[]) => {
    const known = new Map(gridFiles.map(f => [f.path, f]));
    const toDelete = paths.map(p => known.get(p)).filter((f): f is MediaFile => f !== undefined);
    void deleteFiles(toDelete);
  }, [gridFiles, deleteFiles]);

  const batchMove = useCallback(async (paths: string[], slot: number) => {
    const destDir = quickMoveFolders[slot];
    if (!destDir || paths.length === 0) return;
    const byPath = new Map(gridFiles.map(f => [f.path, f]));
    const moves: MetadataMove[] = [];
    const failed: string[] = [];
    for (const p of paths) {
      const result = await window.api.moveFile(p, destDir);
      if (result.ok) moves.push({ from: p, to: result.dest ?? p });
      else failed.push(p);
    }
    if (moves.length > 0) handleFilesMoved(moves);
    // One toast, not two: a plain toast replaces the one before it, so the
    // failure notice used to wipe out the count of what actually moved.
    const report = moveReport({ moved: moves.map(m => m.from), failed }, destDir);
    if (moves.length === 0) { showToast(report); return; }
    const moved = moves.map(m => byPath.get(m.from)).filter((f): f is MediaFile => f !== undefined);
    announceMove(report, moves, moved, destDir);
  }, [gridFiles, quickMoveFolders, handleFilesMoved, showToast, announceMove]);

  /** ⌘Z and Edit › Undo: whichever of a delete and a quick-move came last. */
  const undoLast = useCallback(() => {
    if (lastUndoableRef.current === 'move') void undoLastMove();
    else undoLastDelete();
  }, [undoLastMove, undoLastDelete]);

  // Photo-frame overlay: fetch the current photo's date-taken lazily.
  // The "already fetched" set is a ref so adding an entry doesn't re-run the
  // effect that added it.
  const [frameDates, setFrameDates] = useState<Record<string, number>>({});
  const frameDatesFetched = useRef<Set<string>>(new Set());
  useEffect(() => {
    const file = files[currentIndex];
    if (!frameMode || !file || frameDatesFetched.current.has(file.path)) return;
    frameDatesFetched.current.add(file.path);
    window.api.getDates([file.path]).then(dates => {
      setFrameDates(prev => ({ ...prev, [file.path]: dates[file.path] ?? 0 }));
    });
  }, [frameMode, files, currentIndex]);

  // Phone remote, party reactions, guest uploads and the join QR code
  const handleGuestUpload = useCallback((file: MediaFile) => {
    // Keep the current slide in place; the re-derive would otherwise reset it
    hold();
    setAllFiles(prev => prev.some(f => f.path === file.path) ? prev : [...prev, file]);
    showToast(`\u{1F4F8} ${file.name} joined the show`);
  }, [hold, showToast]);

  const currentFile: MediaFile | null = files[currentIndex] ?? null;
  const anniversary = currentFile && dayDates ? anniversaryLabel(dayDates[currentFile.path], new Date()) : null;

  // The once-ever pointer to `?` (firstRunHint.ts). Read from the store, not
  // a persisted state: a launch-time auto-open has a show running before
  // settings hydrate, when a state would still hold its default.
  const hasShow = files.length > 0;
  const hintDoneRef = useRef(false);
  const [hintDue, setHintDue] = useState(false);
  useEffect(() => {
    if (!hasShow || hintDoneRef.current) return;
    const timer = setTimeout(() => setHintDue(true), SHORTCUTS_HINT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [hasShow]);
  // Never over a toast with a button: that would be someone's Undo.
  const toastHasAction = toast.action !== null;
  useEffect(() => {
    if (!hintDue || toastHasAction || hintDoneRef.current) return;
    hintDoneRef.current = true;
    window.api.getStore(SHORTCUTS_HINT_KEY).then(stored => {
      if (!shortcutsHintOwed(stored)) return;
      window.api.setStore(SHORTCUTS_HINT_KEY, true);
      showToast(SHORTCUTS_HINT, { label: SHORTCUTS_HINT_ACTION, onAction: () => { dismissToast(); setIsShortcutsOpen(true); } }, SHORTCUTS_HINT_DURATION_MS);
    }).catch(() => { /* no hint is better than a broken one */ });
  }, [hintDue, toastHasAction, showToast, dismissToast]);
  // Found the list unprompted: nothing left to point at.
  useEffect(() => {
    if (!isShortcutsOpen) return;
    hintDoneRef.current = true;
    window.api.setStore(SHORTCUTS_HINT_KEY, true);
  }, [isShortcutsOpen]);

  // The two <video> elements and the single owner of play/pause/seek for
  // both of them. Keyed on the current file's path, which is also the slide
  // wrapper's React key — so a new path is a new element.
  const video = useVideoElement({ currentFile, volume, isMuted });
  // Destructured on purpose: these effects own the keydown handler and the
  // menu:action listeners, and naming `video` itself in their dependencies
  // re-registers both several times a second while a clip plays — `progress`
  // is part of that object. Measured at 21 re-registrations over 5s.
  const { progress: videoProgress, isUserPaused, attachVideo, attachBgVideo, seekBy } = video;

  // Keep the display awake while a slideshow or a video is playing —
  // matters most when the show is running fullscreen on a TV.
  const currentIsVideo = files[currentIndex]?.type === 'video';
  useEffect(() => {
    const keepAwake = isPlaying || (currentIsVideo && !isUserPaused);
    window.api.setPowerBlocked(keepAwake);
  }, [isPlaying, currentIsVideo, isUserPaused]);



  const ambientColor = useAmbientColor(currentFile, isAmbientColor && !isSmart);

  const { url: remoteUrl, qr: remoteQr, reactions } = useRemote({
    enabled: remoteEnabled,
    currentFile,
    currentIndex,
    total: files.length,
    isPlaying,
    isFavorite: currentFile ? favorites.has(currentFile.path) : false,
    queued: queuedCount,
    library: files,
    root: currentDirs[0] ?? null,
    onUploaded: handleGuestUpload,
  });

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newVolume = parseFloat(e.target.value);
    setVolume(newVolume);
    if (newVolume > 0 && isMuted) {
      setIsMuted(false);
    }
  };

  const toggleMute = () => setIsMuted(!isMuted);

  /**
   * Which slide the show is on, for the events of a slide that is leaving.
   *
   * During a transition the outgoing `<video>` is still mounted with the
   * handlers of its last render, and it still fires: a clip ending or failing
   * then advanced the show a second time, past a slide nobody had seen.
   */
  const showingRef = useRef<string | null>(null);
  useEffect(() => { showingRef.current = currentFile?.path ?? null; }, [currentFile]);

  // Video End Handler
  const handleVideoEnded = (file: MediaFile) => {
    if (isPlaying && file.path === showingRef.current) {
      nextFrom('video-ended');
    }
  };

  const handleVideoSeek = (e: React.ChangeEvent<HTMLInputElement>) =>
    video.seekToPercent(parseFloat(e.target.value));

  // Which photo is zoomed, not whether "a" photo is (see useSlideZoom);
  // ZoomPan reports in so Ken Burns can pause and the full-size variant load.
  const { isZoomed, onZoomChange } = useSlideZoom(currentFile?.path ?? null);
  // Never fetch or decode more pixels than the window can show; zooming is
  // the one thing that can, and upgrades on demand.
  const slideBox = useSlideBox();
  const upscaled = useUpscaled(files, currentIndex, isUpscale, slideBox, () =>
    showToast('Small photos can’t be upscaled: no usable graphics processor was found'));
  const videoUpscaling = useVideoUpscaling(isVideoUpscale, () =>
    showToast('Small videos can’t be upscaled smoothly on this computer'));
  const slideSrc = useSlideSource(currentFile?.path ?? null, currentFile?.type, isZoomed, slideBox,
    currentFile ? upscaled.urlFor(currentFile.path) : null);

  // Every move of the show, for the trace: which slide it went from and to,
  // and whether the photo changed at all or only its position in the list.
  const traceAtRef = useRef<{ path: string; index: number } | null>(null);
  useEffect(() => {
    if (!currentFile) return;
    const prev = traceAtRef.current;
    traceAtRef.current = { path: currentFile.path, index: currentIndex };
    if (!prev || (prev.path === currentFile.path && prev.index === currentIndex)) return;
    slideTrace.change({
      from: prev.index, to: currentIndex, total: files.length,
      media: currentFile.type === 'video' ? 'video' : 'image',
      playing: isPlaying, transition: activeTransition,
      samePhoto: prev.path === currentFile.path,
    });
  }, [currentFile, currentIndex, files.length, isPlaying, activeTransition, slideTrace]);
  const nextPhotoReady = useImagePreloader(files, currentIndex, slideBox, upscaled.urlFor);
  const { shown: shownPhotos, onShown: onPhotoShown, onGone: onPhotoGone } = useShownPhotos();
  const isPhotoShown = currentFile !== null && shownPhotos.has(currentFile.path);
  const { shown: enlargedVideos, onShown: onVideoEnlarged, onGone: onVideoPlain } = useShownPhotos();
  // What is on screen, not what is switched on: most photos are large enough
  // as they are, and a copy can take a few seconds to come.
  const isShownUpscaled = currentFile?.type === 'video'
    ? enlargedVideos.has(currentFile.path)
    : isPhotoShown && isUpscaledUrl(slideSrc);
  const subject = useSubjects(files, currentIndex, isSubjectZoom, shownPhotos);
  // Ken Burns fills the window and wanders; moving in on a subject starts from
  // the whole photo. One or the other, so it waits to hear there is no subject.
  const isPanning = isKenBurns && (!isSubjectZoom || subject === 'none');
  // An enlarged copy is for filling the window with. Without this a small photo
  // is drawn at its own size, and would jump to the window's when the copy came.
  const isFitted = isStretch || (upscaled.isOn && !isPanning);
  // By the setting alone: a video given up on part-way keeps its size.
  const isVideoFitted = isStretch || isVideoUpscale;

  // Auto-hide controls logic
  const [showControls, setShowControls] = useState(false);
  const controlsTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isHoveringControlsRef = useRef(false);

  const handleMouseMove = useCallback(() => {
    setShowControls(true);
    if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);

    controlsTimeoutRef.current = setTimeout(() => {
      if (!isHoveringControlsRef.current) {
        setShowControls(false);
      }
    }, 3000);
  }, []);

  useEffect(() => {
    window.addEventListener('mousemove', handleMouseMove);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    }
  }, [handleMouseMove]);

  // Slideshow advance: image timer + the watchdog for videos whose `ended`
  // event never arrives (see useSlideshowPlayback).
  /**
   * A library that has gone away — its drive unplugged or ejected — puts the
   * show on hold instead of dropping every slide it fails to load (see
   * useLibraryOutage). When it is back, the slide on screen is mounted again
   * so it re-requests what failed, and the show carries on by itself.
   */
  const [mediaReload, setMediaReload] = useState(0);
  const outage = useLibraryOutage(useCallback(() => {
    setMediaReload(n => n + 1);
    showToast('The library is back — carrying on');
  }, [showToast]));
  const { diagnose: diagnoseFailure, clear: clearOutage } = outage;
  // A different library is a different question: the wait was for the old one.
  useEffect(() => { clearOutage(); }, [currentDirs, clearOutage]);

  const handleStalledVideo = useCallback((file: MediaFile) => {
    void diagnoseFailure(file.path).then(action => {
      if (action === 'skip') showToast(`Skipping ${file.name} — it won't play`);
    });
  }, [diagnoseFailure, showToast]);

  const { notePlaybackProgress } = useSlideshowPlayback({
    // Nothing advances while the library is away: every slide would fail.
    isPlaying: isPlaying && !outage.waiting,
    currentFile: files[currentIndex] ?? null,
    isShown: isPhotoShown,
    nextReady: nextPhotoReady,
    isUserPaused,
    slideDuration,
    onAdvance: nextFrom,
    onStalled: handleStalledVideo,
  });

  /**
   * A video that cannot be decoded at all (unsupported codec, truncated file,
   * or one deleted from disk while queued) fires `error` and never `ended`.
   * Move on rather than parking the slideshow on it.
   */
  /**
   * A photo that will not load — deleted from disk while the show was on it,
   * unreadable, or corrupt — used to sit there as a broken-image icon. Drop it
   * from the view and move on.
   *
   * This takes it out of the session only: the file is left alone on disk and
   * its sidecar metadata is NOT pruned, because an image can fail to load for
   * reasons that have nothing to do with it being gone.
   *
   * And only once main has said the file's library is still there. When the
   * drive it lives on has gone, every slide fails and this used to drop them
   * one after another; that is a wait, not a skip.
   */
  const handleImageError = useCallback(async (file: MediaFile) => {
    if (await diagnoseFailure(file.path) === 'wait') return;
    slideTrace.request('image-skip', 'skip');
    showToast(`Skipping ${file.name} — it can't be displayed`);
    removeFromView([file.path]);
  }, [diagnoseFailure, removeFromView, showToast, slideTrace]);

  // Read when the diagnosis comes back rather than when the clip failed: the
  // answer takes a round trip, and the show can have moved on or been paused.
  const videoErrorRef = useRef({ isPlaying, nextFrom });
  useEffect(() => { videoErrorRef.current = { isPlaying, nextFrom }; }, [isPlaying, nextFrom]);
  const handleVideoError = useCallback(async (file: MediaFile) => {
    if (file.path !== showingRef.current) return;
    if (await diagnoseFailure(file.path) === 'wait') return;
    if (file.path !== showingRef.current) return;
    showToast(`Can't play ${file.name} — skipping`);
    if (videoErrorRef.current.isPlaying) videoErrorRef.current.nextFrom('video-error');
  }, [showToast, diagnoseFailure]);

  // Keyboard shortcuts
  const slideCovered = isGridOpen || isHealthOpen;
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't hijack keys while a form control has focus or a chord is held
      const target = e.target as HTMLElement;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(target?.tagName)) return;
      // The one chord the slideshow answers. Checked after the form-control
      // rule, so ⌘Z in a text field is still the field's own undo.
      if (isUndoChord(e)) {
        e.preventDefault();
        undoLast();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // With a window over the slide only the keys that open and close windows
      // work: Backspace in the grid trashed the photo hidden behind it, not
      // the one selected in front.
      if (slideCovered && !['g', '?', 'Escape'].includes(e.key)) return;

      if (cullingMode) {
        const action = cullingActionForKey(e.key);
        if (action === 'keep') {
          e.preventDefault();
          markCurrentCulling('keep');
          return;
        }
        if (action === 'reject') {
          e.preventDefault();
          markCurrentCulling('reject');
          return;
        }
      }

      switch (e.key) {
        case 'ArrowRight':
          nextFrom('key');
          break;
        case 'ArrowLeft':
          prevFrom('key');
          break;
        case ' ':
          e.preventDefault(); // Don't scroll or re-trigger focused buttons
          togglePlay();
          break;
        case 'Delete':
        case 'Backspace':
          deleteCurrentFile();
          break;
        case 'f':
          showCurrentInFinder();
          break;
        case 'g':
          setIsGridOpen(prev => !prev);
          break;
        case '?':
          setIsShortcutsOpen(prev => !prev);
          break;
        case 'h':
          toggleFavorite();
          break;
        case 'p':
          setFrameMode(!frameMode);
          break;
        case 't':
          setIsTagEditorOpen(prev => !prev);
          break;
        case 'm':
          seekBy(10);
          break;
        case 'n':
          seekBy(-10);
          break;
        case '1':
        case '2':
        case '3':
          quickMove(parseInt(e.key) - 1);
          break;
        case 'Escape':
          setIsTagEditorOpen(false);
          setIsGridOpen(false);
          setIsSettingsOpen(false);
          setIsHealthOpen(false);
          setIsShortcutsOpen(false);
          break;
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [nextFrom, prevFrom, togglePlay, deleteCurrentFile, undoLast, showCurrentInFinder, seekBy, quickMove, toggleFavorite, frameMode, setFrameMode, cullingMode, markCurrentCulling, slideCovered]);

  // Update window title
  useEffect(() => {
    if (files.length > 0 && files[currentIndex]) {
      document.title = files[currentIndex].name;
    } else {
      document.title = 'photo-slap';
    }
  }, [currentIndex, files]);

  // Listen for menu events
  useEffect(() => {
    // Items in the Actions menu mirror the keyboard shortcuts
    const actions: Record<string, () => void> = {
      'next': () => nextFrom('menu'),
      'prev': () => prevFrom('menu'),
      'toggle-play': togglePlay,
      'grid': () => setIsGridOpen(prev => !prev),
      'frame': () => setFrameMode(!frameMode),
      'favorite': toggleFavorite,
      'tags': () => setIsTagEditorOpen(prev => !prev),
      'seek-forward': () => seekBy(10),
      'seek-back': () => seekBy(-10),
      'reveal': showCurrentInFinder,
      'delete': deleteCurrentFile,
      'undo-delete': undoLast,
      // Non-destructive, matching the K/X keys. 'delete' above is the only
      // menu action that trashes anything.
      'culling-keep': () => markCurrentCulling('keep'),
      'culling-reject': () => markCurrentCulling('reject'),
      'shortcuts': () => setIsShortcutsOpen(prev => !prev),
    };
    const cleanups = [
      window.api.on('menu:open-directory', () => handleOpenDirectory()),
      window.api.on('menu:show-in-finder', () => showCurrentInFinder()),
      window.api.on('menu:open-settings', () => setIsSettingsOpen(true)),
      window.api.on('menu:action', (_event, name: string) => actions[name]?.()),
    ];
    return () => cleanups.forEach(c => c());
  }, [handleOpenDirectory, showCurrentInFinder, nextFrom, prevFrom, togglePlay, seekBy, deleteCurrentFile, undoLast, toggleFavorite, frameMode, setFrameMode, markCurrentCulling]);

  const fileUrl = currentFile ? getFileUrl(currentFile.path) : '';
  // Memoized because framer-motion reads `variants` when the incoming slide
  // mounts: a fresh object on every render (and a video drives ~4 a second)
  // is churn for an identical animation.
  const currentTransition = useMemo(
    () => scaleSlideTransition(slideTransitions[activeTransition], transitionSpeed),
    [activeTransition, transitionSpeed],
  );
  // Settings, dedupe, and toasts are available in both states — you can
  // configure the slideshow or hunt duplicates before opening a folder.
  return (
    <div className="app-container">
      <SettingsMenu
        isOpen={isSettingsOpen}
        onClose={toggleSettings}
        hasFiles={currentFile !== null}
        mediaFilter={mediaFilter}
        onMediaFilterChange={handleMediaFilterChange}
        isShuffle={isShuffle}
        onToggleShuffle={toggleShuffle}
        shuffleProgress={shuffleProgress}
        onResetShuffle={resetShuffleHistory}
        isSmart={isSmart}
        onToggleSmart={() => setIsSmart(!isSmart)}
        isAmbientColor={isAmbientColor}
        onToggleAmbientColor={() => setIsAmbientColor(!isAmbientColor)}
        isSmartVideoEnabled={isSmartVideoEnabled}
        onToggleSmartVideo={() => setIsSmartVideoEnabled(!isSmartVideoEnabled)}
        isStretch={isStretch}
        onToggleStretch={() => setIsStretch(!isStretch)}
        isKenBurns={isKenBurns}
        onToggleKenBurns={() => setIsKenBurns(!isKenBurns)}
        isSubjectZoom={isSubjectZoom}
        onToggleSubjectZoom={() => setIsSubjectZoom(!isSubjectZoom)}
        isUpscale={isUpscale}
        onToggleUpscale={() => setIsUpscale(!isUpscale)}
        isVideoUpscale={isVideoUpscale}
        onToggleVideoUpscale={() => setIsVideoUpscale(!isVideoUpscale)}
        showUpscaleIcon={showUpscaleIcon}
        onToggleUpscaleIcon={() => setShowUpscaleIcon(!showUpscaleIcon)}
        isExifEnabled={isExifEnabled}
        onToggleExif={() => setIsExifEnabled(!isExifEnabled)}
        transitionStyle={transitionStyle}
        onTransitionChange={setTransitionStyle}
        transitionSpeed={transitionSpeed}
        onTransitionSpeedChange={setTransitionSpeed}
        sortOrder={sortOrder}
        onSortChange={setSortOrder}
        slideDuration={slideDuration}
        onDurationChange={setSlideDuration}
        controlsPosition={controlsPosition}
        onControlsPositionChange={setControlsPosition}
        controlsSize={controlsSize}
        onControlsSizeChange={setControlsSize}
        quickMoveFolders={quickMoveFolders}
        onSetQuickMoveFolder={(slot, path) => {
          const next = [...quickMoveFolders];
          next[slot] = path;
          setQuickMoveFolders(next);
        }}
        showSlideTimer={showSlideTimer}
        onToggleSlideTimer={() => setShowSlideTimer(!showSlideTimer)}
        frameMode={frameMode}
        onToggleFrameMode={() => setFrameMode(!frameMode)}
        autoPlayOnOpen={autoPlayOnOpen}
        onToggleAutoPlayOnOpen={() => setAutoPlayOnOpen(!autoPlayOnOpen)}
        reopenOnLaunch={reopenOnLaunch}
        onToggleReopenOnLaunch={() => setReopenOnLaunch(!reopenOnLaunch)}
        resumeSearch={resumeSearch}
        onToggleResumeSearch={() => setResumeSearch(!resumeSearch)}
        remoteEnabled={remoteEnabled}
        onToggleRemote={() => setRemoteEnabled(!remoteEnabled)}
        remoteUrl={remoteUrl}
        remoteQr={remoteQr}
        favoritesOnly={favoritesOnly}
        onToggleFavoritesOnly={() => setFavoritesOnly(prev => !prev)}
        isThingSearch={isThingSearch}
        onToggleThingSearch={() => setIsThingSearch(!isThingSearch)}
        isPeopleSearch={isPeopleSearch}
        onTogglePeopleSearch={() => setIsPeopleSearch(!isPeopleSearch)}
        isPlaceSearch={isPlaceSearch}
        onTogglePlaceSearch={() => setIsPlaceSearch(!isPlaceSearch)}
        isVideoSearch={isVideoSearch}
        onToggleVideoSearch={() => setIsVideoSearch(!isVideoSearch)}
        searchStatus={searchStatus(things, peopleSearch, whenAndWhere && allFiles.length > 0 ? { located: whenAndWhere.located, of: allFiles.length } : null)}
        onThisDay={onThisDay}
        onToggleOnThisDay={() => setOnThisDay(!onThisDay)}
        tagFilter={tagFilter}
        onTagFilterChange={setTagFilter}
        tagNames={tagNames}
        cullingMode={cullingMode}
        onToggleCullingMode={() => {
          const next = !cullingMode;
          setCullingMode(next);
          if (next) {
            setMediaFilter('photos');
            setIsPlaying(false);
          }
        }}
        metadataStorage={metadataStorage}
        onMetadataStorageChange={next => {
          setMetadataStorage(next);
          showToast(next === 'memory'
            ? 'Tags and favorites stay in this session only \u2014 nothing is written to your folders'
            : 'Saving tags and favorites to the library again');
        }}
        onApplyPreset={applyPreset}
        onShowInFinder={() => {
          showCurrentInFinder();
          toggleSettings();
        }}
        onFindDuplicates={() => {
          setIsSettingsOpen(false);
          setIsDedupeOpen(true);
        }}
        onScanHealth={openHealthScan}
        onSpaceReport={openSpaceReport}
        onBadShots={openBadShots}
        onPeople={() => {
          setIsSettingsOpen(false);
          setIsGridOpen(false);
          setIsPeopleOpen(true);
        }}
        onCleanUp={window.api.platform === 'darwin' ? openCleanUp : undefined}
        recentNotices={notices}
      />

      {currentFile === null ? (
        <>
          <div className="title-bar">photo-slap</div>
          <IntroScreen
            isLoading={isLoading}
            onOpenDirectory={handleOpenDirectory}
            lastDirName={lastDirs[0]?.split(/[/\\]/).pop() ?? null}
            onResume={handleResume}
            onOpenSettings={() => setIsSettingsOpen(true)}
            onFindDuplicates={() => setIsDedupeOpen(true)}
            onScanHealth={openHealthScan}
            onSpaceReport={openSpaceReport}
            waitMessage={waitingFor && folderWaitMessage(waitingFor)}
            onCancelWait={cancelFolderWait}
          />
        </>
      ) : (
        <>
      {/* Title Bar with Filename */}
      <div className={`title-bar ${showControls ? 'visible' : ''} ${controlsPosition === 'left' ? 'position-left' : ''}`}>
        {currentFile.name}
      </div>

      <div className={`file-info ${showControls ? 'visible' : ''} ${controlsPosition === 'left' ? 'position-left' : ''}`} style={controlsPosition === 'left' ? {} : { top: '50px' }}>
        {currentIndex + 1} / {files.length}
        {isShuffle && <span className="shuffle-cycle-label"> · cycle {shuffleProgress.viewed}/{shuffleProgress.total}</span>}
      </div>

      {playingSearch && (
        <button className={`playing-search ${showControls ? 'visible' : ''}`} onClick={showEverything} title="Play everything again">
          <span>{playingSearch.label}</span> <FiX />
        </button>
      )}

      {favorites.has(currentFile.path) && (
        <div className="fav-indicator" title="Favorite (H to toggle)">
          <FiHeart />
        </div>
      )}
      {showUpscaleIcon && isShownUpscaled && (
        <div className="upscale-indicator" role="img" aria-label="Upscaled" title="Upscaled">
          <FiChevronsUp />
        </div>
      )}

      {showSlideTimer && isPlaying && !outage.waiting && currentFile.type === 'image' && isPhotoShown && (
        <div
          className="slide-timer"
          // Keyed like the timer it shows: by the slide, not its position,
          // which moves when photos arrive ahead of it under a name sort.
          key={`${currentFile.path}-${slideDuration}`}
          style={{ animationDuration: `${slideDuration}ms` }}
        />
      )}

      {cullingMode && (
        <div className="culling-bar" aria-label="Photo culling controls">
          <div className="culling-title"><strong>CULLING</strong><span>{currentIndex + 1} of {files.length}</span></div>
          <button className={`culling-action keep ${cullingDecisions[currentFile.path] === 'keep' ? 'active' : ''}`} onClick={() => markCurrentCulling('keep')}><FiCheck /> Keep & Next <kbd>K</kbd></button>
          <button className={`culling-action ${favorites.has(currentFile.path) ? 'active' : ''}`} onClick={toggleFavorite}><FiHeart /> Favorite <kbd>H</kbd></button>
          <div className="culling-rating" aria-label="Star rating">
            {[1, 2, 3, 4, 5].map(rating => (
              <button key={rating} className={ratings[currentFile.path] === rating ? 'active' : ''} onClick={() => batchRating([currentFile.path], ratings[currentFile.path] === rating ? null : rating)} aria-label={`${rating} star rating`}>★</button>
            ))}
          </div>
          {quickMoveFolders.map((folder, i) => folder && (
            <button key={i} className="culling-action" onClick={() => quickMove(i)} title={folder}><FiFolder /> Move <kbd>{i + 1}</kbd></button>
          ))}
          <button className={`culling-action reject ${cullingDecisions[currentFile.path] === 'reject' ? 'active' : ''}`} onClick={() => markCurrentCulling('reject')}><FiX /> Reject & Next <kbd>X</kbd></button>
        </div>
      )}

      {frameMode && (
        <FrameOverlay
          fileName={currentFile.name}
          dateTaken={frameDates[currentFile.path]}
          tags={fileTags[currentFile.path] ?? []}
          favorite={favorites.has(currentFile.path)}
          anniversary={anniversary}
        />
      )}
      {anniversary && !frameMode && <div className="frame-overlay frame-date">{anniversary}</div>}

      {isExifEnabled && exifData && (
        <div className={`exif-overlay ${controlsPosition === 'left' ? 'position-left' : ''} ${toast.message ? 'toast-visible' : ''}`}>
          {exifData.make && <div>CAM: {exifData.make} {exifData.model}</div>}
          {exifData.lens && <div>LENS: {exifData.lens}</div>}
          <div style={{ display: 'flex', gap: '10px' }}>
            {exifData.iso && <div>ISO: {exifData.iso}</div>}
            {exifData.aperture && <div>ƒ/{exifData.aperture}</div>}
            {exifData.shutter && <div>{exifData.shutter}s</div>}
          </div>
          {exifData.date && <div style={{ fontSize: '0.7em', marginTop: '4px', opacity: 0.8 }}>{exifData.date}</div>}
        </div>
      )}

      {/* The pointer goes with the controls: an arrow parked on the photo is
          the one thing left on screen once they have hidden. */}
      <div className={`viewer-container ${showControls ? '' : 'pointer-hidden'}`} onClick={() => isSettingsOpen && setIsSettingsOpen(false)}>
        {/* "sync" keeps the old slide mounted underneath while the star wipes in over it
            (see presenceModeFor); `custom` carries the nav direction so exiting
            slides mirror correctly too. */}
        <AnimatePresence mode={presenceModeFor(activeTransition)} custom={direction}>
          <motion.div
            key={currentFile.path}
            className="slide-frame"
            custom={direction}
            variants={currentTransition.variants}
            initial="enter"
            animate="center"
            exit="exit"
            transition={currentTransition.transition}
            style={{
              position: 'absolute', inset: 0, display: 'flex',
              alignItems: 'center', justifyContent: 'center',
              // Sits on the slide wrapper, not the viewer, so it travels with
              // the slide through the transition instead of snapping.
              ...(ambientColor ? { backgroundColor: ambientColor } : {}),
            }}
          >
            {/* Smart Background Layer */}
            {isSmart && (currentFile.type === 'image' || isSmartVideoEnabled) && (
              <div className="smart-background-layer">
                {currentFile.type === 'video' ? (
                  <video
                    ref={attachBgVideo}
                    src={fileUrl}
                    className="blurred-media"
                    muted
                    loop
                    // no autoPlay: playback is owned by the sync effect so
                    // the blur pauses and seeks together with the main video
                  />
                ) : (
                  // heavily blurred anyway — a small variant rasterizes far faster
                  <img src={getDisplayUrl(currentFile.path, 1600)} className="blurred-media" alt="" />
                )}
              </div>
            )}

            {currentFile.type === 'video' ? (
              <>
                <video
                  // Remounted when a missing library comes back, so it asks again.
                  key={mediaReload}
                  ref={attachVideo}
                  src={fileUrl}
                  // Its frames can only be read back by the upscaler with this.
                  crossOrigin="anonymous"
                  className="media-element"
                  controls={false}
                  autoPlay // Always autoplay
                  // In a playing show a clip plays once, then the next slide. With
                  // nothing to go on to it loops: "next" is itself, which moves
                  // nothing, and the clip stopped on its last frame for good.
                  loop={!isPlaying || files.length === 1}
                  onTimeUpdate={() => {
                    if (currentFile.path !== showingRef.current) return; // on its way out
                    notePlaybackProgress(); // the stall watchdog's liveness signal
                    video.handleTimeUpdate();
                  }}
                  onEnded={() => handleVideoEnded(currentFile)}
                  onError={() => { void handleVideoError(currentFile); }}
                  onClick={(e) => {
                    e.stopPropagation();
                    video.togglePause();
                  }}
                  style={{
                    cursor: 'pointer',
                    objectFit: 'contain',
                    width: isVideoFitted ? '100%' : 'auto',
                    height: isVideoFitted ? '100%' : 'auto',
                    maxWidth: '100%',
                    maxHeight: '100%'
                  }}
                />
                {videoUpscaling.isOn && (
                  <VideoUpscaler key={`up-${mediaReload}`} path={currentFile.path} onShown={onVideoEnlarged} onGone={onVideoPlain} onFailed={videoUpscaling.onFailed} onKeptUp={videoUpscaling.onKeptUp} />
                )}
                {isUserPaused && (
                  <div className="pause-overlay">
                    <FiPlay size={48} />
                  </div>
                )}
              </>
            ) : (
              <ZoomPan resetKey={currentFile.path} onZoomChange={onZoomChange}>
                <SlidePhoto
                  key={mediaReload}
                  path={currentFile.path}
                  onShown={onPhotoShown}
                  onGone={onPhotoGone}
                  zoomTo={typeof subject === 'object' && !isZoomed ? subject : null}
                  zoomMs={Math.min(slideDuration, 10_000)}
                  isZoomPaused={!isPlaying}
                  data-subject={typeof subject === 'object' ? 'found' : subject}
                  src={slideSrc ?? getDisplayUrl(currentFile.path, slideBox)}
                  className={`media-element ${isPanning && !isZoomed ? `ken-burns-active ${kenBurnsClass}` : ''}`}
                  alt={currentFile.name}
                  onError={() => handleImageError(currentFile)}
                  style={{
                    objectFit: isFitted ? 'contain' : (isPanning ? 'cover' : 'contain'),
                    width: isFitted || isPanning ? '100%' : 'auto',
                    height: isFitted || isPanning ? '100%' : 'auto',
                    maxWidth: isFitted ? '100%' : (isPanning ? 'none' : '100%'),
                    maxHeight: isFitted ? '100%' : (isPanning ? 'none' : '100%')
                  }}
                />
              </ZoomPan>
            )}
          </motion.div>
        </AnimatePresence>
        {outage.waiting && (
          <div className="library-outage" role="status">
            <div className="library-outage-title">Library unavailable</div>
            <div className="library-outage-body">
              The drive or folder this show plays from can't be reached. Nothing has been
              removed — the show will carry on by itself when it's back.
            </div>
          </div>
        )}
      </div>

      <div className={`controls-overlay controls-${controlsSize} ${showControls ? 'visible' : ''} ${controlsPosition === 'left' ? 'position-left' : ''}`} style={{ pointerEvents: isSettingsOpen ? 'none' : 'auto' }}>
        <div
          className="control-bar"
          style={{ pointerEvents: 'auto' }}
          onMouseEnter={() => isHoveringControlsRef.current = true}
          onMouseLeave={() => {
            isHoveringControlsRef.current = false;
            // The hide timer declines to fire while the pointer is over the
            // controls, and used to schedule nothing in its place: leave them
            // without moving the mouse again and they stayed up for good.
            // Leaving starts the countdown afresh.
            handleMouseMove();
          }}
        >

          {/* Conditional Scrubber */}
          {currentFile.type === 'video' && (
            <div className="scrubber-container">
              <input
                type="range"
                min="0"
                max="100"
                step="0.1"
                value={videoProgress}
                onChange={handleVideoSeek}
                className="scrubber"
              />

              <div className="volume-control">
                <button className="control-btn small" onClick={toggleMute}>
                  {isMuted || volume === 0 ? <FiVolumeX size={16} /> : <FiVolume2 size={16} />}
                </button>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  value={isMuted ? 0 : volume}
                  onChange={handleVolumeChange}
                  className="volume-slider"
                />
              </div>
            </div>
          )}

          <button className="control-btn" onClick={() => prevFrom('button')} title="Previous (Left Arrow)">
            <FiSkipBack size={24} />
          </button>

          <button className={`control-btn ${isPlaying ? 'active' : ''}`} onClick={togglePlay} title="Play/Pause (Space)">
            {isPlaying ? <FiPause size={24} /> : <FiPlay size={24} />}
          </button>

          <button className="control-btn" onClick={() => nextFrom('button')} title="Next (Right Arrow)">
            <FiSkipForward size={24} />
          </button>

          <div style={{ width: 1, height: 24, background: 'rgba(255,255,255,0.2)', margin: '0 8px' }} />

          <button className={`control-btn ${isGridOpen ? 'active' : ''}`} onClick={() => setIsGridOpen(prev => !prev)} title="Grid View (G)">
            <FiGrid size={20} />
          </button>

          <button className={`control-btn ${isSettingsOpen ? 'active' : ''}`} onClick={toggleSettings} title="Settings">
            <FiSettings size={20} />
          </button>

          <button className="control-btn danger" onClick={deleteCurrentFile} title="Delete (Del/Backspace)">
            <FiTrash2 size={20} />
          </button>
        </div>
      </div>

      {isGridOpen && (
        <GridView
          files={gridFiles}
          currentIndex={gridFiles === files ? currentIndex : gridFiles.findIndex(f => f.path === currentFile.path)}
          favorites={favorites}
          fileTags={fileTags}
          tagNames={tagNames}
          ratings={ratings}
          cullingDecisions={cullingDecisions}
          healthIssues={healthReport ? healthIssues : null}
          withVideos={isVideoSearch && (isThingSearch || isPeopleSearch)}
          things={things}
          people={peopleSearch?.named ?? null}
          whenAndWhere={whenAndWhere}
          startWith={gridSearch ? { query: gridSearch } : playingSearch?.filters}
          playing={playingSearch?.label ?? null}
          onPlay={showSearch}
          onPlayEverything={showEverything}
          quickMoveFolders={quickMoveFolders}
          onSelect={(i) => {
            setIsGridOpen(false);
            const at = files === gridFiles ? i : files.findIndex(f => f.path === gridFiles[i].path);
            if (at >= 0) return jumpFrom('grid', at, currentIndex);
            // Not one of those being played, so back to everything, at it.
            slideTrace.request('grid', 'jump');
            pinPath(gridFiles[i].path);
            stopSearch();
          }}
          onClose={() => setIsGridOpen(false)}
          onBatchFavorite={batchFavorite}
          onBatchTag={batchTag}
          onBatchRating={batchRating}
          onBatchCulling={batchCulling}
          onBatchDelete={batchDelete}
          onBatchMove={batchMove}
          onScanHealth={openHealthScan}
        />
      )}

      {isTagEditorOpen && (
        <TagEditor
          fileName={currentFile.name}
          fileTags={fileTags[currentFile.path] ?? []}
          tagNames={tagNames}
          onToggleTag={(tag) => setTagOnCurrent(tag)}
          onAddTag={(tag) => setTagOnCurrent(tag, true)}
          onClose={() => setIsTagEditorOpen(false)}
        />
      )}
        </>
      )}

      <DedupeModal
        isOpen={isDedupeOpen}
        onClose={() => setIsDedupeOpen(false)}
        rootPaths={currentDirs}
        onFilesDeleted={handleFilesDeleted}
      />

      <SpaceReportModal
        isOpen={isSpaceOpen}
        roots={spaceRoots}
        onClose={() => setIsSpaceOpen(false)}
        onPlay={(path) => {
          const i = files.findIndex(f => f.path === path);
          if (i < 0) return false;
          setIsSpaceOpen(false);
          jumpFrom('grid', i, currentIndex);
          return true;
        }}
      />

      <BadShotsModal
        isOpen={isBadShotsOpen}
        roots={badShotsRoots}
        onClose={() => setIsBadShotsOpen(false)}
        onFilesDeleted={handleFilesDeleted}
      />

      <PeopleModal
        isOpen={isPeopleOpen}
        search={peopleSearch}
        onTurnOn={() => setIsPeopleSearch(true)}
        onClose={() => setIsPeopleOpen(false)}
        onSearch={name => {
          setIsPeopleOpen(false);
          setGridSearch(name);
          setIsGridOpen(true);
        }}
        onForgetEveryone={() => {
          setIsPeopleSearch(false);
          setIsPeopleOpen(false);
          // One kept for the next launch may be of somebody, and with no folder open nothing replaces it.
          if (currentDirs.length === 0) void window.api.putPlayedSearch(null);
          if (playingSearch && namesIn(playingSearch.filters.query, peopleSearch?.named ?? []).is) showEverything();
          void window.api.forgetPeople().then(() => showToast('Every face and name has been deleted'));
        }}
      />

      <CleanUpModal
        isOpen={isCleanUpOpen}
        roots={cleanUpRoots}
        rejectedCount={cleanUpRoots === currentDirs
          ? Object.values(cullingDecisions).filter(decision => decision === 'reject').length : null}
        sessionOnly={metadataStorage === 'memory'}
        onClose={() => setIsCleanUpOpen(false)}
      />

      <LibraryHealthModal
        isOpen={isHealthOpen}
        roots={healthRoots}
        onClose={() => setIsHealthOpen(false)}
        onReport={setHealthReport}
        onFilesMoved={handleFilesDeleted}
        onMetadataRemoved={handleMetadataRemoved}
        onFilesRestored={handleFilesRestored}
      />

      <Toast message={toast.message} action={toast.action} positionLeft={controlsPosition === 'left'} />

      {isShortcutsOpen && <ShortcutsOverlay onClose={() => setIsShortcutsOpen(false)} />}

      {reactions.length > 0 && (
        <div className="reactions-layer">
          {reactions.map(r => (
            <span key={r.id} className="reaction-float" style={{ left: `${r.x}%` }}>{r.emoji}</span>
          ))}
        </div>
      )}
    </div>
  )
}

export default App
