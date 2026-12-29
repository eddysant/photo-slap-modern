import { useCallback, useEffect, useRef, useState } from 'react';
import { FiCheck, FiMaximize2, FiX } from 'react-icons/fi';
import {
    KIND_NOTE, KIND_TITLE, NO_SUGGESTIONS, SHOT_KINDS, countOf, stillTheSame, without,
    type ShotKind, type Suggestions,
} from '../badShots';
import { findBadShots } from '../findBadShots';
import { createHold } from '../heldAction';
import { UNDO_WINDOW_MS, cleanTrashReason } from '../hooks/usePendingDeletes';
import { scanEta } from '../scanEta';
import { formatBytes, getDisplayUrl } from '../utils';

/**
 * Photos that may have gone wrong, a page at a time (`badShots.ts` says which
 * and why). Nothing is marked until the user marks it. Applying a page sends
 * what is marked to the Trash, after the same undo window as the duplicate
 * finder, and remembers the rest as kept, so it is not suggested again.
 */

interface BadShotsModalProps {
    isOpen: boolean;
    roots: string[];
    onClose: () => void;
    onFilesDeleted: (paths: string[]) => void;
}

/** What an ordinary window shows without scrolling. */
export const PAGE_SIZE = 18;
const TILE_DIM = 512;
const PREVIEW_DIM = 2048;
const PROGRESS_EVERY_MS = 150;

const nameOf = (path: string) => path.split(/[/\\]/).pop() ?? path;
const photos = (n: number) => `${n.toLocaleString()} photo${n === 1 ? '' : 's'}`;
const firstKind = (found: Suggestions) => SHOT_KINDS.find(kind => found[kind].length > 0) ?? 'blurry';

