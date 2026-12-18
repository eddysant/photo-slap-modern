import { useRef, useEffect, useCallback } from 'react';

interface ZoomPanProps {
    /** Zoom/pan reset whenever this changes (use the file path). */
    resetKey: string;
    /** Told when the content zooms in or back out, and which key it was. */
    onZoomChange?: (zoomed: boolean, key: string) => void;
    children: React.ReactNode;
}

const MIN_SCALE = 1;
const MAX_SCALE = 8;

/**
 * Wheel-zoom toward the cursor, drag-pan while zoomed, double-click to
 * toggle. Transform state lives in refs and is applied straight to the DOM
 * so panning doesn't re-render the slide on every pointer move.
 */
export function ZoomPan({ resetKey, onZoomChange, children }: ZoomPanProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const state = useRef({ scale: 1, tx: 0, ty: 0 });
    const drag = useRef<{ startX: number; startY: number; tx: number; ty: number } | null>(null);
    const zoomedRef = useRef(false);
    // Multi-touch pinch state
    const pointers = useRef(new Map<number, { x: number; y: number }>());
    const pinch = useRef<{ startDist: number; startScale: number; lastMid: { x: number; y: number } } | null>(null);
    // Read when a report is made, so `apply` stays stable: the reset effect
    // depends on it, and a new callback must not reset someone's zoom.
    const onZoomChangeRef = useRef(onZoomChange);
    useEffect(() => { onZoomChangeRef.current = onZoomChange; }, [onZoomChange]);
    // The key the current zoom belongs to.
    const keyRef = useRef(resetKey);

    const report = useCallback((zoomed: boolean) => {
        if (zoomed === zoomedRef.current) return;
        zoomedRef.current = zoomed;
        onZoomChangeRef.current?.(zoomed, keyRef.current);
    }, []);

    const apply = useCallback(() => {
        const { scale, tx, ty } = state.current;
        const el = contentRef.current;
        if (el) {
            el.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
            el.style.cursor = scale > 1 ? 'grab' : '';
        }
        report(scale > 1.001);
    }, [report]);

    // Keep the (container-sized) content covering the viewport
    const clampPan = useCallback(() => {
        const el = containerRef.current;
        if (!el) return;
        const s = state.current;
        s.tx = Math.min(0, Math.max(el.clientWidth * (1 - s.scale), s.tx));
        s.ty = Math.min(0, Math.max(el.clientHeight * (1 - s.scale), s.ty));
    }, []);

    // Zoom keeping the point under (px, py) fixed. transform-origin is 0 0,
    // so the world point u maps to px = tx + scale * u.
    const zoomAt = useCallback((px: number, py: number, targetScale: number) => {
        const s = state.current;
        const newScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, targetScale));
        s.tx = px - (newScale / s.scale) * (px - s.tx);
        s.ty = py - (newScale / s.scale) * (py - s.ty);
        s.scale = newScale;
        clampPan();
        apply();
    }, [apply, clampPan]);

    // Reset on slide change. The zoom being dropped is reported against the
    // key it was made on, before the new key takes over.
    useEffect(() => {
        report(false);
        keyRef.current = resetKey;
        state.current = { scale: 1, tx: 0, ty: 0 };
        apply();
    }, [resetKey, apply, report]);

    // Thrown away while zoomed — which is what moving to the next slide does,
    // since each slide has a ZoomPan of its own — still has to say so.
    useEffect(() => () => report(false), [report]);

    // Wheel zoom — attached manually so it can be non-passive (preventDefault)
    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;
        const onWheel = (e: WheelEvent) => {
            e.preventDefault();
            const rect = el.getBoundingClientRect();
            const factor = Math.exp(-e.deltaY * 0.0022);
            zoomAt(e.clientX - rect.left, e.clientY - rect.top, state.current.scale * factor);
        };
        el.addEventListener('wheel', onWheel, { passive: false });
        return () => el.removeEventListener('wheel', onWheel);
    }, [zoomAt]);

    const pinchGeometry = () => {
        const [a, b] = [...pointers.current.values()];
        return {
            dist: Math.hypot(b.x - a.x, b.y - a.y),
            mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        };
    };

    const onPointerDown = (e: React.PointerEvent) => {
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        try {
            containerRef.current?.setPointerCapture(e.pointerId);
        } catch {
            // synthetic events (tests) have no active pointer to capture
        }

        if (pointers.current.size === 2) {
            // Second finger down: switch from drag to pinch
            const { dist, mid } = pinchGeometry();
            pinch.current = { startDist: dist, startScale: state.current.scale, lastMid: mid };
            drag.current = null;
            return;
        }
        if (state.current.scale <= 1) return;
        drag.current = { startX: e.clientX, startY: e.clientY, tx: state.current.tx, ty: state.current.ty };
    };

    const onPointerMove = (e: React.PointerEvent) => {
        if (pointers.current.has(e.pointerId)) {
            pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }

        if (pinch.current && pointers.current.size >= 2) {
            const el = containerRef.current;
            if (!el) return;
            const rect = el.getBoundingClientRect();
            const { dist, mid } = pinchGeometry();
            // Two-finger pan: follow the midpoint drift…
            state.current.tx += mid.x - pinch.current.lastMid.x;
            state.current.ty += mid.y - pinch.current.lastMid.y;
            pinch.current.lastMid = mid;
            // …then scale around the midpoint
            const targetScale = pinch.current.startScale * (dist / pinch.current.startDist);
            zoomAt(mid.x - rect.left, mid.y - rect.top, targetScale);
            return;
        }

        if (!drag.current) return;
        state.current.tx = drag.current.tx + (e.clientX - drag.current.startX);
        state.current.ty = drag.current.ty + (e.clientY - drag.current.startY);
        clampPan();
        apply();
    };

    const endDrag = (e: React.PointerEvent) => {
        pointers.current.delete(e.pointerId);
        if (pointers.current.size < 2) pinch.current = null;
        drag.current = null;
    };

    const onDoubleClick = (e: React.MouseEvent) => {
        const el = containerRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        if (state.current.scale > 1) {
            state.current = { scale: 1, tx: 0, ty: 0 };
            apply();
        } else {
            zoomAt(e.clientX - rect.left, e.clientY - rect.top, 2.5);
        }
    };

    return (
        <div
            ref={containerRef}
            className="zoom-pan"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onDoubleClick={onDoubleClick}
        >
            <div ref={contentRef} className="zoom-pan-content">
                {children}
            </div>
        </div>
    );
}
