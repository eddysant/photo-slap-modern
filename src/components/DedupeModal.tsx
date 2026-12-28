import { useState, useEffect, useRef } from 'react';
import { FiX, FiCheck, FiMaximize2 } from 'react-icons/fi';
import { getFileUrl, getDisplayUrl, formatBytes } from '../utils';
import { pickBest, splitGroup, bytesOf, groupMaxima, gridKeyAction } from '../dedupeBest';
import { planExactClear, confirmPlan, displayPath, duplicateFolders } from '../exactClear';
import {
    type BulkRow, BULK_PAGE_SIZE, initialRow, toggleInRow, setRowMode, rowDecision,
    pageTotals, confirmTrash, pageCount, pageSlice,
    bulkKeyAction,
} from '../bulkReview';
import { scanEta } from '../scanEta';
import { samplePoints, isFlatFrame } from '../videoSample';
import { fingerprintOf, SIDE } from '../photoMatch';
import { closenessAt, groupsAt, settleLevel, lookAsFarAs, LEVEL_STEP, LOOSEST, type Matches } from '../similarity';
import { findSimilar } from '../findSimilar';
import { createHold, type HeldAction } from '../heldAction';
import { UNDO_WINDOW_MS } from '../hooks/usePendingDeletes';
import { splitKnown, inScanOrder, withStamps, scanStatus, type PathHash } from '../hashReuse';
import {
    type DedupeHistory, type FileStat,
    loadHistory, recordGroup, undecidedFrom,
} from '../dedupeHistory';
import {
    type DedupeSession, type SessionStep,
    SESSION_VERSION, saveRow, resumeSession, describeSession,
} from '../dedupeSession';
import { createDelayedWrite, type DelayedWrite } from '../delayedWrite';
import type { PHashMessage, PHashRequest } from '../workers/phashWorker';

const isVideoFile = (p: string) => /\.(mp4|mov|webm|mkv|ogg|gifv)$/i.test(p);

interface DedupeModalProps {
    isOpen: boolean;
    onClose: () => void;
    /** All folders of the current session — duplicates group across them. */
    rootPaths: string[];
    /** Called whenever files are moved to Trash so the slideshow can drop them. */
    onFilesDeleted?: (paths: string[]) => void;
}

interface DuplicateGroup {
    hash: string;
    files: string[]; // Absolute paths
    type: 'exact' | 'similar';
}

interface Dimensions { w: number; h: number }
interface FileInfo { size: number; mtimeMs: number }

// One knob instead of "Exact vs Similar": 0 is byte-identical, the rest
// compare what the photos look like, more and more loosely. These are the
// marks along it; it can be left anywhere between two of them.
const MATCH_MARKS = [
    { label: 'Exact', desc: 'Byte-for-byte identical files only. The safest level — a match is always a true duplicate.' },
    { label: 'Strict', desc: 'The same photo saved another way — resized, re-saved, converted or recoloured.' },
    { label: 'Normal', desc: 'Also copies that were cropped, straightened, turned or mirrored.' },
    { label: 'Loose', desc: 'Also similar shots — bursts, and the same scene a moment later. Expect some false matches; review carefully.' },
    { label: 'Loosest', desc: 'Also heavy crops, and scenes that have moved on. Expect plenty of false matches; review every one.' },
];

const matchLabel = (level: number) => (Number.isInteger(level)
    ? MATCH_MARKS[level].label
    : `Between ${MATCH_MARKS[Math.floor(level)].label} and ${MATCH_MARKS[Math.ceil(level)].label}`);

/** What a level asks for, in numbers: what changes between two marks. */
function matchNumbers(level: number): string {
    const { likeness, overlap } = closenessAt(level);
    return `At least ${(likeness * 100).toFixed(1).replace('.0', '')}% alike where they overlap, sharing ${Math.round(overlap * 100)}% of the picture or more.`;
}

function MatchSlider({ level, onChange, marks = true }: { level: number; onChange: (level: number) => void; marks?: boolean }) {
    return (
        <>
            <input
                type="range"
                min={0}
                max={LOOSEST}
                step={LEVEL_STEP}
                value={level}
                aria-label="How alike photos have to be"
                aria-valuetext={matchLabel(level)}
                onChange={e => onChange(settleLevel(parseFloat(e.target.value)))}
                // Let go of, it gives the keys back to the page.
                onPointerUp={e => e.currentTarget.blur()}
                className="scrubber strictness-slider"
            />
            {marks && (
                <div className="strictness-labels">
                    {MATCH_MARKS.map((mark, i) => (
                        <button
                            key={mark.label}
                            className={`text-btn ${i === level ? 'strictness-active' : ''}`}
                            onClick={() => onChange(i)}
                        >
                            {mark.label}
                        </button>
                    ))}
                </div>
            )}
        </>
    );
}

/**
 * Tiles show a display-sized variant, never the original: a group can be a
 * burst of thirty, and thirty full-resolution camera photos is several
 * gigabytes of decoded bitmap for a grid of 200px squares. Videos show their
 * first frame at their own size, which is also where their dimensions come
 * from — a video is never scaled, so what the element reports is the original.
 */
const TILE_DIM = 512;
const PREVIEW_DIM = 2048;

function TileMedia({ path, onVideoDimensions }: {
    path: string;
    onVideoDimensions: (path: string, dims: Dimensions) => void;
}) {
    if (isVideoFile(path)) {
        return (
            <video
                src={getFileUrl(path)}
                muted
                preload="metadata"
                onLoadedMetadata={e => onVideoDimensions(path, { w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })}
            />
        );
    }
    return <img src={getDisplayUrl(path, TILE_DIM)} alt="" loading="lazy" />;
}

function splitPath(path: string) {
    const parts = path.split(/[/\\]/);
    const name = parts.pop() ?? path;
    return { name, folder: parts.join('/') };
}

/** A page of rows, or one group's picks, to be put back just as it was. */
interface BulkPlace { page: number; rows: (BulkRow | undefined)[] }
interface GridPlace { index: number; keep: Set<string> }

/** How long a change to the review may go unsaved. */
const SESSION_SAVE_MS = 1000;
/** How long the slider has to rest before the page under it is made again. */
const REGROUP_MS = 250;

type Held = { step: 'bulk'; at: BulkPlace } | { step: 'review'; at: GridPlace };

interface ReviewState {
    step: string;
    groups: DuplicateGroup[];
    bulkPage: number;
    bulkRows: BulkRow[];
    bulkMeasured: boolean;
    currentGroupIndex: number;
    groupFiles: string[];
    keep: Set<string>;
    measured: boolean;
    reviewedBefore: number;
    scanRoots: string[];
    preferFolder: string | null;
    freedBytes: number;
    trashedCount: number;
    matches: Matches | null;
    shownLevel: number;
    includeVideos: boolean;
}

/**
 * The review as it stands, to be saved. `held` is a page or group whose picks
 * are not on screen: one still waiting to be trashed, which a quit during its
 * undo window would lose, or one about to be put back.
 * Null once it has all been gone through; undefined while copies are being
 * cleared or the slider is where nothing matches, when there is nothing new to
 * say.
 */
function sessionOf(now: ReviewState, held: Held | null, stats: Record<string, FileStat>): DedupeSession | null | undefined {
    const step = held?.step ?? now.step;
    if (step === 'clearing') return undefined;
    if (step !== 'exactSummary' && step !== 'bulk' && step !== 'review') return null;

    let from = 0;
    let rows: (BulkRow | undefined)[] = [];
    if (step === 'bulk') {
        const page = held?.step === 'bulk' ? held.at.page : now.bulkPage;
        from = page * BULK_PAGE_SIZE;
        if (held?.step === 'bulk') rows = held.at.rows;
        else if (now.bulkMeasured && now.bulkRows[0]?.files === now.groups[from]?.files) rows = now.bulkRows;
    } else if (step === 'review') {
        from = held?.step === 'review' ? held.at.index : now.currentGroupIndex;
        const files = now.groups[from]?.files;
        if (held?.step === 'review') rows = [{ files, keep: held.at.keep, mode: 'pick' }];
        else if (now.measured && now.groupFiles === files) rows = [{ files, keep: now.keep, mode: 'pick' }];
    }
    const left = now.groups.slice(from);
    const inUse = left.flatMap(g => g.files).concat(now.matches?.files ?? []);
    if (left.length === 0) return now.matches ? undefined : null;
    return {
        version: SESSION_VERSION,
        savedAt: Date.now(),
        roots: now.scanRoots,
        strictness: now.shownLevel,
        step: step satisfies SessionStep,
        type: left[0].type,
        total: now.reviewedBefore + now.groups.length,
        groups: left.map(g => g.files),
        stats: Object.fromEntries(inUse.filter(f => stats[f]).map(f => [f, stats[f]])),
        rows: rows.flatMap(row => (row ? [saveRow(row)] : [])),
        preferFolder: now.preferFolder,
        freedBytes: now.freedBytes,
        trashedCount: now.trashedCount,
        ...(now.matches ? { matches: now.matches, includeVideos: now.includeVideos } : {}),
    };
}