export function BadShotsModal({ isOpen, roots, onClose, onFilesDeleted }: BadShotsModalProps) {
    const [step, setStep] = useState<'looking' | 'review' | 'failed'>('looking');
    const [progress, setProgress] = useState<{ share: number; label: string } | null>(null);
    const [found, setFound] = useState<Suggestions>(NO_SUGGESTIONS);
    const [kind, setKind] = useState<ShotKind>('blurry');
    const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
    const [sizes, setSizes] = useState<Record<string, number>>({});
    const [preview, setPreview] = useState<string | null>(null);
    const [hovered, setHovered] = useState<string | null>(null);
    const [pending, setPending] = useState<{ files: number; bytes: number; key: string } | null>(null);
    const [looked, setLooked] = useState(0);
    const [wasStopped, setWasStopped] = useState(false);
    const [kept, setKept] = useState<string[]>([]);
    const [freed, setFreed] = useState({ files: 0, bytes: 0 });
    const [busy, setBusy] = useState(false);
    const [notes, setNotes] = useState<string[]>([]);

    const stampsRef = useRef<Map<string, string>>(new Map());
    const runRef = useRef(0);
    const stopRef = useRef(false);
    const holdRef = useRef(createHold(UNDO_WINDOW_MS));

    const dropRun = () => { runRef.current++; };

    const look = useCallback(async () => {
        const run = ++runRef.current;
        const isStale = () => run !== runRef.current;
        stopRef.current = false;
        setStep('looking');
        setProgress(null);
        setFound(NO_SUGGESTIONS);
        setMarked(new Set());
        setPreview(null);
        const startedAt = performance.now();
        let shownAt = 0;
        try {
            const result = await findBadShots(roots, {
                isStopped: () => isStale() || stopRef.current,
                onProgress: (done, total, atOnce) => {
                    const now = performance.now();
                    if (isStale() || (now - shownAt < PROGRESS_EVERY_MS && done < total)) return;
                    shownAt = now;
                    setProgress({
                        share: total === 0 ? 1 : done / total,
                        label: scanEta(done - atOnce, total - atOnce, now - startedAt).label,
                    });
                },
            });
            if (isStale()) return;
            stampsRef.current = result.stamps;
            setFound(result.found);
            setKind(firstKind(result.found));
            setKept(result.kept);
            setLooked(result.looked);
            setWasStopped(stopRef.current);
            setStep('review');
        } catch (e) {
            if (isStale()) return;
            console.error('Looking for bad shots failed:', e);
            setStep('failed');
        }
    }, [roots]);

    useEffect(() => {
        if (!isOpen) return;
        setFreed({ files: 0, bytes: 0 });
        setNotes([]);
        setPending(null);
        const hold = holdRef.current;
        void hold.flush().then(() => look());
        // Closing is not an undo, and nothing goes on looking behind a closed window.
        return () => { dropRun(); void hold.flush(); };
    }, [isOpen, look]);

    const page = found[kind].slice(0, PAGE_SIZE);
    const pageKey = page.join('\n');
    useEffect(() => {
        if (!pageKey) return;
        let isGone = false;
        window.api.getFileInfo(pageKey.split('\n')).then(info => {
            if (!isGone) setSizes(prev => ({ ...prev, ...Object.fromEntries(Object.entries(info).map(([p, i]) => [p, i.size])) }));
        }, () => {});
        return () => { isGone = true; };
    }, [pageKey]);

    const toggle = (path: string) => setMarked(prev => {
        const next = new Set(prev);
        if (!next.delete(path)) next.add(path);
        return next;
    });
    const isAllMarked = page.length > 0 && page.every(path => marked.has(path));
    const toggleAll = () => setMarked(prev => {
        const next = new Set(prev);
        for (const path of page) { if (isAllMarked) next.delete(path); else next.add(path); }
        return next;
    });

    const going = page.filter(path => marked.has(path));
    const bytesOf = (paths: string[]) => paths.reduce((n, path) => n + (sizes[path] ?? 0), 0);

    // One at a time: a second while the first is still trashing the page before it would take its place in the hold.
    const apply = async () => {
        if (page.length === 0 || busy) return;
        setBusy(true);
        try {
            await applyPage();
        } finally {
            setBusy(false);
        }
    };

    const applyPage = async () => {
        const staying = page.filter(path => !marked.has(path));
        const before = { found, kind, marked };
        const next = without(found, new Set(page));
        setFound(next);
        setMarked(new Set([...marked].filter(path => !page.includes(path))));
        if (next[kind].length === 0) setKind(firstKind(next));
        setPreview(null);
        setHovered(null);

        const commit = async () => {
            setPending(null);
            const stamps = stampsRef.current;
            const now = await window.api.getPhotoNotes('kept', going).catch(() => ({ stamps: {} }));
            const same = stillTheSame(going, stamps, now.stamps);
            const gone: string[] = [];
            const refused: string[] = [];
            for (const path of same) {
                const outcome = await window.api.deleteFile(path).catch((): TrashOutcome => ({ ok: false }));
                if (outcome.ok) gone.push(path);
                else refused.push(`${nameOf(path)} could not be moved to the Trash${outcome.reason ? ` — ${cleanTrashReason(outcome.reason)}` : ''}.`);
            }
            if (gone.length > 0) onFilesDeleted(gone);
            await window.api.putPhotoNotes('kept', staying.flatMap(path => {
                const stamp = stamps.get(path);
                return stamp ? [{ path, stamp, value: true }] : [];
            }));
            setKept(prev => [...prev, ...staying]);
            setFreed(prev => ({ files: prev.files + gone.length, bytes: prev.bytes + bytesOf(gone) }));
            const changed = going.length - same.length;
            setNotes(prev => [...prev, ...refused, ...(changed > 0 ? [`${photos(changed)} left alone: changed or gone since they were looked at.`] : [])]);
        };
        if (going.length === 0) {
            await holdRef.current.flush();
            await commit();
            return;
        }
        await holdRef.current.hold({
            commit,
            undo: () => {
                setPending(null);
                setFound(before.found);
                setKind(before.kind);
                setMarked(before.marked);
            },
        });
        setPending({ files: going.length, bytes: bytesOf(going), key: going[0] });
    };

    const showKeptAgain = async () => {
        await holdRef.current.flush();
        const stamps = stampsRef.current;
        await window.api.putPhotoNotes('kept', kept.flatMap(path => {
            const stamp = stamps.get(path);
            return stamp ? [{ path, stamp, value: false }] : [];
        }));
        await look();
    };

    // The window owns the keyboard while it is open: App listens on the window
    // too, and Backspace there trashes the slide behind this one.
    const keys = { step, page, preview, hovered, apply, toggle, toggleAll, onClose };
    const keysRef = useRef(keys);
    useEffect(() => { keysRef.current = keys; });
    useEffect(() => {
        if (!isOpen) return;
        const onKey = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && holdRef.current.undo()) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            if (e.metaKey || e.ctrlKey) return;
            e.stopPropagation();
            const k = keysRef.current;
            const at = k.preview ?? k.hovered;
            const handle = (): (() => void) | null => {
                if (e.key === 'Escape') return () => (k.preview ? setPreview(null) : k.onClose());
                if (k.step !== 'review' || e.repeat) return null;
                if (e.key === 'Enter') return () => void k.apply();
                if (e.key === ' ') return () => setPreview(k.preview ? null : (k.hovered ?? k.page[0] ?? null));
                if (e.key === 'x' || e.key === 'X') return at ? () => k.toggle(at) : null;
                if (e.key === 'a' || e.key === 'A') return k.toggleAll;
                if (k.preview && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
                    const next = k.page[k.page.indexOf(k.preview) + (e.key === 'ArrowRight' ? 1 : -1)];
                    return next ? () => setPreview(next) : null;
                }
                return null;
            };
            // A focused button is pressed by Enter and Space, like anywhere.
            const isButton = (e.target as HTMLElement | null)?.tagName === 'BUTTON';
            const action = isButton && (e.key === 'Enter' || e.key === ' ') ? null : handle();
            if (!action) return;
            e.preventDefault();
            action();
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [isOpen]);

    if (!isOpen) return null;

    const left = countOf(found);
    return (
        <div className="dedupe-modal-overlay" role="dialog" aria-modal="true" aria-label="Bad shots">
            <div className="dedupe-modal">
                <div className="dedupe-header">
                    <span>BAD SHOTS</span>
                    <button className="close-btn" onClick={onClose}><FiX /></button>
                </div>

                <div className="dedupe-content">
                    {step === 'looking' && (
                        <div className="step-scanning">
                            <div className="spinner"></div>
                            <h3>Looking for blurry, dark and accidental photos…</h3>
                            {progress && (
                                <>
                                    <div className="progress-bar-container">
                                        <div className="progress-bar" style={{ width: `${progress.share * 100}%` }}></div>
                                    </div>
                                    <div className="scan-eta">{progress.label}</div>
                                </>
                            )}
                            <p className="dedupe-done-note">Each photo is looked at once and remembered, so this can be stopped and carried on another time.</p>
                            <button className="text-btn" onClick={() => { stopRef.current = true; }}>Stop and show what's been found</button>
                        </div>
                    )}

                    {step === 'failed' && (
                        <div className="step-done">
                            <h3>Couldn't look through these photos.</h3>
                            <button className="retro-button" onClick={() => void look()}>TRY AGAIN</button>
                        </div>
                    )}

                    {step === 'review' && left > 0 && (
                        <div className="step-review">
                            <div className="shot-kinds">
                                {SHOT_KINDS.map(k => (
                                    <button key={k} className={`text-btn ${k === kind ? 'strictness-active' : ''}`} disabled={found[k].length === 0} onClick={() => setKind(k)}>
                                        {KIND_TITLE[k]} ({found[k].length.toLocaleString()})
                                    </button>
                                ))}
                                {freed.files > 0 && <span className="dedupe-freed">{formatBytes(freed.bytes)} freed</span>}
                            </div>
                            <p className="shot-note">
                                {KIND_NOTE[kind]} Nothing is marked until you mark it.
                                {wasStopped && ` Stopped after ${photos(looked)}.`}
                            </p>

                            <div className="dedupe-grid shot-grid">
                                {page.map(path => {
                                    const isMarked = marked.has(path);
                                    return (
                                        <div
                                            key={path}
                                            className={`dedupe-tile shot-tile ${isMarked ? 'marked' : ''}`}
                                            onClick={() => toggle(path)}
                                            onMouseEnter={() => setHovered(path)}
                                            onMouseLeave={() => setHovered(h => (h === path ? null : h))}
                                            title={path}
                                        >
                                            <div className="dedupe-tile-media">
                                                <img src={getDisplayUrl(path, TILE_DIM)} alt="" loading="lazy" />
                                                {isMarked && <span className="dedupe-tile-verdict">TRASH</span>}
                                                <button className="dedupe-tile-zoom" title="Look closer (Space)" onClick={e => { e.stopPropagation(); setPreview(path); }}>
                                                    <FiMaximize2 />
                                                </button>
                                            </div>
                                            <div className="bulk-tile-meta">{nameOf(path)}{sizes[path] !== undefined && ` · ${formatBytes(sizes[path])}`}</div>
                                        </div>
                                    );
                                })}
                            </div>

                            <div className="group-actions">
                                <button className="retro-button primary shot-apply" disabled={busy} onClick={() => void apply()}>
                                    {going.length === 0
                                        ? `KEEP ${page.length === 1 ? 'IT' : `THESE ${page.length}`} (ENTER)`
                                        : `TRASH ${going.length} · ${formatBytes(bytesOf(going))}${going.length < page.length ? `, KEEP ${page.length - going.length}` : ''} (ENTER)`}
                                </button>
                                <button className="text-btn" onClick={toggleAll}>{isAllMarked ? 'Unmark all' : 'Mark all'} (A)</button>
                            </div>
                            <div className="dedupe-hint">Click a photo, or point at it and press X, to mark it for the Trash · Space look closer · kept photos aren't suggested again</div>
                        </div>
                    )}

                    {step === 'review' && left === 0 && (
                        <div className="step-done">
                            <FiCheck size={64} color="#00ff00" />
                            <h3>{freed.files > 0 || kept.length > 0 ? 'Nothing left to look at.' : 'Nothing looks like a bad shot.'}</h3>
                            <p className="dedupe-done-note">
                                {wasStopped ? `Stopped after ${photos(looked)}.` : `${photos(looked)} looked at.`}
                                {freed.files > 0 && ` ${photos(freed.files)} moved to the Trash, ${formatBytes(freed.bytes)}. Empty the Trash to get the space back.`}
                            </p>
                            {wasStopped && <button className="retro-button" onClick={() => void look()}>CARRY ON LOOKING</button>}
                            <button className="retro-button" onClick={onClose}>CLOSE</button>
                        </div>
                    )}

                    {step === 'review' && notes.map((note, i) => <p key={i} className="shot-warn">{note}</p>)}
                    {step === 'review' && kept.length > 0 && (
                        <div className="dedupe-history shot-kept">
                            <span>{photos(kept.length)} you've kept {kept.length === 1 ? "isn't" : "aren't"} suggested again.</span>
                            <button className="text-btn" onClick={() => void showKeptAgain()}>Show again</button>
                        </div>
                    )}

                    {pending && (
                        <div className="dedupe-undo-bar" key={pending.key}>
                            <span>Moving {photos(pending.files)} ({formatBytes(pending.bytes)}) to the Trash…</span>
                            <button className="text-btn dedupe-undo" onClick={() => holdRef.current.undo()}>Undo (⌘Z)</button>
                            <div className="dedupe-undo-timer" style={{ animationDuration: `${UNDO_WINDOW_MS}ms` }} />
                        </div>
                    )}

                    {preview && (
                        <div className="dedupe-preview" onClick={() => setPreview(null)}>
                            <img src={getDisplayUrl(preview, PREVIEW_DIM)} alt="" />
                            <div className="dedupe-preview-name">
                                {marked.has(preview) && <b>TRASH · </b>}{nameOf(preview)} — X to {marked.has(preview) ? 'unmark' : 'mark'} · ← → next · Esc to close
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
