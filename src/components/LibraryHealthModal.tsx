import { useEffect, useMemo, useState } from 'react';
import { FiActivity, FiArchive, FiDownload, FiFolder, FiTool, FiX } from 'react-icons/fi';
import { notMovedClause } from '../quickMove';
import { QuarantineManager } from './QuarantineManager';

interface LibraryHealthModalProps {
    isOpen: boolean;
    roots: string[];
    onClose: () => void;
    onReport: (report: LibraryHealthReport) => void;
    onFilesMoved: (paths: string[]) => void;
    onMetadataRemoved: (paths: string[]) => void;
    onFilesRestored: (paths: string[]) => void;
}

const CATEGORY_LABELS: Record<LibraryHealthCategory, string> = {
    corrupt: 'Corrupt / unreadable',
    tiny: 'Suspiciously tiny',
    unsupported: 'Unsupported media',
    'missing-date': 'Missing capture date',
    'orphan-sidecar': 'Orphaned sidecar entry',
};

export function LibraryHealthModal({ isOpen, roots, onClose, onReport, onFilesMoved, onMetadataRemoved, onFilesRestored }: LibraryHealthModalProps) {
    const [report, setReport] = useState<LibraryHealthReport | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [activeCategory, setActiveCategory] = useState<LibraryHealthCategory | 'all'>('all');
    const [scanRevision, setScanRevision] = useState(0);
    const [isRepairing, setIsRepairing] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const [showQuarantine, setShowQuarantine] = useState(false);
    // Session-only on purpose: a deep scan is a decision about this scan, and
    // reopening the panel should not silently commit the user to minutes of
    // decoding they asked for once.
    const [deep, setDeep] = useState(false);
    const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

    useEffect(() => { if (!isOpen) setShowQuarantine(false); }, [isOpen]);
    // A notice belongs to the panel being open, not to a scan. The scan that
    // follows a repair used to clear it the moment it appeared, so what a
    // quarantine had done was never on screen.
    useEffect(() => { if (isOpen) setNotice(null); }, [isOpen]);

    useEffect(() => {
        if (!isOpen || roots.length === 0) return;
        let dropped = false;
        let running = true;
        setReport(null);
        setError(null);
        setProgress(null);
        setActiveCategory('all');
        const stopListening = window.api.onHealthProgress(p => { if (!dropped) setProgress(p); });
        window.api.scanLibraryHealth(roots, { deep })
            .then(result => {
                if (dropped) return;
                setReport(result);
                // A cancelled scan is partial by definition, and so is one
                // whose library went away under it. Either is shown here,
                // clearly labelled, but not handed to App: the grid's health
                // filters would present "no issues" for files nothing ever
                // looked at.
                if (!result.cancelled && !result.incomplete) onReport(result);
            })
            .catch(() => { if (!dropped) setError('The library health scan could not be completed.'); })
            .finally(() => { running = false; if (!dropped) setProgress(null); });
        return () => {
            dropped = true;
            stopListening();
            // Nobody is waiting for this one any more. Left running, a deep
            // scan went on decoding for minutes behind a closed panel, and
            // reopening it started a second alongside. What it had decoded is
            // kept for the next (deepVerifyCache.ts).
            if (running) void window.api.cancelLibraryHealth();
        };
    }, [isOpen, roots, scanRevision, deep, onReport]);

    const repair = async (action: LibraryHealthRepairAction) => {
        if (!report) return;
        const isQuarantine = action === 'quarantine-corrupt';
        const count = isQuarantine ? report.summary.corrupt : report.summary['orphan-sidecar'];
        if (count === 0) return;
        const prompt = isQuarantine
            ? `Move ${count} corrupt file${count === 1 ? '' : 's'} into a hidden .photo-slap-quarantine folder?`
            : `Remove ${count} missing file entr${count === 1 ? 'y' : 'ies'} from the library sidecars?`;
        if (!window.confirm(prompt)) return;
        setIsRepairing(true);
        setNotice(null);
        try {
            const paths = isQuarantine
                ? report.issues.filter(issue => issue.category === 'corrupt').map(issue => issue.path)
                : undefined;
            const result = await window.api.repairLibraryHealth(roots, action, paths);
            if (result.quarantined.length > 0) onFilesMoved(result.quarantined.map(file => file.source));
            if (result.removed.length > 0) onMetadataRemoved(result.removed);
            const changes = [
                result.quarantined.length > 0 ? `${result.quarantined.length} file${result.quarantined.length === 1 ? '' : 's'} quarantined` : '',
                result.removed.length > 0 ? `${result.removed.length} sidecar entr${result.removed.length === 1 ? 'y' : 'ies'} cleaned` : '',
                notMovedClause(result.failed ?? []),
            ].filter(Boolean).join('; ');
            setNotice(`${changes || 'No items changed'}.`);
            setScanRevision(value => value + 1);
        } catch {
            setNotice('The repair could not be completed. Running a fresh scan shows what is left.');
        } finally {
            setIsRepairing(false);
        }
    };

    const exportCsv = async () => {
        if (!report) return;
        const saved = await window.api.exportLibraryHealth(report);
        setNotice(saved ? 'CSV report saved.' : 'CSV export cancelled.');
    };

    const shown = useMemo(() => report?.issues.filter(issue => activeCategory === 'all' || issue.category === activeCategory) ?? [], [report, activeCategory]);
    if (!isOpen) return null;

    return (
        <div className="health-overlay" role="dialog" aria-modal="true" aria-label="Library health">
            <div className="health-modal">
                <header className="health-header">
                    <div>{showQuarantine ? <FiArchive /> : <FiActivity />}<span>{showQuarantine ? 'Quarantine Manager' : 'Library Health'}</span></div>
                    <button className="control-btn" onClick={onClose} aria-label="Close library health"><FiX size={22} /></button>
                </header>
                {showQuarantine ? (
                    <QuarantineManager
                        roots={roots}
                        onBack={() => setShowQuarantine(false)}
                        onRestored={paths => {
                            onFilesRestored(paths);
                            setScanRevision(value => value + 1);
                        }}
                    />
                ) : (
                    <>
                {!report && !error && (
                    <div className="health-loading">
                        <div className="loading-spinner" />
                        <p>{deep ? 'Decoding every photo — this takes a while…' : 'Inspecting media and sidecars…'}</p>
                        {progress && progress.total > 0 && (
                            <>
                                <div className="health-progress" role="progressbar"
                                    aria-valuenow={progress.done} aria-valuemin={0} aria-valuemax={progress.total}>
                                    <span style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} />
                                </div>
                                <small>{progress.done} of {progress.total} files</small>
                            </>
                        )}
                        <button className="retro-button compact" onClick={() => void window.api.cancelLibraryHealth()}>
                            Stop scanning
                        </button>
                    </div>
                )}
                {error && <div className="health-loading"><p>{error}</p></div>}
                {report && (
                    <>
                        <div className="health-summary">
                            <button className={activeCategory === 'all' ? 'active' : ''} onClick={() => setActiveCategory('all')}><strong>{report.issues.length}</strong><span>All issues</span></button>
                            {(Object.keys(CATEGORY_LABELS) as LibraryHealthCategory[]).map(category => (
                                <button key={category} className={activeCategory === category ? 'active' : ''} onClick={() => setActiveCategory(category)}>
                                    <strong>{report.summary[category]}</strong><span>{CATEGORY_LABELS[category]}</span>
                                </button>
                            ))}
                        </div>
                        {report.incomplete && (
                            <div className="health-scan-note unreachable" role="status">
                                <strong>Part of the library could not be reached.</strong>
                                {' '}
                                {report.unreachable > 0
                                    ? `${report.unreachable} file${report.unreachable === 1 ? ' was' : 's were'} not checked because the drive or folder went away during the scan.`
                                    : 'A folder in it could not be read and is not there now — is its drive unplugged?'}
                                {' '}Nothing was marked as damaged for that, and favourites and tags were not examined. Reconnect it and scan again.
                            </div>
                        )}
                        <div className={`health-scan-note${report.cancelled ? ' cancelled' : ''}`}>
                            {report.cancelled ? 'Stopped early. ' : ''}
                            Scanned {report.scannedFiles} supported media file{report.scannedFiles === 1 ? '' : 's'} in {report.roots.length} root{report.roots.length === 1 ? '' : 's'}.
                            {' '}
                            {report.deep
                                ? report.skippedVerified > 0
                                    // Not "every photo was decoded", which was
                                    // the old wording and is now untrue: a
                                    // resumed scan finishing in seconds has to
                                    // say why rather than look like it skipped
                                    // the work it was asked to do. The count of
                                    // photos decoded *this* pass is deliberately
                                    // not given — scannedFiles includes videos,
                                    // which are never decoded, so subtracting
                                    // would be a plausible-looking wrong number.
                                    ? (report.skippedVerified === 1
                                        ? 'Deep scan: 1 photo had already been decoded by an earlier scan, so it was not decoded again.'
                                        : `Deep scan: ${report.skippedVerified} photos had already been decoded by an earlier scan, so they were not decoded again.`)
                                    // Not "every photo" when the drive went away
                                    // under the scan: the note above says what
                                    // was left out, and this must not contradict it.
                                    : (report.incomplete ? 'Deep scan: every photo it could reach was decoded.' : 'Deep scan: every photo was decoded.')
                                : 'Headers and structure only — a deep scan also decodes every photo.'}
                            {report.cancelled && ' Anything not reached was not checked, and sidecar entries were not examined at all.'}
                            {report.cancelled && report.deep && ' Everything it did decode is remembered, so scanning again picks up from there.'}
                        </div>
                        <label className="health-deep-toggle">
                            <input
                                type="checkbox"
                                checked={deep}
                                disabled={isRepairing}
                                onChange={event => { setNotice(null); setDeep(event.target.checked); }}
                            />
                            <span>
                                <strong>Deep scan</strong>
                                <small>
                                    Decodes every photo instead of reading its header. Finds damage a
                                    valid header hides, and takes minutes rather than seconds on a
                                    large library.
                                </small>
                            </span>
                        </label>
                        <div className="health-actions">
                            <button className="retro-button compact" disabled={isRepairing || report.summary.corrupt === 0} onClick={() => repair('quarantine-corrupt')}>
                                <FiArchive /> Move corrupt aside
                            </button>
                            <button className="retro-button compact" disabled={isRepairing || report.summary['orphan-sidecar'] === 0} onClick={() => repair('remove-orphans')}>
                                <FiTool /> Remove orphan entries
                            </button>
                            <button className="retro-button compact" disabled={isRepairing} onClick={exportCsv}><FiDownload /> Export CSV</button>
                            <button className="retro-button compact" disabled={isRepairing} onClick={() => setShowQuarantine(true)}><FiArchive /> Manage quarantine</button>
                            {notice && <span className="health-notice">{notice}</span>}
                        </div>
                        <div className="health-issues">
                            {shown.length === 0 ? <div className="health-clear">No issues in this category.</div> : shown.map((issue, i) => (
                                <div className="health-issue" key={`${issue.category}-${issue.path}-${i}`}>
                                    <div className="health-issue-copy">
                                        <span className={`health-badge ${issue.category}`}>{CATEGORY_LABELS[issue.category]}</span>
                                        <strong title={issue.path}>{issue.path.split(/[/\\]/).pop()}</strong>
                                        <small title={issue.path}>{issue.path}</small>
                                        <p>{issue.detail}</p>
                                    </div>
                                    <button className="control-btn" onClick={() => window.api.showInFolder(issue.path)} title="Show in folder"><FiFolder /></button>
                                </div>
                            ))}
                        </div>
                    </>
                )}
                    </>
                )}
            </div>
        </div>
    );
}
