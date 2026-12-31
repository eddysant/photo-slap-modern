import { useEffect, useMemo, useRef, useState } from 'react';
import { FiAlertTriangle, FiFilm, FiHeart, FiPlay, FiSearch, FiCheckSquare, FiTrash2, FiX } from 'react-icons/fi';
import { getDisplayUrl, getFileUrl, thumbDisplayDim } from '../utils';
import { ACTIVITY_NAMES } from '../activities';
import { thingsAmong, type FoundThings } from '../things';
import type { NamedPhotos } from '../people';
import { placesAmong } from '../places';
import { readSearch } from '../readSearch';
import { filterGridFiles, searchLabel, type GridCullingFilter, type GridFilterState, type GridHealthFilter, type GridRatingFilter } from '../gridFilters';
import { moveSelection, GRID_SIZES, type GridSize } from '../gridNav';
import { useDescribed } from '../hooks/useDescribed';
import type { ModelState } from '../hooks/useModels';
import { useVideoStill } from '../hooks/useVideoStill';
import type { WhenAndWhereSearch } from '../hooks/useWhenAndWhere';
import { usePersistedState } from '../hooks/usePersistedState';
import { monthJumps, byYear, monthName, monthLabel } from '../dateJump';

interface GridViewProps {
    files: MediaFile[];
    currentIndex: number;
    favorites: Set<string>;
    fileTags: Record<string, string[]>;
    tagNames: string[];
    ratings: Record<string, number>;
    cullingDecisions: Record<string, CullingDecision>;
    healthIssues: Record<string, LibraryHealthCategory[]> | null;
    /** Whether the searches look in videos, which then show a frame here. */
    withVideos: boolean;
    /** What is in each photo, and how far looking has got; null when that is off. */
    things: { found: FoundThings; progress: number | null; model: ModelState } | null;
    /** Who has been named; null when the search does not go by it. */
    people: NamedPhotos[] | null;
    /** When and where each photo was taken; null when the search does not go by it. */
    whenAndWhere: WhenAndWhereSearch | null;
    /** What the search box and the filters start with. */
    startWith?: Partial<GridFilterState>;
    /** The search being played, in words. */
    playing: string | null;
    onPlay: (filters: GridFilterState, paths: string[]) => void;
    onPlayEverything: () => void;
    quickMoveFolders: (string | null)[];
    onSelect: (index: number) => void;
    onClose: () => void;
    onBatchFavorite: (paths: string[], favorite: boolean) => void;
    onBatchTag: (paths: string[], tag: string) => void;
    onBatchRating: (paths: string[], rating: number | null) => void;
    onBatchCulling: (paths: string[], decision: CullingDecision | null) => void;
    onBatchDelete: (paths: string[]) => void;
    onBatchMove: (paths: string[], slot: number) => void;
    onScanHealth: () => void;
}

/** Of each kind of place, those with the most photos. */
const PLACES_LISTED = 25;

const GAP = 8;
const OVERLAY_PAD_X = 16;
const TOOLBAR_ALLOWANCE = 60;
/** `.grid-overlay`'s padding-top: where the first row starts in the scroll. */
const OVERLAY_PAD_TOP = 48;

function VideoTile({ file, size, withStill }: { file: MediaFile; size: number; withStill: boolean }) {
    const still = useVideoStill(withStill ? file.path : null, size);
    if (still) return <><img src={still} alt={file.name} /><FiFilm className="grid-film" size={16} /></>;
    return <div className="grid-video-tile"><FiFilm size={28} /><span>{file.name}</span></div>;
}

/**
 * Thumbnail grid with filename/favorite/tag filters and a select mode for
 * batch operations. Rendering is windowed (spacer rows above/below the
 * visible slice) so folders with tens of thousands of photos stay smooth.
 */
