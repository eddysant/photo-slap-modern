import { useEffect, useRef, useState } from 'react';
import { FiTerminal, FiX } from 'react-icons/fi';

/**
 * Hand the library to mediate (electron/mediateCleanup.ts): what to do to it,
 * and a button that opens Terminal and quits. Terminal shows what would change
 * and asks before anything does, so this says only what each choice means.
 */

interface CleanUpModalProps {
    isOpen: boolean;
    roots: string[];
    /** How many files are marked Reject, or null for a folder that is not open here. */
    rejectedCount: number | null;
    /** Tags and favorites are kept in memory only, so mediate cannot see them. */
    sessionOnly: boolean;
    onClose: () => void;
}

const INSTALL = 'brew install eddysant/tap/mediate';
const UPGRADE = 'brew update && brew upgrade mediate';

export function CleanUpModal({ isOpen, roots, rejectedCount, sessionOnly, onClose }: CleanUpModalProps) {
    const [status, setStatus] = useState<MediateStatus | null>(null);
    const [options, setOptions] = useState<CleanupOptions>({ convert: true, rename: true, skipRejected: true });
    const [leaving, setLeaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!isOpen) return;
        let cancelled = false;
        setStatus(null);
        setError(null);
        setLeaving(false);
        window.api.mediateStatus().then(
            found => { if (!cancelled) setStatus(found); },
            e => { if (!cancelled) setError(String(e?.message ?? e)); },
        );
        return () => { cancelled = true; };
    }, [isOpen]);

    // The window owns the keyboard while it is open, like the space report:
    // Backspace would otherwise trash the slide behind it.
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

    const start = async () => {
        setLeaving(true);
        setError(null);
        // On success the app is on its way out, so the button stays pressed.
        const failure = await window.api.cleanUpWithMediate(roots, options)
            .catch(e => String(e?.message ?? e));
        if (failure) {
            setError(failure);
            setLeaving(false);
        }
    };

    const choice = (key: keyof CleanupOptions, title: string, detail: string, disabled = false) => (
        <label className="health-deep-toggle">
            <input
                type="checkbox" checked={options[key] && !disabled} disabled={disabled || leaving}
                onChange={() => setOptions({ ...options, [key]: !options[key] })}
            />
            <span><strong>{title}</strong><small>{detail}</small></span>
        </label>
    );

    return (
        <div className="dedupe-modal-overlay" role="dialog" aria-modal="true" aria-label="Clean up with mediate">
            <div className="dedupe-modal cleanup-modal">
                <div className="dedupe-header">
                    <span>CLEAN UP WITH MEDIATE</span>
                    <button className="close-btn" onClick={onClose} aria-label="Close"><FiX /></button>
                </div>
                <div className="cleanup-content">
                    <p className="cleanup-folders" title={roots.join('\n')}>
                        {roots.map(root => root.split(/[/\\]/).pop() || root).join(', ')}
                    </p>

                    {!status && !error && <p>Looking for mediate…</p>}

                    {status?.state === 'missing' && (
                        <p>mediate isn&apos;t installed. Run this in Terminal, then open this window again: <code>{INSTALL}</code></p>
                    )}
                    {status?.state === 'old' && (
                        <p>This needs a newer mediate than yours ({status.version}). Run this in Terminal, then open this window again: <code>{UPGRADE}</code></p>
                    )}

                    {status?.state === 'ready' && (
                        <>
                            {choice('convert', 'Convert photos and videos',
                                'Photos to lossless WebP, videos to MP4, keeping a file as it is if that would make it bigger. Originals go to the Trash unless your mediate settings say otherwise.')}
                            {choice('rename', 'Tidy file names',
                                'Removes download clutter and numbers each series. mediate can undo this.')}
                            {choice('skipRejected', `Don't convert rejects${rejectedCount === null ? '' : ` (${rejectedCount.toLocaleString()})`}`,
                                'Leaves out files you marked Reject.', !options.convert)}
                            {status.unplayable && (
                                <p className="space-warn">Your mediate settings save photos as {status.unplayable}, which photo-slap can&apos;t show. Converted photos would disappear from the slideshow.</p>
                            )}
                            {sessionOnly && (
                                <p className="space-warn">Tags, favorites and rejects are set to this session only. mediate won&apos;t see the ones you added, and they go when photo-slap closes.</p>
                            )}
                            <p>photo-slap will close and Terminal will open. It shows what would change and asks before doing anything. Your tags, favorites and ratings stay with their files.</p>
                            <button className="retro-button compact" disabled={leaving || (!options.convert && !options.rename)} onClick={start}>
                                <FiTerminal /> Close and Open Terminal
                            </button>
                        </>
                    )}
                    {error && <p className="space-warn" role="alert">{error}</p>}
                </div>
            </div>
        </div>
    );
}