export function DedupeModal({ isOpen, onClose, rootPaths, onFilesDeleted }: DedupeModalProps) {
    const [step, setStep] = useState<'intro' | 'scanning' | 'exactSummary' | 'clearing' | 'bulk' | 'review' | 'done'>('intro');
    /**
     * Similar groups are reviewed a page at a time (bulkReview.ts): every
     * row on screen with its best photo already kept, and one Apply for the
     * page. The rows are the page's working state; `bulkBest` is each row's
     * pre-pick, for the badge.
     */
    const [bulkPage, setBulkPage] = useState(0);
    const [bulkRows, setBulkRows] = useState<BulkRow[]>([]);
    const [bulkBest, setBulkBest] = useState<(string | null)[]>([]);
    const [bulkMeasured, setBulkMeasured] = useState(false);
    /** The row the keys act on (Up and Down), and the photo under the pointer (Space). */
    const [bulkFocus, setBulkFocus] = useState(0);
    const [bulkHover, setBulkHover] = useState<string | null>(null);
    /**
     * The undo window (heldAction.ts). An Apply moves on at once but its
     * trash waits UNDO_WINDOW_MS; `pendingTrash` drives the undo bar, and the
     * restore refs put a page or a group back exactly as it was left — the
     * measure effects would otherwise rebuild it from the pre-pick.
     */
    const holdRef = useRef(createHold(UNDO_WINDOW_MS));
    const [pendingTrash, setPendingTrash] = useState<{ files: number; bytes: number; key: number } | null>(null);
    const bulkRestoreRef = useRef<BulkPlace | null>(null);
    const gridRestoreRef = useRef<GridPlace | null>(null);
    /**
     * The review as it can be picked up again (dedupeSession.ts). `live` is
     * whether there is one to save; `held` is the page or group whose trash
     * is still waiting, which is where a review cut short now has got to;
     * `reviewedBefore` counts the groups gone through before it was resumed.
     */
    const [session, setSession] = useState<DedupeSession | null>(null);
    const [resumeNote, setResumeNote] = useState('');
    const [reviewedBefore, setReviewedBefore] = useState(0);
    const liveRef = useRef(false);
    const heldRef = useRef<Held | null>(null);
    /**
     * Exact groups can be cleared in one step (exactClear.ts): every copy is
     * the same bytes, so the grid could only ever say "keep one". The folder
     * whose copies should win, when copies are spread across folders.
     */
    const [preferFolder, setPreferFolder] = useState<string | null>(null);
    const [clearProgress, setClearProgress] = useState({ done: 0, total: 0 });
    /** Files the clear left alone because they changed after the scan compared them. */
    const [clearSkipped, setClearSkipped] = useState(0);
    const cancelClearRef = useRef(false);
    /** Where the slider is, and the level the groups on screen were made at. */
    const [strictness, setStrictness] = useState(0);
    const [shownLevel, setShownLevel] = useState(0);
    /** What a similar scan found, from which the slider makes groups of any level. Null in an exact review. */
    const [matches, setMatches] = useState<Matches | null>(null);
    const [includeVideos, setIncludeVideos] = useState(true);
    const [progress, setProgress] = useState(0);
    /** "1,204 / 48,000 · 38 files/s · about 21 min left", under the bar. */
    const [etaLabel, setEtaLabel] = useState('');
    const [statusMsg, setStatusMsg] = useState('');
    const [groups, setGroups] = useState<DuplicateGroup[]>([]);
    const [currentGroupIndex, setCurrentGroupIndex] = useState(0);
    /**
     * Groups this scan found and did not show, because every pair in them had
     * already been decided. The user has to be told: a scan that reports four
     * groups when it found sixteen is otherwise just wrong.
     */
    const [suppressed, setSuppressed] = useState(0);
    const [decisionCount, setDecisionCount] = useState(0);

    /**
     * The group on screen, all of it at once. The review used to walk a group
     * pairwise — keeper against each challenger in turn — which made a burst
     * of twelve eleven decisions. Now it is one: the grid shows the group with
     * the best file already picked (see dedupeBest.ts), Enter keeps the
     * selection and trashes the rest.
     */
    const [groupFiles, setGroupFiles] = useState<string[]>([]);
    /** What the user wants to keep. Starts as the pre-pick; never empty when applied. */
    const [keep, setKeep] = useState<Set<string>>(new Set());
    const [best, setBest] = useState<string | null>(null);
    /** The pre-pick is not offered until the group has been measured, or Enter could act on a guess. */
    const [measured, setMeasured] = useState(false);
    const [preview, setPreview] = useState<string | null>(null);
    const [hovered, setHovered] = useState<number | null>(null);
    const [busy, setBusy] = useState(false);
    /** Bytes this review has actually sent to the Trash — the number the user came for. */
    const [freedBytes, setFreedBytes] = useState(0);
    const [trashedCount, setTrashedCount] = useState(0);

    // Sizes come from one `files:getInfo` batch when the review starts;
    // original dimensions from `files:getDimensions` per group (headers only),
    // and for videos from the element itself.
    const [fileInfos, setFileInfos] = useState<Record<string, FileInfo>>({});
    const [dimensions, setDimensions] = useState<Record<string, Dimensions>>({});

    const workerRef = useRef<{ terminate(): void } | null>(null);
    /**
     * Which scan is running. Terminating the worker stops only the hashing it
     * does itself: closed while files were being listed, or while videos were
     * being sampled here on the main thread, a scan carried on behind the
     * closed window — and then put its results into whatever the reopened
     * window was showing. Every step after an await checks it is still wanted.
     */
    const scanIdRef = useRef(0);
    /** Files the review tried to trash but couldn't, reported at the end. */
    const failedDeletesRef = useRef<string[]>([]);
    /**
     * Previous answers, in a ref: the review reads it on every advance, and a
     * re-render per decision would remount the compare cards.
     */
    const historyRef = useRef<DedupeHistory>({});
    /**
     * Sizes and mtimes of every file in the found groups, so a decision can
     * be checked against the file as it is now rather than as it was. The
     * compare cards want the same numbers, so they share them.
     */
    const statsRef = useRef<Record<string, FileStat>>({});

    // The folders to scan: defaults to the whole open session, but a folder
    // can be picked here directly (the modal is reachable from the start screen).
    const [scanRoots, setScanRoots] = useState<string[]>(rootPaths);

    const reviewState = {
        step, groups, bulkPage, bulkRows, bulkMeasured, currentGroupIndex, groupFiles, keep, measured,
        reviewedBefore, scanRoots, preferFolder, freedBytes, trashedCount, matches, shownLevel, includeVideos,
    };
    const reviewRef = useRef(reviewState);
    const saverRef = useRef<DelayedWrite | null>(null);
    useEffect(() => {
        reviewRef.current = reviewState;
        saverRef.current ??= createDelayedWrite(() => {
            if (!liveRef.current) return;
            // Picks about to be put back count too: they are not on the page
            // until its photos have been measured.
            const { step: at, bulkPage: page, currentGroupIndex: index } = reviewRef.current;
            const [bulk, grid] = [bulkRestoreRef.current, gridRestoreRef.current];
            const next = sessionOf(reviewRef.current, heldRef.current
                ?? (at === 'bulk' && bulk?.page === page ? { step: 'bulk', at: bulk } : null)
                ?? (at === 'review' && grid?.index === index ? { step: 'review', at: grid } : null), statsRef.current);
            if (next === null) liveRef.current = false; // gone through
            if (next !== undefined) void window.api.putDedupeSession(next);
        }, SESSION_SAVE_MS);
        if (liveRef.current) saverRef.current.request();
    // `reviewState` is these, in a new object each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [...Object.values(reviewState), pendingTrash]);

    // Reset when opened
    useEffect(() => {
        scanIdRef.current++; // opened, closed or pointed at other folders
        saverRef.current?.flush();
        if (isOpen) {
            liveRef.current = false;
            bulkRestoreRef.current = null;
            gridRestoreRef.current = null;
            setMatches(null);
            setSession(null);
            setResumeNote('');
            setReviewedBefore(0);
            void window.api.getDedupeSession().then(setSession, () => { });
            setStep('intro');
            setGroups([]);
            setProgress(0);
            setScanRoots(rootPaths);
            setFileInfos({});
            setDimensions({});
            setFreedBytes(0);
            setTrashedCount(0);
            setPreview(null);
            setPreferFolder(null);
            setClearSkipped(0);
            setBulkPage(0);
            setBulkRows([]);
            cancelClearRef.current = false;
            failedDeletesRef.current = [];
            statsRef.current = {};
            setSuppressed(0);
            void window.api.getStore('dedupeDecisions').then(raw => {
                historyRef.current = loadHistory(raw);
                setDecisionCount(Object.keys(historyRef.current).length);
            });
        }
    }, [isOpen, rootPaths]);

    const saveHistory = (next: DedupeHistory) => {
        historyRef.current = next;
        setDecisionCount(Object.keys(next).length);
        void window.api.setStore('dedupeDecisions', next);
    };

    const chooseFolder = async () => {
        const dir = await window.api.pickDirectory();
        if (dir) setScanRoots([dir]);
    };

    const rootsLabel = scanRoots.length === 0
        ? 'No folder selected'
        : scanRoots.length === 1
            ? scanRoots[0].split(/[/\\]/).pop()
            : `${scanRoots.length} folders`;

    // Kill any in-flight hashing when the modal closes/unmounts
    useEffect(() => {
        if (!isOpen && workerRef.current) {
            workerRef.current.terminate();
            workerRef.current = null;
        }
        return () => {
            workerRef.current?.terminate();
            workerRef.current = null;
        };
    }, [isOpen]);

    // The grid's restore compares against the index without depending on it.
    const currentIndexRef = useRef(currentGroupIndex);
    useEffect(() => { currentIndexRef.current = currentGroupIndex; }, [currentGroupIndex]);

    // Load the files of the group under review
    useEffect(() => {
        if (step === 'review') {
            setGroupFiles(groups[currentGroupIndex]?.files ?? []);
        }
    }, [step, currentGroupIndex, groups]);

    /**
     * Measure the group, then pre-pick. The thumbnails are display-sized, so
     * their pixels say nothing about the originals; main reads the real
     * dimensions from each file's header. Cancelled on a group change, or a
     * slow answer for the last group would pick a file that is not on screen.
     */
    useEffect(() => {
        if (step !== 'review' || groupFiles.length === 0) return;
        let cancelled = false;
        setMeasured(false);
        setPreview(null);
        setHovered(null);
        const images = groupFiles.filter(p => !isVideoFile(p));
        void window.api.getFileDimensions(images).catch(() => ({})).then(found => {
            if (cancelled) return;
            setDimensions(prev => ({ ...prev, ...found }));
            const pick = pickBest(groupFiles, statsRef.current, found);
            setBest(pick);
            const restore = gridRestoreRef.current;
            gridRestoreRef.current = null;
            // An undo puts back the selection the group was applied with.
            setKeep(restore && restore.index === currentIndexRef.current && restore.keep.size > 0
                ? restore.keep
                : new Set(pick ? [pick] : []));
            setMeasured(true);
        });
        return () => { cancelled = true; };
    }, [step, groupFiles]);

    const recordVideoDimensions = (path: string, dims: Dimensions) => {
        setDimensions(prev => (prev[path]?.w === dims.w && prev[path]?.h === dims.h ? prev : { ...prev, [path]: dims }));
    };

    /** `found`: identical files, or what a similar scan made of them and the level to start at. */
    const enterReview = async (found: DuplicateGroup[] | { matches: Matches; level: number }, scanId: number) => {
        if (scanId !== scanIdRef.current) return;
        const similar = Array.isArray(found) ? null : found;
        const atLevel = (level: number): DuplicateGroup[] =>
            groupsAt(similar!.matches, level).map(files => ({ hash: '', files, type: 'similar' as const }));
        const all = Array.isArray(found) ? found : atLevel(found.matches.loosest);
        if (all.length === 0) {
            setSuppressed(0);
            setStatusMsg(similar ? 'No similar files found!' : 'No exact duplicates found!');
            setStep('done');
            return;
        }

        // One batch over the files of the found groups — bounded by what
        // matched, not by the library — so a decision can be checked against
        // the file as it is now. It also pre-fills the compare cards' sizes.
        const paths = [...new Set(all.flatMap(g => g.files))];
        const stats = await window.api.getFileInfo(paths).catch(() => ({}));
        if (scanId !== scanIdRef.current) return;
        statsRef.current = stats;
        setFileInfos(stats);

        const undecided = (groupList: DuplicateGroup[]) => groupList.flatMap(group => {
            const files = undecidedFrom(group.files, historyRef.current, statsRef.current);
            return files ? [{ ...group, files }] : [];
        });
        const here = similar ? atLevel(similar.level) : all;
        const open = undecided(here);
        setSuppressed(here.length - open.length);

        // Nothing at this level is only the end of it if a looser one has nothing either.
        if (open.length === 0 && (!similar || undecided(all).length === 0)) {
            const n = here.length || all.length;
            setSuppressed(n);
            setStatusMsg(`Nothing new to review — you've already answered all ${n} group${n > 1 ? 's' : ''} this found.`);
            setStep('done');
            return;
        }

        setGroups(open);
        setMatches(similar?.matches ?? null);
        setShownLevel(similar?.level ?? 0);
        setReviewedBefore(0);
        liveRef.current = true;
        setCurrentGroupIndex(0);
        // Exact groups stop at a summary first: clearing them all is the
        // common answer, and the one-by-one review is still a click away.
        // Similar groups open as pages of groups, each with its best photo
        // kept: a library-sized scan is thousands of groups, and nearly all of
        // them are a burst or a resave where the pre-pick is the answer.
        setBulkPage(0);
        setStep(similar ? 'bulk' : 'exactSummary');
    };

    /**
     * Make the groups of another level, from what the scan already found. The
     * files are checked against the disk as a review taken up again is, which
     * is also what leaves out everything trashed so far; answers count as they
     * do after a new scan; and picks stay on any group that is still the same.
     */
    const regroup = async (level: number) => {
        if (!matches) return;
        const scanId = scanIdRef.current;
        const wanted = groupsAt(matches, level);
        setBusy(true); // an Apply now would be of a page about to go
        // The page waiting out its undo is about groups that will not be there.
        await holdRef.current.flush();
        const now = await window.api.getFileInfo([...new Set(wanted.flat())]).catch(() => ({}));
        setBusy(false);
        if (scanId !== scanIdRef.current || levelRef.current !== level) return;
        // Not one of them there is a drive that has gone, not an answer.
        if (wanted.length > 0 && Object.keys(now).length === 0) {
            setStrictness(shownLevel);
            return;
        }
        const { bulkMeasured: picked, bulkRows: picks } = reviewRef.current;
        const { groups: open, rows } = resumeSession(
            { groups: wanted, stats: statsRef.current, rows: picked ? picks.map(saveRow) : [] }, now, historyRef.current);
        setSuppressed(0);
        setReviewedBefore(0);
        setBulkRows([]);
        bulkRestoreRef.current = { page: 0, rows };
        setBulkPage(0);
        setGroups(open.map(files => ({ hash: '', files, type: 'similar' as const })));
        setShownLevel(level);
    };
    const levelRef = useRef(strictness);
    const regroupRef = useRef(regroup);
    useEffect(() => { levelRef.current = strictness; regroupRef.current = regroup; });
    useEffect(() => {
        if (step !== 'bulk' || !matches || strictness === shownLevel || strictness === 0 || strictness > matches.loosest) return;
        const timer = setTimeout(() => void regroupRef.current(strictness), REGROUP_MS);
        return () => clearTimeout(timer);
    }, [step, matches, strictness, shownLevel]);

    /**
     * Carry on with the saved review: the photos are checked against the disk
     * and against anything answered since, and the page comes back with its
     * picks. If the drive they are on is not connected, nothing is given up.
     */
    const resumeReview = async () => {
        if (!session) return;
        const scanId = ++scanIdRef.current;
        const stale = () => scanId !== scanIdRef.current;
        const states: Record<string, string> = await window.api.folderStates(session.roots).catch(() => ({}));
        if (stale()) return;
        const away = session.roots.find(root => states[root] !== 'present' && states[root] !== 'missing');
        if (away) {
            setResumeNote(`“${splitPath(away).name}” is on a drive that isn't connected. Connect it and try again.`);
            return;
        }
        await window.api.openDedupeSession();
        const now = await window.api.getFileInfo([...new Set(session.groups.flat().concat(session.matches?.files ?? []))]).catch(() => null);
        if (stale()) return;
        if (!now) {
            setResumeNote('The photos could not be read. Try again.');
            return;
        }
        const { groups: open, rows } = resumeSession(session, now, historyRef.current);
        setScanRoots(session.roots);
        const level = settleLevel(session.strictness);
        setStrictness(level);
        setShownLevel(level);
        setMatches(session.matches ?? null);
        setIncludeVideos(session.includeVideos ?? includeVideos);
        setFreedBytes(session.freedBytes);
        setTrashedCount(session.trashedCount);
        if (open.length === 0) {
            void window.api.putDedupeSession(null);
            setStatusMsg('Nothing is left of that review: its photos have gone or changed since, or been decided.');
            setStep('done');
            return;
        }
        // As the scan saw them: a photo changed since is not what it compared.
        statsRef.current = session.stats;
        setFileInfos(now);
        setGroups(open.map(files => ({ hash: '', files, type: session.type })));
        setReviewedBefore(Math.max(0, session.total - open.length));
        setPreferFolder(session.preferFolder);
        setBulkPage(0);
        setCurrentGroupIndex(0);
        if (session.step === 'bulk') bulkRestoreRef.current = { page: 0, rows };
        if (session.step === 'review' && rows[0]) gridRestoreRef.current = { index: 0, keep: new Set(rows[0].keep) };
        liveRef.current = true;
        setStep(session.step);
    };

    const forgetSession = () => {
        setSession(null);
        void window.api.putDedupeSession(null);
    };

    /**
     * Measure a page, then pre-pick every row on it. Dimensions come from the
     * originals' headers, a page at a time — measuring every group up front
     * would be thousands of header reads before the first page could show.
     * Cancelled on a page change, or a slow answer would overwrite the rows
     * of the page now on screen.
     */
    useEffect(() => {
        if (step !== 'bulk') return;
        const onPage = pageSlice(groups, bulkPage);
        if (onPage.length === 0) return;
        let cancelled = false;
        setBulkMeasured(false);
        setPreview(null);
        const images = onPage.flatMap(g => g.files).filter(p => !isVideoFile(p));
        void window.api.getFileDimensions(images).catch(() => ({})).then(found => {
            if (cancelled) return;
            setDimensions(prev => ({ ...prev, ...found }));
            const restore = bulkRestoreRef.current;
            bulkRestoreRef.current = null;
            // An undo, or a review taken up again: the page as it was left, edits and all.
            const left = restore && restore.page === bulkPage ? restore.rows : [];
            const best = onPage.map(g => pickBest(g.files, statsRef.current, found));
            setBulkBest(best);
            setBulkRows(onPage.map((g, i) => left[i] ?? initialRow(g.files, best[i])));
            setBulkFocus(0);
            setBulkMeasured(true);
        });
        return () => { cancelled = true; };
    }, [step, groups, bulkPage]);

    const setRow = (index: number, next: BulkRow) =>
        setBulkRows(rows => rows.map((row, i) => (i === index ? next : row)));

    /**
     * Keeps one copy of every exact group and trashes the rest. The plan is
     * re-checked against the disk first (confirmPlan): a keeper that has
     * changed or gone since the scan takes its whole group out of the plan,
     * so no photo can lose its last copy here. Trashing goes one file at a
     * time through the same `file:delete` as everything else, and the
     * slideshow is told in batches — once per file would re-derive a 50,000
     * photo list thousands of times.
     */
    const clearExact = async () => {
        const planned = planExactClear(groups.map(g => g.files), preferFolder);
        const paths = [...new Set(planned.flatMap(p => [p.keep, ...p.trash]))];
        const now = await window.api.getFileInfo(paths).catch(() => ({}));
        const plan = confirmPlan(planned, statsRef.current, now);
        const total = plan.reduce((n, p) => n + p.trash.length, 0);
        setClearSkipped(planned.reduce((n, p) => n + p.trash.length, 0) - total);

        cancelClearRef.current = false;
        setClearProgress({ done: 0, total });
        setStep('clearing');

        let pending: string[] = [];
        const flush = () => {
            if (pending.length > 0) onFilesDeleted?.(pending);
            pending = [];
        };
        let done = 0;
        let freed = 0;
        let count = 0;
        outer: for (const { trash } of plan) {
            for (const path of trash) {
                if (cancelClearRef.current) break outer;
                const outcome = await window.api.deleteFile(path).catch(() => ({ ok: false }));
                if (outcome.ok) {
                    pending.push(path);
                    freed += bytesOf([path], statsRef.current);
                    count++;
                } else {
                    failedDeletesRef.current.push(path);
                }
                done++;
                if (pending.length >= 200) flush();
                if (done % 10 === 0 || done === total) {
                    setClearProgress({ done, total });
                    setFreedBytes(freed);
                    setTrashedCount(count);
                }
            }
        }
        flush();
        setFreedBytes(freed);
        setTrashedCount(count);

        // Stopped part-way, the review is still there to come back to: what has
        // already gone is left out when it is.
        if (cancelClearRef.current) liveRef.current = false;
        const failed = failedDeletesRef.current.length;
        setStatusMsg(cancelClearRef.current
            ? `Stopped after ${done} of ${total} copies.`
            : failed === 0
                ? 'Exact duplicates cleared!'
                : `Exact duplicates cleared — but ${failed} file${failed > 1 ? 's' : ''} could not be moved to Trash.`);
        setStep('done');
    };

    /** Closing mid-clear stops it: nothing should keep trashing behind a closed window. */
    const close = () => {
        cancelClearRef.current = true;
        // Closing is not an undo: a held trash goes through now.
        void holdRef.current.flush();
        onClose();
    };

    // Quitting is not an undo either, and the window can close the modal
    // without going through `close` (App owns isOpen).
    useEffect(() => {
        const flush = () => {
            saverRef.current?.flush(); // first, while the held page is still where it is
            void holdRef.current.flush();
        };
        window.addEventListener('beforeunload', flush);
        return () => {
            window.removeEventListener('beforeunload', flush);
            saverRef.current?.flush();
        };
    }, []);
    useEffect(() => {
        if (!isOpen) void holdRef.current.flush();
    }, [isOpen]);

    // Fingerprint of a sampled video frame: about a second in, and later
    // if that frame is flat (videoSample.ts). Runs on the main thread — video
    // decoding isn't worker-friendly. Null when there is nothing to compare.
    const hashVideoFrame = (src: string): Promise<string | null> => new Promise(resolve => {
        const video = document.createElement('video');
        let settled = false;
        let points: number[] = [];
        let attempt = 0;
        const finish = (hash: string | null) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            video.removeAttribute('src');
            video.load();
            resolve(hash);
        };
        const timer = setTimeout(() => finish(null), 15000);
        video.muted = true;
        video.preload = 'auto';
        // media:// is a different origin than the app; without CORS mode the
        // canvas is tainted and getImageData throws
        video.crossOrigin = 'anonymous';
        video.onloadeddata = () => {
            // No picture at all (an audio-only file): nothing to compare.
            if (video.videoWidth === 0) return finish(null);
            points = samplePoints(video.duration);
            video.currentTime = points[0];
        };
        video.onseeked = () => {
            try {
                const canvas = document.createElement('canvas');
                canvas.width = SIDE;
                canvas.height = SIDE;
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                if (!ctx) return finish(null);
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(video, 0, 0, SIDE, SIDE);
                const frame = ctx.getImageData(0, 0, SIDE, SIDE);
                if (!isFlatFrame(frame.data)) return finish(fingerprintOf(frame.data, video.videoWidth / video.videoHeight));
                if (++attempt < points.length) video.currentTime = points[attempt];
                else finish(null); // flat everywhere it was looked at
            } catch {
                finish(null);
            }
        };
        video.onerror = () => finish(null);
        video.src = getFileUrl(src);
    });

    const startScan = async () => {
        const scanId = ++scanIdRef.current;
        const stale = () => scanId !== scanIdRef.current;
        await holdRef.current.flush();
        if (stale()) return;
        // Until this one has something to review, the last is still the one saved.
        saverRef.current?.flush();
        liveRef.current = false;
        setStep('scanning');
        setProgress(0);
        setStatusMsg('Scanning files...');

        try {
            if (strictness === 0) {
                const result = await window.api.scanDedupeExact(scanRoots, includeVideos);
                await enterReview(result.map(g => ({ ...g, type: 'exact' as const })), scanId);
                return;
            }

            // Similarity scan: images fingerprinted in a worker; videos
            // (optional) by a sampled frame on the main thread.
            setStatusMsg('Finding files...');
            const images = await window.api.scanDedupeFiles(scanRoots, 'images');
            const videos = includeVideos ? await window.api.scanDedupeFiles(scanRoots, 'videos') : [];
            if (stale()) return;
            const all = [...images, ...videos];

            // Hashes an earlier scan computed are still good for any file
            // that has not changed since, so only the rest are hashed. The
            // stamps are each file's size:mtime *now*, before any hashing,
            // and go back with every hash that is stored.
            const { known, stamps } = await window.api.getCachedHashes(all);
            if (stale()) return;
            const img = splitKnown(images, known);
            const vid = splitKnown(videos, known);
            const reused = img.cached.length + vid.cached.length;
            const toHash = img.missing.length + vid.missing.length;
            const remember = (hashes: PathHash[]) => {
                const entries = withStamps(hashes, stamps);
                if (entries.length > 0) void window.api.putCachedHashes(entries);
            };

            setStatusMsg(scanStatus(toHash, reused));
            setEtaLabel('');
            const hashStart = performance.now();
            const tick = (done: number) => {
                setProgress(Math.round((done / toHash) * 100));
                setEtaLabel(scanEta(done, toHash, performance.now() - hashStart).label);
            };
            setProgress(toHash === 0 ? 100 : 0);

            const fresh: PathHash[] = [];
            if (img.missing.length > 0) {
                const worker = new Worker(new URL('../workers/phashWorker.ts', import.meta.url), { type: 'module' });
                workerRef.current = worker;

                const imageHashes = await new Promise<PathHash[]>((resolve, reject) => {
                    worker.onmessage = (e: MessageEvent<PHashMessage>) => {
                        if (e.data.type === 'progress') {
                            tick(e.data.done);
                        } else if (e.data.type === 'hashes') {
                            // Stored as they arrive: a scan closed at 90%
                            // keeps the 90%.
                            remember(e.data.hashes);
                        } else {
                            resolve(e.data.hashes);
                        }
                    };
                    worker.onerror = (e) => reject(new Error(e.message));
                    worker.postMessage({ paths: img.missing } satisfies PHashRequest);
                });
                worker.terminate();
                workerRef.current = null;
                fresh.push(...imageHashes);
            }

            for (let i = 0; i < vid.missing.length; i++) {
                const hash = await hashVideoFrame(vid.missing[i]);
                // What was hashed is kept either way: the next scan reuses it.
                if (hash) {
                    const entry = { path: vid.missing[i], hash };
                    fresh.push(entry);
                    remember([entry]);
                }
                if (stale()) return;
                tick(img.missing.length + i + 1);
            }

            // Group by similarity, transitively (A~B and B~C land together).
            // In scan order whatever was cached: a group's first file is the
            // one the review offers to keep.
            setStatusMsg('Comparing...');
            setEtaLabel('');
            setProgress(0);
            // In workers: a large library is a while of comparing, and the
            // window must not freeze for it.
            const hashes = inScanOrder(all, [...img.cached, ...vid.cached, ...fresh]);
            const search = findSimilar(
                hashes,
                lookAsFarAs(strictness, hashes.length),
                done => setProgress(Math.round(done * 100)),
            );
            workerRef.current = search;
            const matches = await search.matches;
            workerRef.current = null;

            await enterReview({ matches, level: strictness }, scanId);
        } catch (e) {
            if (stale()) return;
            console.error(e);
            setStatusMsg('Error during scan.');
            setStep('done');
        }
    };

    const nextGroup = () => {
        if (currentGroupIndex < groups.length - 1) {
            setCurrentGroupIndex(prev => prev + 1);
        } else {
            const failed = failedDeletesRef.current.length;
            setStatusMsg(failed === 0
                ? 'All duplicates resolved!'
                : `All duplicates resolved — but ${failed} file${failed > 1 ? 's' : ''} could not be moved to Trash.`);
            setStep('done');
        }
    };

    const deleteFile = async (path: string) => {
        // `file:delete` answers with `{ ok, reason? }`, not a boolean — an
        // object is always truthy, so this reported every refusal as a
        // success and the final count of files the Trash would not take was
        // permanently zero.
        const outcome = await window.api.deleteFile(path);
        if (outcome.ok) onFilesDeleted?.([path]);
        // A file that couldn't be trashed still leaves the review — repeating
        // the same group would just trap the user — but saying nothing would
        // leave them believing it was deleted.
        else failedDeletesRef.current.push(path);
        return outcome.ok;
    };

    /**
     * Every non-destructive answer goes through here, and so into the store.
     * A group is recorded as all of its pairs: groups are not stable between
     * scans, pairs are (dedupeHistory.ts).
     */
    const remember = (files: string[], verdict: 'kept' | 'skipped') => {
        if (files.length >= 2) saveHistory(recordGroup(historyRef.current, files, verdict, statsRef.current));
    };

    const resolveGroup = async (action: 'apply' | 'keepAll' | 'skip') => {
        if (busy || !measured) return;
        if (action === 'skip') {
            remember(groupFiles, 'skipped');
            nextGroup();
            return;
        }
        if (action === 'keepAll') {
            remember(groupFiles, 'kept');
            nextGroup();
            return;
        }
        const { kept, trash } = splitGroup(groupFiles, keep);
        // Nothing kept would trash the whole group, which is never what a
        // duplicate review means; the button is disabled, and so is this.
        if (kept.length === 0) return;
        const snapshot: GridPlace = { index: currentGroupIndex, keep: new Set(keep) };
        // Moves on now; the trash waits out the undo window.
        nextGroup();
        await holdTrash({
            commit: async () => {
                // Checked against the disk like the page view and the exact
                // clear: the window is long enough for the kept photo to have
                // gone, and then this would trash the last copy of it.
                const now = await window.api.getFileInfo([...kept, ...trash]).catch(() => ({}));
                const { confirmed, leftAlone } = confirmTrash([{ kind: 'trash', keep: kept, trash }], statsRef.current, now);
                setClearSkipped(prev => prev + leftAlone);
                let freed = 0;
                let count = 0;
                for (const path of confirmed.flatMap(d => d.trash)) {
                    if (await deleteFile(path)) {
                        freed += bytesOf([path], statsRef.current);
                        count++;
                    }
                }
                setFreedBytes(prev => prev + freed);
                setTrashedCount(prev => prev + count);
                // Two or more kept on purpose are a decision about those files too.
                remember(kept, 'kept');
                reportFailures();
            },
            undo: () => {
                gridRestoreRef.current = snapshot;
                setStep('review');
                setCurrentGroupIndex(snapshot.index);
            },
        }, trash.length, bytesOf(trash, statsRef.current), { step: 'review', at: snapshot });
    };

    /**
     * Hold a trash for the undo window. One with nothing to trash — a page of
     * keep-alls and skips — is committed at once: there is nothing to undo.
     */
    const holdTrash = async (action: HeldAction, files: number, bytes: number, from: Held) => {
        setBusy(true);
        try {
            if (files === 0) {
                await holdRef.current.flush();
                await action.commit();
                return;
            }
            heldRef.current = from;
            await holdRef.current.hold({
                commit: async () => {
                    setPendingTrash(null);
                    await action.commit();
                    if (heldRef.current === from) heldRef.current = null;
                    saverRef.current?.request();
                },
                undo: () => { heldRef.current = null; setPendingTrash(null); action.undo(); },
            });
            setPendingTrash({ files, bytes, key: Date.now() });
        } finally {
            setBusy(false);
        }
    };

    const undoTrash = () => holdRef.current.undo();

    /** A failure is only known once the trash has actually run, after the window. */
    const reportFailures = () => {
        const failed = failedDeletesRef.current.length;
        if (failed === 0) return;
        setStatusMsg(m => (/^All .* (resolved|reviewed)!$/.test(m)
            ? `${m.replace(/!$/, '')} — but ${failed} file${failed > 1 ? 's' : ''} could not be moved to Trash.`
            : m));
    };

    /**
     * Apply the page: every row's decision at once. The trash decisions are
     * checked against the disk first (confirmTrash) — a photo edited since the
     * scan is left alone, and a row whose kept photos have all changed or gone
     * trashes nothing. Then one pass through the Trash, one report to the
     * slideshow, and every row's answer into the history, so a re-scan does
     * not ask again.
     */
    const applyBulkPage = async () => {
        if (busy || !bulkMeasured || groups.length === 0) return;
        const decisions = bulkRows.map(rowDecision);
        const snapshot: BulkPlace = { page: bulkPage, rows: bulkRows };
        const totals = pageTotals(bulkRows, fileInfos);

        // Move on now; the trash waits out the undo window.
        if (bulkPage < pageCount(groups.length) - 1) {
            setBulkPage(p => p + 1);
        } else {
            setStatusMsg('All similar groups reviewed!');
            setStep('done');
        }

        await holdTrash({
            commit: async () => {
                const trashing = decisions.filter((d): d is Extract<typeof d, { kind: 'trash' }> => d.kind === 'trash');
                const paths = [...new Set(trashing.flatMap(d => [...d.keep, ...d.trash]))];
                const now = paths.length > 0 ? await window.api.getFileInfo(paths).catch(() => ({})) : {};
                const { confirmed, leftAlone } = confirmTrash(trashing, statsRef.current, now);

                const gone: string[] = [];
                let freed = 0;
                for (const d of confirmed) {
                    for (const path of d.trash) {
                        const outcome = await window.api.deleteFile(path).catch(() => ({ ok: false }));
                        if (outcome.ok) {
                            gone.push(path);
                            freed += bytesOf([path], statsRef.current);
                        } else {
                            failedDeletesRef.current.push(path);
                        }
                    }
                }
                if (gone.length > 0) onFilesDeleted?.(gone);
                for (const d of decisions) {
                    if (d.kind === 'keepAll') remember(d.files, 'kept');
                    else if (d.kind === 'skip') remember(d.files, 'skipped');
                    else remember(d.keep, 'kept');
                }
                setFreedBytes(prev => prev + freed);
                setTrashedCount(prev => prev + gone.length);
                setClearSkipped(prev => prev + leftAlone);
                reportFailures();
            },
            undo: () => {
                bulkRestoreRef.current = snapshot;
                setStep('bulk');
                setBulkPage(snapshot.page);
            },
        }, totals.files, totals.bytes, { step: 'bulk', at: snapshot });
    };

    /** Leave the page view for the one-group grid, starting at this page's first group. */
    const reviewOneByOne = () => {
        setCurrentGroupIndex(bulkPage * BULK_PAGE_SIZE);
        setStep('review');
    };

    const toggleKeep = (path: string) => {
        setKeep(prev => {
            const next = new Set(prev);
            if (next.has(path)) next.delete(path); else next.add(path);
            return next;
        });
    };

    /**
     * The modal owns the keyboard while it is open. App's handler listens on
     * the window too, and without this a digit meant to toggle a tile also
     * quick-moved the slide behind the modal, and Backspace trashed it.
     * Capture phase, so this runs first and the slideshow never sees the key.
     */
    const keyState = { step, groupFiles, preview, hovered, best, resolveGroup, toggleKeep, applyBulkPage, undoTrash, onClose: close, bulkRows, bulkFocus, bulkHover, bulkBest, setRow };
    const keyStateRef = useRef(keyState);
    useEffect(() => { keyStateRef.current = keyState; });
    useEffect(() => {
        if (!isOpen) return;
        const onKey = (e: KeyboardEvent) => {
            // ⌘Z undoes a held trash; App's own ⌘Z would undo a slideshow
            // delete behind the modal instead, so it is taken here first.
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && keyStateRef.current.undoTrash()) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            if (e.metaKey || e.ctrlKey) return; // other menu chords stay the menu's
            e.stopPropagation();
            const k = keyStateRef.current;
            const target = e.target as HTMLElement | null;
            if (['INPUT', 'SELECT', 'TEXTAREA'].includes(target?.tagName ?? '')) return;
            if (e.key === 'Escape') {
                e.preventDefault();
                if (k.preview) setPreview(null); else k.onClose();
                return;
            }
            if (k.step === 'bulk') {
                const action = bulkKeyAction(e.key);
                if (!action) return;
                e.preventDefault();
                const row = k.bulkRows[k.bulkFocus];
                if (action.kind === 'apply') {
                    setPreview(null);
                    void k.applyBulkPage();
                } else if (action.kind === 'focus') {
                    const next = Math.max(0, Math.min(k.bulkRows.length - 1, k.bulkFocus + action.delta));
                    setBulkFocus(next);
                    document.querySelectorAll('.bulk-row')[next]?.scrollIntoView({ block: 'nearest' });
                } else if (action.kind === 'preview') {
                    setPreview(k.preview ? null : (k.bulkHover ?? (k.bulkBest[k.bulkFocus] ?? row?.files[0] ?? null)));
                } else if (row) {
                    if (action.kind === 'toggle') {
                        const path = row.files[action.index];
                        if (path) k.setRow(k.bulkFocus, toggleInRow(row, path));
                    } else {
                        k.setRow(k.bulkFocus, setRowMode(row, action.kind));
                    }
                }
                return;
            }
            if (k.step !== 'review') return;
            const action = gridKeyAction(e.key);
            if (!action) return;
            e.preventDefault();
            if (action.kind === 'toggle') {
                const path = k.groupFiles[action.index];
                if (path) k.toggleKeep(path);
            } else if (action.kind === 'preview') {
                setPreview(k.preview ? null : (k.groupFiles[k.hovered ?? -1] ?? k.best));
            } else {
                setPreview(null);
                void k.resolveGroup(action.kind);
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [isOpen]);

    if (!isOpen) return null;

    return (
        <div className="dedupe-modal-overlay">
            <div className="dedupe-modal">
                <div className="dedupe-header">
                    <span>DUPLICATE FINDER</span>
                    <button className="close-btn" onClick={close}><FiX /></button>
                </div>

                <div className="dedupe-content">
                    {step === 'intro' && (
                        <div className="step-intro">
                            <div className="dedupe-folder">
                                <span className="dedupe-folder-name" title={scanRoots.join('\n')}>
                                    {rootsLabel}
                                </span>
                                <button className="text-btn" onClick={chooseFolder}>Choose Folder…</button>
                            </div>

                            {session && (
                                <div className="dedupe-resume">
                                    <button className="retro-button primary" onClick={() => void resumeReview()}>
                                        CONTINUE LAST REVIEW
                                    </button>
                                    <span title={session.roots.join('\n')}>
                                        {describeSession(session)} in {session.roots.map(r => splitPath(r).name).join(', ')},
                                        from {new Date(session.savedAt).toLocaleDateString()}
                                    </span>
                                    <button className="text-btn" onClick={forgetSession}>Discard</button>
                                    {resumeNote && <p role="alert">{resumeNote}</p>}
                                </div>
                            )}

                            <div className="strictness-block">
                                <div className="strictness-title">
                                    MATCH LEVEL: <span className="strictness-value">{matchLabel(strictness).toUpperCase()}</span>
                                </div>
                                <MatchSlider level={strictness} onChange={setStrictness} />
                                <p className="strictness-desc">
                                    {MATCH_MARKS[Math.ceil(strictness)].desc}
                                    {strictness > 0 && ` ${matchNumbers(strictness)}`}
                                </p>
                            </div>

                            <div className="dedupe-videos-option">
                                <label className="checkbox-control">
                                    <input type="checkbox" checked={includeVideos} onChange={() => setIncludeVideos(v => !v)} />
                                    Include Videos
                                </label>
                                <small>
                                    {strictness === 0
                                        ? 'Videos are matched by full file contents.'
                                        : 'Videos are matched by a sampled frame — re-encoded copies of the same clip will match.'}
                                </small>
                            </div>

                            <button className={`retro-button ${session ? '' : 'primary'}`} onClick={startScan} disabled={scanRoots.length === 0}>
                                START SCAN
                            </button>

                            {decisionCount > 0 && (
                                <div className="dedupe-history">
                                    <span>
                                        Remembering {decisionCount} pair{decisionCount > 1 ? 's' : ''} you've already
                                        decided — this scan won't ask about them again.
                                    </span>
                                    <button className="text-btn" onClick={() => saveHistory({})}>Forget</button>
                                </div>
                            )}
                        </div>
                    )}

                    {step === 'scanning' && (
                        <div className="step-scanning">
                            <div className="spinner"></div>
                            <h3>{statusMsg}</h3>
                            {strictness > 0 && (
                                <div className="progress-bar-container">
                                    <div className="progress-bar" style={{ width: `${progress}%` }}></div>
                                </div>
                            )}
                            {strictness > 0 && etaLabel && <div className="scan-eta">{etaLabel}</div>}
                        </div>
                    )}

                    {step === 'exactSummary' && (() => {
                        const groupLists = groups.map(g => g.files);
                        const plan = planExactClear(groupLists, preferFolder);
                        const trash = plan.flatMap(p => p.trash);
                        const folders = duplicateFolders(groupLists, scanRoots);
                        return (
                        <div className="step-exact">
                            <h3>
                                {groups.length.toLocaleString()} file{groups.length > 1 ? 's have' : ' has'} identical
                                copies — {trash.length.toLocaleString()} extra cop{trash.length > 1 ? 'ies' : 'y'},{' '}
                                {formatBytes(bytesOf(trash, fileInfos))}
                            </h3>
                            <p className="dedupe-exact-explain">
                                Every copy is byte-for-byte the same file, so nothing is lost by keeping just one.
                                The rest go to the Trash, where Finder's Put Back can still return them.
                                {suppressed > 0 && ` ${suppressed} group${suppressed > 1 ? 's' : ''} you'd already answered ${suppressed > 1 ? 'are' : 'is'} left alone.`}
                            </p>

                            {folders.length > 0 && (
                                <label className="dedupe-exact-prefer">
                                    When copies are in different folders, keep the one in
                                    <select
                                        value={preferFolder ?? ''}
                                        onChange={e => setPreferFolder(e.target.value || null)}
                                    >
                                        <option value="">any folder — the name without "copy"</option>
                                        {folders.map(f => (
                                            <option key={f.folder} value={f.folder}>
                                                {displayPath(f.folder, scanRoots) || '(top level)'} — {f.files.toLocaleString()} duplicate{f.files > 1 ? 's' : ''}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            )}

                            <ul className="dedupe-exact-examples">
                                {plan.slice(0, 5).map(p => (
                                    <li key={p.keep}>
                                        <span className="dedupe-exact-keep"><FiCheck /> {displayPath(p.keep, scanRoots)}</span>
                                        <span className="dedupe-exact-trash">
                                            trash {displayPath(p.trash[0], scanRoots)}
                                            {p.trash.length > 1 && ` +${p.trash.length - 1} more`}
                                        </span>
                                    </li>
                                ))}
                                {plan.length > 5 && <li className="dedupe-exact-more">…and {(plan.length - 5).toLocaleString()} more</li>}
                            </ul>

                            <div className="group-actions">
                                <button className="retro-button primary dedupe-clear-all" onClick={clearExact} disabled={trash.length === 0}>
                                    KEEP ONE OF EACH, TRASH {trash.length.toLocaleString()}
                                </button>
                                <button className="text-btn" onClick={() => setStep('review')}>Review one by one</button>
                            </div>
                        </div>
                        );
                    })()}

                    {step === 'clearing' && (
                        <div className="step-scanning">
                            <div className="spinner"></div>
                            <h3>
                                Moving copies to the Trash — {clearProgress.done.toLocaleString()} / {clearProgress.total.toLocaleString()}
                                {freedBytes > 0 && ` · ${formatBytes(freedBytes)}`}
                            </h3>
                            <div className="progress-bar-container">
                                <div className="progress-bar" style={{ width: `${clearProgress.total ? (clearProgress.done / clearProgress.total) * 100 : 0}%` }}></div>
                            </div>
                            <button className="text-btn" onClick={() => { cancelClearRef.current = true; }}>Stop</button>
                        </div>
                    )}

                    {step === 'bulk' && (() => {
                        const totals = pageTotals(bulkRows, fileInfos);
                        // Beyond what the scan compared: it has to look again.
                        const toScan = matches !== null && (strictness === 0 || strictness > matches.loosest);
                        const pages = pageCount(groups.length);
                        const total = reviewedBefore + groups.length;
                        const first = reviewedBefore + bulkPage * BULK_PAGE_SIZE + 1;
                        const last = Math.min(total, first + BULK_PAGE_SIZE - 1);
                        return (
                        <div className="step-bulk">
                            {matches && (
                                <div className="bulk-level" title={strictness > 0 ? matchNumbers(strictness) : undefined}>
                                    <span>MATCH LEVEL: <span className="strictness-value">{matchLabel(strictness).toUpperCase()}</span></span>
                                    <MatchSlider level={strictness} onChange={setStrictness} marks={false} />
                                    {toScan && (
                                        <button className="text-btn" disabled={busy} onClick={() => void startScan()}>Compare again at this level</button>
                                    )}
                                </div>
                            )}
                            <div className="progress-indicator">
                                {groups.length === 0 ? 'No groups' : `Groups ${first}–${last} of ${total} · page ${bulkPage + 1} / ${pages}`}
                                {suppressed > 0 && ` (${suppressed} already decided)`}
                                {freedBytes > 0 && <span className="dedupe-freed"> · {formatBytes(freedBytes)} freed</span>}
                            </div>

                            <div className="bulk-rows">
                                {groups.length === 0 && (
                                    <p className="bulk-none">
                                        Nothing left to review at this level. Move the slider right for looser matches.
                                    </p>
                                )}
                                {groups.length > 0 && !bulkMeasured && <div className="spinner"></div>}
                                {bulkMeasured && bulkRows.map((row, r) => (
                                    <div key={row.files[0]} className={`bulk-row bulk-mode-${row.mode} ${r === bulkFocus ? 'bulk-focused' : ''}`}
                                        onMouseEnter={() => setBulkFocus(r)}>
                                        <div className="bulk-row-tiles">
                                            {row.files.map(path => {
                                                const isKept = row.mode !== 'pick' || row.keep.has(path);
                                                const dims = dimensions[path];
                                                const info = fileInfos[path];
                                                return (
                                                    <div
                                                        key={path}
                                                        className={`dedupe-tile bulk-tile ${isKept ? 'kept' : 'trashed'}`}
                                                        onClick={() => setRow(r, toggleInRow(row, path))}
                                                        onMouseEnter={() => setBulkHover(path)}
                                                        onMouseLeave={() => setBulkHover(h => (h === path ? null : h))}
                                                        title={path}
                                                    >
                                                        <div className="dedupe-tile-media">
                                                            <TileMedia path={path} onVideoDimensions={recordVideoDimensions} />
                                                            {path === bulkBest[r] && <span className="dedupe-tile-best">BEST</span>}
                                                            <span className="dedupe-tile-verdict">{isKept ? <><FiCheck /> KEEP</> : 'TRASH'}</span>
                                                            <button
                                                                className="dedupe-tile-zoom"
                                                                title="Look closer"
                                                                onClick={e => { e.stopPropagation(); setPreview(path); }}
                                                            >
                                                                <FiMaximize2 />
                                                            </button>
                                                        </div>
                                                        <div className="bulk-tile-meta">
                                                            {dims ? `${dims.w}×${dims.h}` : '?'} · {info ? formatBytes(info.size) : '…'}
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                        <div className="bulk-row-actions">
                                            <button
                                                className={`text-btn ${row.mode === 'keepAll' ? 'strictness-active' : ''}`}
                                                onClick={() => setRow(r, setRowMode(row, 'keepAll'))}
                                                title="These are not duplicates — keep them all"
                                            >Keep all</button>
                                            <button
                                                className={`text-btn ${row.mode === 'skip' ? 'strictness-active' : ''}`}
                                                onClick={() => setRow(r, setRowMode(row, 'skip'))}
                                                title="Decide about this group another time"
                                            >Skip</button>
                                        </div>
                                    </div>
                                ))}
                            </div>

                            <div className="group-actions">
                                <button className="retro-button primary bulk-apply" disabled={!bulkMeasured || busy || groups.length === 0} onClick={() => void applyBulkPage()}>
                                    {totals.files === 0
                                        ? 'NOTHING TO TRASH — NEXT PAGE (ENTER)'
                                        : `TRASH ${totals.files} FROM ${totals.groups} GROUP${totals.groups > 1 ? 'S' : ''} · ${formatBytes(totals.bytes)} (ENTER)`}
                                </button>
                                <button className="text-btn" disabled={groups.length === 0} onClick={reviewOneByOne}>One group at a time</button>
                            </div>
                            <div className="dedupe-hint">
                                The best photo in each group is already kept · click or press 1–9 to keep or trash a photo · ↑↓ choose a row · K keep all · S skip · Space look closer
                            </div>

                            {preview && (
                                <div className="dedupe-preview" onClick={() => setPreview(null)}>
                                    {isVideoFile(preview)
                                        ? <video src={getFileUrl(preview)} muted controls autoPlay loop onClick={e => e.stopPropagation()} />
                                        : <img src={getDisplayUrl(preview, PREVIEW_DIM)} alt="" />}
                                    <div className="dedupe-preview-name">{splitPath(preview).name} — Esc to close</div>
                                </div>
                            )}
                        </div>
                        );
                    })()}

                    {step === 'review' && (() => {
                        const { kept, trash } = splitGroup(groupFiles, keep);
                        const trashBytes = bytesOf(trash, fileInfos);
                        const maxima = groupMaxima(groupFiles, fileInfos, dimensions);
                        return (
                        <div className="step-review">
                            <div className="progress-indicator">
                                Group {reviewedBefore + currentGroupIndex + 1} / {reviewedBefore + groups.length} — {groupFiles.length} files
                                {suppressed > 0 && ` (${suppressed} already decided)`}
                                {freedBytes > 0 && <span className="dedupe-freed"> · {formatBytes(freedBytes)} freed</span>}
                            </div>

                            <div className="dedupe-grid">
                                {groupFiles.map((path, i) => {
                                    const { name, folder } = splitPath(path);
                                    const info = fileInfos[path];
                                    const dims = dimensions[path];
                                    const isKept = keep.has(path);
                                    return (
                                        <div
                                            key={path}
                                            className={`dedupe-tile ${isKept ? 'kept' : 'trashed'}`}
                                            onClick={() => toggleKeep(path)}
                                            onMouseEnter={() => setHovered(i)}
                                            onMouseLeave={() => setHovered(h => (h === i ? null : h))}
                                            title={path}
                                        >
                                            <div className="dedupe-tile-media">
                                                <TileMedia path={path} onVideoDimensions={recordVideoDimensions} />
                                                {i < 10 && <span className="dedupe-tile-key">{i === 9 ? 0 : i + 1}</span>}
                                                {path === best && measured && <span className="dedupe-tile-best">BEST</span>}
                                                <span className="dedupe-tile-verdict">{isKept ? <><FiCheck /> KEEP</> : 'TRASH'}</span>
                                                <button
                                                    className="dedupe-tile-zoom"
                                                    title="Look closer (Space)"
                                                    onClick={e => { e.stopPropagation(); setPreview(path); }}
                                                >
                                                    <FiMaximize2 />
                                                </button>
                                            </div>
                                            <div className="file-meta">
                                                <div className="file-meta-name">{name}</div>
                                                <div className="file-meta-path" title={folder}>{folder}</div>
                                                <div className="file-meta-stats">
                                                    <span className={info && info.size === maxima.size ? 'meta-better' : ''}>
                                                        {info ? formatBytes(info.size) : '…'}
                                                    </span>
                                                    <span className={dims && dims.w * dims.h === maxima.pixels ? 'meta-better' : ''}>
                                                        {dims ? `${dims.w}×${dims.h}` : (measured ? '?' : '…')}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>

                            <div className="group-actions">
                                <button
                                    className="retro-button primary dedupe-apply"
                                    disabled={!measured || busy || kept.length === 0}
                                    onClick={() => resolveGroup('apply')}
                                >
                                    {trash.length === 0
                                        ? 'KEEP ALL (ENTER)'
                                        : `KEEP ${kept.length}, TRASH ${trash.length} · ${formatBytes(trashBytes)} (ENTER)`}
                                </button>
                                <button className="text-btn" disabled={!measured || busy} onClick={() => resolveGroup('keepAll')}>Keep All (K)</button>
                                <button className="text-btn" disabled={!measured || busy} onClick={() => resolveGroup('skip')}>Skip Group (S)</button>
                            </div>
                            <div className="dedupe-hint">Click or press 1–9 to keep or trash a file · Space to look closer</div>

                            {preview && (
                                <div className="dedupe-preview" onClick={() => setPreview(null)}>
                                    {isVideoFile(preview)
                                        ? <video src={getFileUrl(preview)} muted controls autoPlay loop onClick={e => e.stopPropagation()} />
                                        : <img src={getDisplayUrl(preview, PREVIEW_DIM)} alt="" />}
                                    <div className="dedupe-preview-name">{splitPath(preview).name} — Esc to close</div>
                                </div>
                            )}
                        </div>
                        );
                    })()}

                    {pendingTrash && (
                        <div className="dedupe-undo-bar" key={pendingTrash.key}>
                            <span>
                                Moving {pendingTrash.files} file{pendingTrash.files > 1 ? 's' : ''} ({formatBytes(pendingTrash.bytes)}) to the Trash…
                            </span>
                            <button className="text-btn dedupe-undo" onClick={undoTrash}>Undo (⌘Z)</button>
                            <div className="dedupe-undo-timer" style={{ animationDuration: `${UNDO_WINDOW_MS}ms` }} />
                        </div>
                    )}

                    {step === 'done' && (
                        <div className="step-done">
                            <FiCheck size={64} color="#00ff00" />
                            <h3>{statusMsg}</h3>
                            {trashedCount > 0 && (
                                <p className="dedupe-done-note">
                                    {trashedCount} file{trashedCount > 1 ? 's' : ''} moved to the Trash, {formatBytes(freedBytes)}.
                                    Empty the Trash to get the space back.
                                </p>
                            )}
                            {clearSkipped > 0 && (
                                <p className="dedupe-done-note">
                                    {clearSkipped} cop{clearSkipped > 1 ? 'ies were' : 'y was'} left alone — the
                                    file{clearSkipped > 1 ? 's' : ''} changed after the scan compared them.
                                </p>
                            )}
                            {suppressed > 0 && (
                                <p className="dedupe-done-note">
                                    {suppressed} group{suppressed > 1 ? 's' : ''} weren't shown — you'd already
                                    decided every pair in {suppressed > 1 ? 'them' : 'it'}.
                                </p>
                            )}
                            <button className="retro-button" onClick={onClose}>CLOSE</button>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
