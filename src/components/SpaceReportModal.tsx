import { useEffect, useRef, useState } from 'react';
import { FiX, FiFolder, FiPlay, FiRefreshCw } from 'react-icons/fi';
import { formatBytes } from '../utils';

/**
 * Where the library's space goes: by kind, by top-level folder, by file
 * type, and the largest files with a way to look at each. Everything is
 * computed in main from one stat per file (electron/spaceReport.ts); this only
 * draws it.
 *
 * The point is to show what to do next, so each section answers a question:
 * is it photos or videos, which folder, which format, which files.
 */

interface SpaceReportModalProps {
    isOpen: boolean;
    roots: string[];
    onClose: () => void;
    /** Jump the slideshow to a file. False when it is not in the playable list. */
    onPlay: (path: string) => boolean;
}

type LargestFilter = 'all' | 'video' | 'photo';

const KIND_LABEL: Record<SpaceKind | 'hidden', string> = {
    video: 'Videos',
    photo: 'Photos',
    other: 'Other files',
    hidden: 'Hidden',
};
const KIND_ORDER: (SpaceKind | 'hidden')[] = ['video', 'photo', 'other', 'hidden'];

// Clamped: the library can span two drives, and then "the rest of this
// drive" computed against one of them goes negative.
const pct = (part: number, whole: number) => (whole > 0 ? Math.min(100, Math.max(0, (part / whole) * 100)) : 0);
const files = (n: number) => `${n.toLocaleString()} file${n === 1 ? '' : 's'}`;
const pctLabel = (part: number, whole: number) => {
    const p = pct(part, whole);
    return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`;
};

function relativeTo(p: string, roots: string[]): string {
    const root = roots.filter(r => p === r || p.startsWith(r + '/') || p.startsWith(r + '\\'))
        .sort((a, b) => b.length - a.length)[0];
    if (!root) return p;
    const rel = p.slice(root.length).replace(/^[/\\]/, '');
    const rootName = root.split(/[/\\]/).pop() ?? root;
    if (roots.length > 1) return rel ? `${rootName}/${rel}` : rootName;
    return rel || '(top level)';
}

export function SpaceReportModal({ isOpen, roots, onClose, onPlay }: SpaceReportModalProps) {
    const [report, setReport] = useState<SpaceReport | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [filter, setFilter] = useState<LargestFilter>('all');
    const [notice, setNotice] = useState<string | null>(null);
    const runRef = useRef(0);

    const invalidate = () => { runRef.current++; };
    const run = (forRoots: string[]) => {
        const id = ++runRef.current;
        setReport(null);
        setError(null);
        setNotice(null);
        window.api.spaceReport(forRoots).then(
            r => { if (runRef.current === id) setReport(r); },
            e => { if (runRef.current === id) setError(String(e?.message ?? e)); },
        );
    };

    useEffect(() => {
        if (isOpen && roots.length > 0) {
            setFilter('all');
            run(roots);
        }
        // A late answer for a closed window is dropped by the run id.
        return invalidate;
    }, [isOpen, roots]);

    /**
     * The window owns the keyboard while it is open, like the duplicate
     * review: App's handler is on the window too, and Backspace there trashes
     * the slide behind this one.
     */
    const closeRef = useRef(onClose);
    useEffect(() => { closeRef.current = onClose; });
    useEffect(() => {
        if (!isOpen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey) return;
            e.stopPropagation();
            if (e.key === 'Escape') {
                e.preventDefault();
                closeRef.current();
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [isOpen]);

    if (!isOpen) return null;

    const play = (path: string) => {
        if (!onPlay(path)) {
            setNotice(`${path.split(/[/\\]/).pop()} isn't in the slideshow — it may be filtered out, or a format it doesn't play. Use Reveal to find it.`);
        }
    };

    return (
        <div className="dedupe-modal-overlay" role="dialog" aria-modal="true" aria-label="Space report">
            <div className="dedupe-modal space-modal">
                <div className="dedupe-header">
                    <span>SPACE REPORT</span>
                    <span className="space-header-actions">
                        {report && (
                            <button className="close-btn" title="Count again" onClick={() => run(roots)}><FiRefreshCw /></button>
                        )}
                        <button className="close-btn" onClick={onClose}><FiX /></button>
                    </span>
                </div>

                <div className="dedupe-content space-content">
                    {!report && !error && (
                        <div className="step-scanning">
                            <div className="spinner"></div>
                            <h3>Adding up every file…</h3>
                            <p className="dedupe-done-note">One look at each file's size — nothing is opened.</p>
                        </div>
                    )}

                    {error && (
                        <div className="step-done">
                            <h3>Couldn't add up this library.</h3>
                            <p className="dedupe-done-note">{error}</p>
                        </div>
                    )}

                    {report && (() => {
                        const total = report.total.bytes;
                        const kindBytes = (k: SpaceKind | 'hidden') => (k === 'hidden' ? report.hidden : report.kinds[k]);
                        const maxFolder = report.folders[0]?.bytes ?? 0;
                        const largest = report.largest.filter(l => filter === 'all' || l.kind === filter);
                        const top20 = report.largest.slice(0, 20).reduce((n, l) => n + l.size, 0);
                        const biggestKind = (['video', 'photo', 'other'] as SpaceKind[])
                            .sort((a, b) => report.kinds[b].bytes - report.kinds[a].bytes)[0];
                        return (
                            <div className="space-report">
                                {report.volumes.map(v => (
                                    <div key={v.root} className="space-volume">
                                        <div className="space-volume-text">
                                            <strong>{formatBytes(v.free)} free</strong> of {formatBytes(v.total)} on this drive
                                            {' · '}this library is {formatBytes(total)}
                                            {' '}({pctLabel(total, v.total)} of the drive)
                                        </div>
                                        <div className="space-bar">
                                            <div className="space-bar-seg seg-library" style={{ width: `${pct(total, v.total)}%` }} title="This library" />
                                            <div className="space-bar-seg seg-elsewhere" style={{ width: `${pct(v.total - v.free - total, v.total)}%` }} title="Everything else on the drive" />
                                        </div>
                                        {/* Deleting frees nothing until the Trash is emptied, and on an
                                            external drive the Trash is on that drive. Unknown (null) says
                                            nothing rather than guess. */}
                                        {v.trash && v.trash.files > 0 && (
                                            <div className="space-trash">
                                                <strong>{formatBytes(v.trash.bytes)}</strong> in this drive's Trash ({files(v.trash.files)})
                                                {' — '}empty the Trash in Finder to get it back
                                            </div>
                                        )}
                                    </div>
                                ))}

                                <section className="space-section">
                                    <h4>
                                        {files(report.total.files)}, {formatBytes(total)}
                                        {total > 0 && <span className="space-lede"> — mostly {KIND_LABEL[biggestKind].toLowerCase()}</span>}
                                    </h4>
                                    <div className="space-bar">
                                        {KIND_ORDER.map(k => (
                                            <div key={k} className={`space-bar-seg seg-${k}`} style={{ width: `${pct(kindBytes(k).bytes, total)}%` }} title={KIND_LABEL[k]} />
                                        ))}
                                    </div>
                                    <div className="space-legend">
                                        {KIND_ORDER.filter(k => kindBytes(k).files > 0).map(k => (
                                            <span key={k} className="space-legend-item">
                                                <i className={`space-swatch seg-${k}`} />
                                                {KIND_LABEL[k]} <b>{formatBytes(kindBytes(k).bytes)}</b>
                                                <span className="space-muted"> {pctLabel(kindBytes(k).bytes, total)} · {files(kindBytes(k).files)}</span>
                                            </span>
                                        ))}
                                    </div>
                                    {report.hidden.files > 0 && (
                                        <p className="space-muted space-note">
                                            Hidden files are in folders starting with a dot, which the slideshow never shows — including
                                            .photo-slap-quarantine, where Library Health keeps the files it set aside.
                                        </p>
                                    )}
                                    {report.unreadable > 0 && (
                                        <p className="space-warn space-note">
                                            {report.unreadable} folder{report.unreadable > 1 ? 's' : ''} couldn't be read, so the totals are short by whatever {report.unreadable > 1 ? 'they hold' : 'it holds'}.
                                        </p>
                                    )}
                                </section>

                                <div className="space-columns">
                                    <section className="space-section">
                                        <h4>By folder</h4>
                                        <ul className="space-rows">
                                            {report.folders.slice(0, 15).map(f => (
                                                <li key={f.folder} title={f.folder}>
                                                    <div className="space-row-head">
                                                        <span className="space-row-name">{relativeTo(f.folder, report.roots)}</span>
                                                        <span className="space-row-size">{formatBytes(f.bytes)}</span>
                                                    </div>
                                                    <div className="space-bar space-bar-thin" style={{ width: `${Math.max(pct(f.bytes, maxFolder), 0.5)}%` }}>
                                                        <div className="space-bar-seg seg-video" style={{ width: `${pct(f.videoBytes, f.bytes)}%` }} />
                                                        <div className="space-bar-seg seg-photo" style={{ width: `${pct(f.photoBytes, f.bytes)}%` }} />
                                                        <div className="space-bar-seg seg-other" style={{ width: `${pct(f.bytes - f.videoBytes - f.photoBytes, f.bytes)}%` }} />
                                                    </div>
                                                </li>
                                            ))}
                                            {report.folders.length > 15 && (
                                                <li className="space-muted">…and {report.folders.length - 15} more folders</li>
                                            )}
                                        </ul>
                                    </section>

                                    <section className="space-section">
                                        <h4>By file type</h4>
                                        <ul className="space-rows">
                                            {report.extensions.map(e => (
                                                <li key={e.ext} className="space-ext-row">
                                                    <i className={`space-swatch seg-${e.kind}`} />
                                                    <span className="space-row-name">{e.ext.replace(/^\./, '').toUpperCase()}</span>
                                                    <span className="space-muted">{files(e.files)}</span>
                                                    <span className="space-row-size">{formatBytes(e.bytes)}</span>
                                                </li>
                                            ))}
                                        </ul>
                                    </section>
                                </div>

                                <section className="space-section">
                                    <div className="space-largest-head">
                                        <h4>Largest files</h4>
                                        <div className="space-filters">
                                            {(['all', 'video', 'photo'] as LargestFilter[]).map(f => (
                                                <button key={f} className={`text-btn ${filter === f ? 'strictness-active' : ''}`} onClick={() => setFilter(f)}>
                                                    {f === 'all' ? 'All' : KIND_LABEL[f]}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                    {report.largest.length >= 20 && total > 0 && (
                                        <p className="space-muted space-note">
                                            The 20 largest files are {formatBytes(top20)} — {pctLabel(top20, total)} of the library.
                                        </p>
                                    )}
                                    {notice && <p className="space-warn space-note">{notice}</p>}
                                    <ul className="space-rows space-largest">
                                        {largest.map(l => {
                                            const name = l.path.split(/[/\\]/).pop();
                                            const folder = relativeTo(l.path, report.roots).split('/').slice(0, -1).join('/');
                                            return (
                                                <li key={l.path} className="space-file-row" title={l.path}>
                                                    <i className={`space-swatch seg-${l.kind}`} />
                                                    <span className="space-file-name">
                                                        {name}
                                                        <span className="space-muted"> {folder}</span>
                                                    </span>
                                                    <span className="space-row-size">{formatBytes(l.size)}</span>
                                                    {l.kind !== 'other' ? (
                                                        <button className="text-btn space-play" title="Show it in the slideshow" onClick={() => play(l.path)}>
                                                            <FiPlay /> Play
                                                        </button>
                                                    ) : <span />}
                                                    <button className="text-btn" title="Show in Finder" onClick={() => void window.api.showInFolder(l.path)}>
                                                        <FiFolder /> Reveal
                                                    </button>
                                                </li>
                                            );
                                        })}
                                        {largest.length === 0 && <li className="space-muted">None in this library.</li>}
                                    </ul>
                                </section>
                            </div>
                        );
                    })()}
                </div>
            </div>
        </div>
    );
}
