import { AnimatePresence, motion } from 'framer-motion';

export interface ToastAction {
    label: string;
    onAction: () => void;
}

export function Toast({ message, action, positionLeft = false }: {
    message: string | null;
    action?: ToastAction | null;
    /** Controls are on the left, so the right edge carries the title bar. */
    positionLeft?: boolean;
}) {
    return (
        <AnimatePresence>
            {message && (
                <motion.div
                    className={`toast ${positionLeft ? 'position-left' : ''}`}
                    // Switches on like the CRT: a line that opens out. A
                    // quarter of a second, once, so it is not gated on the
                    // OS reduce-motion setting the way the looping effects
                    // in App.css are.
                    initial={{ scaleY: 0.06, scaleX: 1.08, opacity: 0.5 }}
                    animate={{ scaleY: 1, scaleX: 1, opacity: 1 }}
                    exit={{ x: 40, opacity: 0 }}
                    transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                >
                    <span>{message}</span>
                    {action && (
                        <button className="toast-action" onClick={action.onAction}>
                            {action.label}
                        </button>
                    )}
                </motion.div>
            )}
        </AnimatePresence>
    );
}
