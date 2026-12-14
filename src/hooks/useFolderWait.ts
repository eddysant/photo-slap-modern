import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

type FolderState = 'present' | 'missing' | 'unavailable';

/**
 * What to do with folders about to be opened, given where each one stands.
 *
 * - Any of them on a drive that is not connected: wait for those. Opening
 *   the rest now would start a show the missing drive then cannot join,
 *   and a library is the folders together (the Resume key, the shuffle
 *   history) rather than whichever of them happened to be mounted.
 * - Otherwise open whatever is there; a folder deleted from a drive that is
 *   there is dropped.
 * - Nothing there at all: the folders are gone, and waiting would be forever.
 */
export type OpenPlan =
    | { kind: 'open'; dirs: string[] }
    | { kind: 'wait'; waitingFor: string[] }
    | { kind: 'gone' };

export function planOpen(dirs: string[], states: Record<string, FolderState>): OpenPlan {
    const waitingFor = dirs.filter(d => states[d] === 'unavailable');
    if (waitingFor.length > 0) return { kind: 'wait', waitingFor };
    const present = dirs.filter(d => states[d] === 'present');
    return present.length > 0 ? { kind: 'open', dirs: present } : { kind: 'gone' };
}

/**
 * Opens folders once they are there — at launch, from Resume, from a second
 * launch with a folder argument.
 *
 * A photo frame starts at login and its library is often on an external
 * drive, which mounts a few seconds after login items have started. The
 * folder was absent at that moment and the launch gave up on it, leaving the
 * app on its start screen for good. Now a folder whose drive is not
 * connected is waited for, asked about every couple of seconds, and opened
 * the moment it appears; `waitingFor` says what for, and `cancel` stops it.
 * Starting another open (Open Folder, a drop) replaces the wait.
 */
export function useFolderWait(pollMs = 2000) {
    const [waitingFor, setWaitingFor] = useState<string[] | null>(null);
    const generationRef = useRef(0);
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const stop = useCallback(() => {
        generationRef.current++;
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = null;
    }, []);

    const cancel = useCallback(() => {
        stop();
        setWaitingFor(null);
    }, [stop]);

    const openWhenReady = useCallback((
        dirs: string[],
        onOpen: (present: string[]) => void | Promise<void>,
        onGone: () => void,
    ) => {
        stop();
        const generation = generationRef.current;
        const attempt = async () => {
            timerRef.current = null;
            let states: Record<string, FolderState>;
            try {
                states = await window.api.folderStates(dirs);
            } catch {
                states = {};
            }
            if (generation !== generationRef.current) return; // cancelled or replaced
            const plan = planOpen(dirs, states);
            if (plan.kind === 'wait') {
                setWaitingFor(prev => (prev && prev.join('\u0000') === plan.waitingFor.join('\u0000') ? prev : plan.waitingFor));
                timerRef.current = setTimeout(attempt, pollMs);
                return;
            }
            setWaitingFor(null);
            if (plan.kind === 'open') await onOpen(plan.dirs);
            else onGone();
        };
        void attempt();
    }, [pollMs, stop]);

    useEffect(() => stop, [stop]);

    return useMemo(() => ({ waitingFor, openWhenReady, cancel }), [waitingFor, openWhenReady, cancel]);
}

/** What the start screen says while folders' drives are not connected. */
export function folderWaitMessage(dirs: string[]): string {
    if (dirs.length > 1) {
        return `${dirs.length} of the folders to open are on drives that aren't connected. They will open by themselves as soon as the drives are back.`;
    }
    const name = dirs[0].split(/[/\\]/).filter(Boolean).pop() ?? dirs[0];
    const drive = dirs[0].match(/^\/Volumes\/([^/]+)/)?.[1];
    const lead = drive === name ? `The drive “${drive}” isn't connected.`
        : drive ? `“${name}” is on the drive “${drive}”, which isn't connected.`
            : `“${name}” is on a drive that isn't connected.`;
    return `${lead} It will open by itself as soon as the drive is back.`;
}