export function GridView({
    files, currentIndex, favorites, fileTags, tagNames, ratings, cullingDecisions, healthIssues, withVideos, things, people, whenAndWhere, startWith = {}, playing, quickMoveFolders,
    onPlay, onPlayEverything, onSelect, onClose, onBatchFavorite, onBatchTag, onBatchRating, onBatchCulling, onBatchDelete, onBatchMove, onScanHealth,
}: GridViewProps) {
    const [filter, setFilter] = useState(startWith.query ?? '');
    const [favsOnly, setFavsOnly] = useState(startWith.favoritesOnly ?? false);
    const [tagFilter, setTagFilter] = useState(startWith.tag ?? '');
    const [ratingFilter, setRatingFilter] = useState<GridRatingFilter>(startWith.rating ?? 'all');
    const [cullingFilter, setCullingFilter] = useState<GridCullingFilter>(startWith.culling ?? 'all');
    const [healthFilter, setHealthFilter] = useState<GridHealthFilter>(startWith.health ?? 'all');
    const [selectMode, setSelectMode] = useState(false);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [batchTag, setBatchTag] = useState('');
    /**
     * Thumbnails that failed to load — a file deleted since the grid opened,
     * most often. They fall back to the same placeholder tile videos use
     * rather than showing a broken-image icon.
     */
    const [failedThumbs, setFailedThumbs] = useState<Set<string>>(new Set());
    const noteThumbFailed = (path: string) =>
        setFailedThumbs(prev => prev.has(path) ? prev : new Set(prev).add(path));

    /** Small, medium or large thumbnails: remembered, and the smallest a cell may be. */
    const [gridSize, setGridSize] = usePersistedState<GridSize>('gridSize', 'medium');
    const CELL_MIN = GRID_SIZES[gridSize] ?? GRID_SIZES.medium;

    const overlayRef = useRef<HTMLDivElement>(null);
    const [scrollTop, setScrollTop] = useState(0);
    const [viewport, setViewport] = useState({ width: 0, height: 0 });

    useEffect(() => {
        const el = overlayRef.current;
        if (!el) return;
        const measure = () => setViewport({ width: el.clientWidth, height: el.clientHeight });
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    const found = things?.found ?? null;
    const { is: isOfThem, rest: query } = useMemo(() => readSearch(filter, people ?? [], whenAndWhere), [filter, people, whenAndWhere]);
    const { paths: described, isSearching } = useDescribed(query, files, things?.model.is === 'ready', withVideos, typeof things?.progress === 'number');
    const filters = useMemo((): GridFilterState => ({
        query: filter,
        favoritesOnly: favsOnly,
        tag: tagFilter,
        health: healthFilter,
        rating: ratingFilter,
        culling: cullingFilter,
    }), [filter, favsOnly, tagFilter, healthFilter, ratingFilter, cullingFilter]);
    const looksFor = searchLabel(filters);
    const visible = useMemo(() => filterGridFiles(files, { ...filters, query }, {
        favorites,
        tags: fileTags,
        healthIssues,
        ratings,
        culling: cullingDecisions,
        things: found,
        described,
        isOfThem,
    }), [files, filters, query, isOfThem, favorites, fileTags, healthIssues, ratings, cullingDecisions, found, described]);
    const thingsHere = useMemo(() => (found ? thingsAmong(files, found) : []), [files, found]);
    const places = whenAndWhere?.places;
    const placesHere = useMemo(() => (places ? placesAmong(files, places) : []), [files, places]);

    /**
     * The keyboard's place in the grid, as a position in the filtered list.
     * It starts on the slide showing; null until the grid knows where that is.
     */
    const [cursor, setCursor] = useState<number | null>(null);
    const cursorPos = cursor === null
        ? Math.max(0, visible.findIndex(v => v.index === currentIndex))
        : Math.min(cursor, Math.max(0, visible.length - 1));

    // ---- windowed layout ----
    const innerWidth = Math.max(0, viewport.width - OVERLAY_PAD_X * 2);
    const cols = Math.max(2, Math.floor((innerWidth + GAP) / (CELL_MIN + GAP)));
    const cellSize = cols > 0 ? (innerWidth - (cols - 1) * GAP) / cols : CELL_MIN;
    const rowHeight = cellSize + GAP;
    const thumbDim = thumbDisplayDim(cellSize);
    const totalRows = Math.ceil(visible.length / cols);
    const firstRow = Math.max(0, Math.floor((scrollTop - TOOLBAR_ALLOWANCE) / rowHeight) - 2);
    const lastRow = Math.min(totalRows, Math.ceil((scrollTop + viewport.height) / rowHeight) + 2);
    const slice = visible.slice(firstRow * cols, lastRow * cols);

    /**
     * Dates for jumping by month — the same EXIF-then-mtime dates a date
     * sort uses, remembered in main across launches. Asked for a moment
     * after the grid opens, so the first thumbnails are not queued behind
     * them; on a large library the first read is the slow one.
     */
    const [dates, setDates] = useState<Record<string, number> | null>(null);
    // Only what has not been asked for: `files` is a new array after every
    // delete and every file the watcher adds, and asking again for all of
    // them would stat a 50,000-file library each time.
    const datesAskedRef = useRef<Set<string>>(new Set());
    useEffect(() => {
        const missing = files.map(f => f.path).filter(p => !datesAskedRef.current.has(p));
        if (missing.length === 0) return;
        const asked = datesAskedRef.current;
        let cancelled = false;
        let answered = false;
        const timer = setTimeout(() => {
            missing.forEach(p => asked.add(p));
            window.api.getDates(missing)
                .then(d => { answered = true; if (!cancelled) setDates(prev => ({ ...(prev ?? {}), ...d })); })
                .catch(() => { answered = true; if (!cancelled) setDates(prev => prev ?? {}); });
        }, 300);
        return () => {
            cancelled = true;
            clearTimeout(timer);
            // A request cut off before its answer is asked for again by the
            // newer list; one already answered stays answered.
            if (!answered) missing.forEach(p => asked.delete(p));
        };
    }, [files]);
    const jumps = useMemo(() => (dates ? monthJumps(visible, dates) : []), [visible, dates]);
    const years = useMemo(() => byYear(jumps), [jumps]);
    // The month of the top row on screen — the first row more than half
    // clear of the sticky toolbar — so a scroll says where it has got to.
    // Read from the row's last photo: a month rarely starts on a row's first
    // cell, and a jump to March lands on a row that opens with February.
    const topRow = Math.max(0, Math.floor((scrollTop - OVERLAY_PAD_TOP + rowHeight / 2) / rowHeight));
    const topPos = Math.min(visible.length - 1, topRow * cols + cols - 1);
    const topDate = dates && topPos >= 0 ? dates[visible[topPos]?.file.path] : undefined;
    const jumpToMonth = (key: string) => {
        const jump = jumps.find(j => j.key === key);
        const el = overlayRef.current;
        if (!jump || !el) return;
        setCursor(jump.firstPos);
        // The month's first row just under the toolbar, where the label reads it.
        el.scrollTop = Math.floor(jump.firstPos / cols) * rowHeight + OVERLAY_PAD_TOP;
    };
    const topSpace = firstRow * rowHeight;
    const bottomSpace = Math.max(0, (totalRows - lastRow) * rowHeight);

    // The likeliest is what a description is for, wherever the grid was.
    useEffect(() => {
        if (!described?.length) return;
        setCursor(0);
        overlayRef.current?.scrollTo({ top: 0 });
    }, [described]);

    // Scroll the current slide into view once the viewport is measured
    const didInitialScroll = useRef(false);
    useEffect(() => {
        if (didInitialScroll.current || viewport.width === 0 || !overlayRef.current) return;
        didInitialScroll.current = true;
        const pos = visible.findIndex(v => v.index === currentIndex);
        if (pos > 0) {
            overlayRef.current.scrollTop = Math.max(0, Math.floor(pos / cols) * rowHeight - viewport.height / 2);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [viewport.width]);

    /**
     * Arrow keys move the highlight; Enter opens it (or toggles it in select
     * mode). Taken in the capture phase and stopped there, like the duplicate
     * finder, because App's handler is on the window too and would otherwise
     * move the slideshow hidden behind the grid. Escape and G are left alone:
     * they close the grid. The filename filter has focus when the grid opens,
     * so Up, Down and Enter work from it — type to narrow, arrow into the
     * results — while Left and Right stay its cursor keys once it has text.
     */
    const navRef = useRef({ cursorPos, cols, visible, selectMode, filter, rowHeight, viewport });
    useEffect(() => { navRef.current = { cursorPos, cols, visible, selectMode, filter, rowHeight, viewport }; });
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            const n = navRef.current;
            const target = e.target as HTMLElement | null;
            const inFilter = target?.classList?.contains('grid-filter') ?? false;
            const inOtherField = !inFilter && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target?.tagName ?? '');
            if (inOtherField) return;
            if (inFilter && n.filter && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
            if (inFilter && (e.key === 'Home' || e.key === 'End')) return;
            // Enter on a focused toolbar button is that button's own press.
            if (e.key === 'Enter' && target?.closest?.('button') && !target.closest('.grid-cell')) return;
            if (e.key === 'Enter') {
                const hit = n.visible[n.cursorPos];
                if (!hit) return;
                e.preventDefault();
                e.stopPropagation();
                if (n.selectMode) {
                    setSelected(prev => {
                        const next = new Set(prev);
                        if (next.has(hit.file.path)) next.delete(hit.file.path); else next.add(hit.file.path);
                        return next;
                    });
                }
                else onSelect(hit.index);
                return;
            }
            const rowsPerPage = Math.max(1, Math.floor(n.viewport.height / n.rowHeight) - 1);
            const next = moveSelection(n.cursorPos, e.key, n.cols, n.visible.length, rowsPerPage);
            if (next === null) return;
            e.preventDefault();
            e.stopPropagation();
            setCursor(next);
            // Keep the highlight on screen.
            const el = overlayRef.current;
            if (el) {
                const top = Math.floor(next / n.cols) * n.rowHeight + TOOLBAR_ALLOWANCE;
                if (top < el.scrollTop + TOOLBAR_ALLOWANCE) el.scrollTop = Math.max(0, top - TOOLBAR_ALLOWANCE);
                else if (top + n.rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = top + n.rowHeight - el.clientHeight;
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const toggleSelected = (path: string) => {
        setSelected(prev => {
            const next = new Set(prev);
            if (next.has(path)) next.delete(path);
            else next.add(path);
            return next;
        });
    };

    const selectedPaths = () => [...selected];
    const clearSelection = () => setSelected(new Set());

    const applyBatchTag = () => {
        const tag = batchTag.trim();
        if (tag && selected.size > 0) {
            onBatchTag(selectedPaths(), tag);
            setBatchTag('');
        }
    };

    return (
        <div className="grid-overlay" ref={overlayRef} onClick={onClose}
            onScroll={e => setScrollTop(e.currentTarget.scrollTop)}>
            <div className="grid-toolbar" onClick={e => e.stopPropagation()}>
                <FiSearch size={16} />
                <input
                    className="grid-filter"
                    placeholder={things ? (whenAndWhere ? 'Dog, Paris 2019, name…' : 'Dog, birthday cake, name…') : whenAndWhere ? 'Paris, July 2019, name…' : 'Filter by filename…'}
                    value={filter}
                    autoFocus
                    onChange={e => setFilter(e.target.value)}
                    onKeyDown={e => {
                        if (e.key === 'Escape') {
                            e.stopPropagation();
                            if (filter) setFilter('');
                            else onClose();
                        }
                    }}
                />
                {(things || people || whenAndWhere) && (
                    <select className="grid-tag-select grid-things" value="" title={withVideos ? 'What is in the photos and videos' : 'What is in the photos'}
                        onChange={e => { setFilter(e.target.value); e.target.blur(); }}>
                        <option value="">{typeof things?.progress === 'number' ? `Looking… ${Math.floor(things.progress * 100)}%`
                            : typeof whenAndWhere?.progress === 'number' ? `Reading… ${Math.floor(whenAndWhere.progress * 100)}%` : 'In photos…'}</option>
                        {people && people.length > 0 && (
                            <optgroup label="People">
                                {people.map(p => <option key={p.name} value={p.name}>{p.name} ({p.paths.size.toLocaleString()})</option>)}
                            </optgroup>
                        )}
                        {(['country', 'region', 'town'] as const).map(kind => {
                            const some = placesHere.filter(p => p.place.kind === kind).slice(0, PLACES_LISTED);
                            return some.length > 0 && (
                                <optgroup key={kind} label={{ country: 'Countries', region: 'Regions', town: 'Towns' }[kind]}>
                                    {some.map(({ place, count }) => (
                                        <option key={place.id} value={place.isWord ? `in ${place.name}` : place.name}>{place.name} ({count.toLocaleString()})</option>
                                    ))}
                                </optgroup>
                            );
                        })}
                        {thingsHere.map(t => <option key={t.name} value={t.name}>{t.name} ({t.count.toLocaleString()})</option>)}
                        {things && <optgroup label="People doing things">
                            {ACTIVITY_NAMES.map(name => <option key={name} value={name}>{name}</option>)}
                        </optgroup>}
                    </select>
                )}
                <button
                    className={`grid-chip ${favsOnly ? 'on' : ''}`}
                    onClick={() => setFavsOnly(v => !v)}
                    title="Favorites only"
                >
                    <FiHeart size={12} /> Favs
                </button>
                {tagNames.length > 0 && (
                    <select className="grid-tag-select" value={tagFilter} onChange={e => setTagFilter(e.target.value)}>
                        <option value="">All tags</option>
                        {tagNames.map(tag => <option key={tag} value={tag}>{tag}</option>)}
                    </select>
                )}
                <select className="grid-tag-select" value={ratingFilter} onChange={e => setRatingFilter(e.target.value as GridRatingFilter)}>
                    <option value="all">All ratings</option><option value="unrated">Unrated</option>
                    {[1, 2, 3, 4, 5].map(rating => <option key={rating} value={rating}>{rating} star{rating === 1 ? '' : 's'}</option>)}
                </select>
                <select className="grid-tag-select" value={cullingFilter} onChange={e => setCullingFilter(e.target.value as GridCullingFilter)}>
                    <option value="all">All decisions</option><option value="unreviewed">Unreviewed</option><option value="keep">Kept</option><option value="reject">Rejected</option>
                </select>
                {healthIssues ? (
                    <select className="grid-tag-select" value={healthFilter} onChange={e => setHealthFilter(e.target.value as GridHealthFilter)}>
                        <option value="all">All health</option><option value="healthy">Healthy</option><option value="issues">Any issue</option>
                        <option value="corrupt">Corrupt</option><option value="tiny">Tiny</option><option value="unsupported">Unsupported</option><option value="missing-date">Missing date</option><option value="orphan-sidecar">Orphaned</option>
                    </select>
                ) : (
                    <button className="grid-chip" onClick={onScanHealth}><FiAlertTriangle size={12} /> Scan health</button>
                )}
                <select className="grid-tag-select grid-jump" value="" title="Jump to a month"
                    disabled={jumps.length === 0}
                    onChange={e => { jumpToMonth(e.target.value); e.target.blur(); }}>
                    <option value="">{dates ? (jumps.length ? 'Jump to…' : 'No dates') : 'Reading dates…'}</option>
                    {years.map(({ year, months }) => (
                        <optgroup key={year} label={String(year)}>
                            {months.map(m => (
                                <option key={m.key} value={m.key}>{monthName(m.month)} {year} ({m.count.toLocaleString()})</option>
                            ))}
                        </optgroup>
                    ))}
                </select>
                <select className="grid-tag-select grid-size-select" value={gridSize} title="Thumbnail size"
                    onChange={e => setGridSize(e.target.value as GridSize)}>
                    <option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option>
                </select>
                <button
                    className={`grid-chip grid-select-toggle ${selectMode ? 'on' : ''}`}
                    onClick={() => { setSelectMode(v => !v); clearSelection(); }}
                    title="Select multiple files"
                >
                    <FiCheckSquare size={12} /> Select
                </button>
                {topDate ? <span className="grid-month-now">{monthLabel(topDate)}</span> : null}
                {isSearching || described?.length ? <span className="grid-month-now grid-likeliest">{isSearching ? 'Searching…' : 'Likeliest first'}</span> : null}
                {looksFor !== null && (
                    <button className="grid-chip grid-play" disabled={isSearching || visible.length === 0}
                        title="Hold the slideshow to what is found here"
                        onClick={() => onPlay(filters, visible.map(v => v.file.path))}>
                        <FiPlay size={12} /> Play these
                    </button>
                )}
                {playing !== null && (
                    <button className="grid-chip on grid-play-all" title={`Playing: ${playing}`} onClick={onPlayEverything}>
                        <FiX size={12} /> Play everything
                    </button>
                )}
                <span className="grid-count">{visible.length} / {files.length}</span>
            </div>

            {selectMode && (
                <div className="grid-batch-bar" onClick={e => e.stopPropagation()}>
                    <span className="grid-batch-count">{selected.size} selected</span>
                    <button className="text-btn batch-fav" disabled={selected.size === 0}
                        onClick={() => onBatchFavorite(selectedPaths(), true)}>♥ Favorite</button>
                    <button className="text-btn" disabled={selected.size === 0}
                        onClick={() => onBatchFavorite(selectedPaths(), false)}>♡ Unfavorite</button>
                    <span className="grid-batch-tag">
                        <input
                            list="grid-tag-options"
                            placeholder="tag…"
                            value={batchTag}
                            onChange={e => setBatchTag(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter') applyBatchTag(); }}
                        />
                        <datalist id="grid-tag-options">
                            {tagNames.map(tag => <option key={tag} value={tag} />)}
                        </datalist>
                        <button className="text-btn" disabled={selected.size === 0 || !batchTag.trim()} onClick={applyBatchTag}>Tag</button>
                    </span>
                    <select className="grid-tag-select" defaultValue="" disabled={selected.size === 0}
                        onChange={e => { if (e.target.value) { onBatchRating(selectedPaths(), e.target.value === 'clear' ? null : Number(e.target.value)); e.target.value = ''; } }}>
                        <option value="">Rate…</option><option value="clear">Clear rating</option>
                        {[1, 2, 3, 4, 5].map(rating => <option key={rating} value={rating}>{'★'.repeat(rating)}</option>)}
                    </select>
                    <select className="grid-tag-select" defaultValue="" disabled={selected.size === 0}
                        onChange={e => { if (e.target.value) { onBatchCulling(selectedPaths(), e.target.value === 'clear' ? null : e.target.value as CullingDecision); e.target.value = ''; } }}>
                        <option value="">Decision…</option><option value="keep">Keep</option><option value="reject">Reject</option><option value="clear">Clear decision</option>
                    </select>
                    {quickMoveFolders.map((folder, i) => folder && (
                        <button key={i} className="text-btn" disabled={selected.size === 0}
                            title={folder}
                            onClick={() => { onBatchMove(selectedPaths(), i); clearSelection(); }}>
                            → {folder.split(/[/\\]/).pop()}
                        </button>
                    ))}
                    <button className="text-btn batch-delete" disabled={selected.size === 0}
                        onClick={() => { onBatchDelete(selectedPaths()); clearSelection(); }}>
                        <FiTrash2 size={12} /> Delete
                    </button>
                    <button className="text-btn" onClick={clearSelection}><FiX size={12} /> Clear</button>
                </div>
            )}

            <div
                className="grid-container"
                style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}
                onClick={e => e.stopPropagation()}
            >
                {topSpace > 0 && <div style={{ gridColumn: '1/-1', height: topSpace }} />}
                {slice.map(({ file, index }, i) => (
                    <button
                        key={file.path}
                        className={`grid-cell ${index === currentIndex ? 'active' : ''} ${selected.has(file.path) ? 'selected' : ''} ${firstRow * cols + i === cursorPos ? 'cursor' : ''}`}
                        style={{ height: cellSize }}
                        title={file.name}
                        onClick={() => {
                            if (selectMode) toggleSelected(file.path);
                            else onSelect(index);
                        }}
                    >
                        {file.type === 'image' && !failedThumbs.has(getFileUrl(file.path)) ? (
                            <img
                                src={getDisplayUrl(file.path, thumbDim)}
                                loading="lazy"
                                decoding="async"
                                alt={file.name}
                                onError={() => noteThumbFailed(getFileUrl(file.path))}
                            />
                        ) : file.type === 'video' ? (
                            <VideoTile file={file} size={thumbDim} withStill={withVideos} />
                        ) : (
                            <div className="grid-video-tile"><FiAlertTriangle size={28} /><span>{file.name}</span></div>
                        )}
                        {favorites.has(file.path) && <FiHeart className="grid-heart" />}
                        {(ratings[file.path] || cullingDecisions[file.path] || healthIssues?.[file.path]?.length) && (
                            <span className="grid-meta-badges">
                                {ratings[file.path] && <span className="grid-rating">{'★'.repeat(ratings[file.path])}</span>}
                                {cullingDecisions[file.path] && <span className={`grid-decision ${cullingDecisions[file.path]}`}>{cullingDecisions[file.path]}</span>}
                                {!!healthIssues?.[file.path]?.length && <FiAlertTriangle className="grid-health-warning" title={healthIssues[file.path].join(', ')} />}
                            </span>
                        )}
                        {selectMode && <span className="grid-checkbox">{selected.has(file.path) ? '✓' : ''}</span>}
                    </button>
                ))}
                {bottomSpace > 0 && <div style={{ gridColumn: '1/-1', height: bottomSpace }} />}
            </div>
        </div>
    );
}
