import { FiActivity, FiSettings, FiLayers, FiPieChart } from 'react-icons/fi';

interface IntroScreenProps {
    isLoading: boolean;
    onOpenDirectory: () => void;
    /** Name of the most recently opened folder, if any. */
    lastDirName?: string | null;
    onResume?: () => void;
    onOpenSettings: () => void;
    onFindDuplicates: () => void;
    onScanHealth: () => void;
    onSpaceReport: () => void;
    /** Set while a folder to open is waited for: its drive is not connected. */
    waitMessage?: string | null;
    onCancelWait?: () => void;
}

export function IntroScreen({ isLoading, onOpenDirectory, lastDirName, onResume, onOpenSettings, onFindDuplicates, onScanHealth, onSpaceReport, waitMessage, onCancelWait }: IntroScreenProps) {
    return (
        <div className="intro-container">
            <div className="crt-overlay" />

            <button className="control-btn intro-settings-btn" onClick={onOpenSettings} title="Settings">
                <FiSettings size={22} />
            </button>

            <div className="intro-title">
                PHOTO<br />SLAP
            </div>

            {waitMessage ? (
                // In place of the buttons rather than over them: Cancel brings
                // them back, and nothing on the screen is hidden behind it.
                <div className="intro-actions">
                    <div className="folder-wait" role="status">
                        <div className="library-outage-title">Waiting for the drive</div>
                        <div className="library-outage-body">{waitMessage}</div>
                    </div>
                    <button className="retro-button intro-action-button folder-wait-cancel" onClick={onCancelWait}>
                        CANCEL
                    </button>
                </div>
            ) : (<>
            <div className="intro-actions">
                <button className="retro-button intro-action-button" onClick={onOpenDirectory} disabled={isLoading}>
                    {isLoading ? 'SCANNING...' : 'OPEN FOLDER'}
                </button>

                {lastDirName && (
                    <button className="retro-button intro-action-button" onClick={onResume} disabled={isLoading} title={`Resume ${lastDirName}`}>
                        RESUME LIBRARY
                    </button>
                )}

                <button className="retro-button intro-action-button" onClick={onFindDuplicates} disabled={isLoading}>
                    <FiLayers /> FIND DUPLICATES
                </button>

                <button className="retro-button intro-action-button" onClick={onScanHealth} disabled={isLoading}>
                    <FiActivity /> LIBRARY HEALTH
                </button>

                <button className="retro-button intro-action-button" onClick={onSpaceReport} disabled={isLoading}>
                    <FiPieChart /> SPACE REPORT
                </button>
            </div>

            <div className="intro-hint">or drop a folder anywhere</div>
            </>)}
        </div>
    );
}
