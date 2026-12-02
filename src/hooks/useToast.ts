import { useCallback, useEffect, useRef, useState } from 'react';
import type { ToastAction } from '../components/Toast';

/** How long a toast stays up when the caller doesn't say otherwise. */
export const TOAST_DURATION_MS = 4000;

export interface ToastState {
    message: string | null;
    action: ToastAction | null;
}

/** A notice as it went past, for the recent list in Options. */
export interface Notice {
    message: string;
    at: number;
}

export const RECENT_NOTICES = 20;

/**
 * The transient notice at the bottom of the window, and the one rule that
 * makes it more than a string: **a toast carrying an action is not
 * replaceable**.
 *
 * The Undo affordance after a delete lives only in its own toast, so a
 * passing status message arriving inside that window — "Skipping X, it can't
 * be displayed", a folder that joined the show — would take Undo away
 * mid-window with nothing to replace it. Those messages are dropped instead.
 * A toast that carries its own action still wins, because it is something
 * the user is being offered rather than something passing by.
 */
export function useToast() {
    const [toast, setToast] = useState<ToastState>({ message: null, action: null });
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    /** When the actionable toast now showing stops protecting itself. */
    const protectedUntil = useRef(0);
    /**
     * The latest plain message that arrived while an actionable toast was
     * protecting itself. It used to be dropped for good — so a "Skipping
     * b.jpg" inside an undo window was never seen at all. It is shown once
     * the protected toast ends. Only the latest: a queue of stale notices
     * replaying one after another would be worse than the original problem.
     */
    const heldBack = useRef<string | null>(null);
    const [notices, setNotices] = useState<Notice[]>([]);

    /** The toast's time is up: show what was held back behind it, or nothing. */
    const end = useCallback(function end() {
        timer.current = null;
        protectedUntil.current = 0;
        const next = heldBack.current;
        heldBack.current = null;
        if (next) {
            setToast({ message: next, action: null });
            timer.current = setTimeout(end, TOAST_DURATION_MS);
        } else {
            setToast({ message: null, action: null });
        }
    }, []);

    const clearTimer = () => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
    };

    const show = useCallback((
        message: string,
        action: ToastAction | null = null,
        durationMs = TOAST_DURATION_MS,
    ) => {
        setNotices(prev => [{ message, at: Date.now() }, ...prev].slice(0, RECENT_NOTICES));
        if (!action && Date.now() < protectedUntil.current) {
            heldBack.current = message;
            return;
        }
        protectedUntil.current = action ? Date.now() + durationMs : 0;
        setToast({ message, action });
        clearTimer();
        timer.current = setTimeout(end, durationMs);
    }, [end]);

    const dismiss = useCallback(() => {
        clearTimer();
        end();
    }, [end]);

    useEffect(() => clearTimer, []);

    return { toast, showToast: show, dismissToast: dismiss, notices };
}
