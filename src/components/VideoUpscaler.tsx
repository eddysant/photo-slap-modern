import { useEffect, useRef } from 'react';
import { createVideoScaler, type VideoScaler } from '../videoScaler';
import { createPace, videoUpscaleSize } from '../videoUpscale';

interface VideoUpscalerProps {
    path: string;
    /** The enlarged picture has come up over the video, or has gone. Must be stable. */
    onShown: (path: string) => void;
    onGone: (path: string) => void;
    /** No GPU, one that was taken away, or one that fell behind. Must be stable. */
    onFailed: () => void;
    /** A clip has been drawn for long enough to say that this machine can. Must be stable. */
    onKeptUp: () => void;
}

/**
 * The slide's video drawn sharper, over the video itself.
 *
 * The `<video>` underneath goes on playing, and stays the one thing that is
 * played, paused, heard and clicked. So there is nothing to undo when this
 * cannot do its work: the canvas goes, and the video is there.
 */
export function VideoUpscaler({ path, onShown, onGone, onFailed, onKeptUp }: VideoUpscalerProps) {
    const hostRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const host = hostRef.current;
        const video = host?.parentElement?.querySelector<HTMLVideoElement>('video.media-element');
        if (!host || !video) return;

        let scaler: VideoScaler | null = null;
        let canvas: HTMLCanvasElement | null = null;
        let hasFailed = false;
        let hasKeptUp = false;
        let frame = 0;
        let firstDrawn = 0;
        const pace = createPace();

        const drop = () => {
            if (canvas?.isConnected) onGone(path);
            canvas?.remove();
            canvas = null;
            scaler?.dispose();
            scaler = null;
        };
        const fail = () => {
            if (hasFailed) return;
            hasFailed = true;
            drop();
            onFailed();
        };

        const draw = () => {
            if (hasFailed) return;
            const size = videoUpscaleSize(
                { w: video.videoWidth, h: video.videoHeight },
                // Layout sizes, so a transition under way does not count.
                { w: host.offsetWidth * devicePixelRatio, h: host.offsetHeight * devicePixelRatio },
            );
            if (!size) return drop();
            if (!canvas) {
                // A new one each time: a canvas whose GPU has been let go of never gets another.
                const made = canvas = document.createElement('canvas');
                canvas.className = 'video-upscaled';
                // Letting go of one says it was lost, too.
                canvas.addEventListener('webglcontextlost', () => { if (canvas === made) fail(); });
                scaler = createVideoScaler(canvas);
                if (!scaler) return fail();
            }
            if (!scaler!.draw(video, size.w, size.h)) {
                // Still getting ready. A paused clip has no next frame to try again on.
                if (video.paused) requestAnimationFrame(redraw);
                return;
            }
            // Only once it has something on it.
            if (!canvas.isConnected) {
                host.append(canvas);
                onShown(path);
            }
        };

        const onFrame = (now: number) => {
            frame = video.requestVideoFrameCallback(onFrame);
            // Whatever `readyState` says: during a seek it still says there is none.
            draw();
            if (!canvas?.isConnected) return;
            firstDrawn ||= now;
            if (!pace.drew(now, video.getVideoPlaybackQuality().totalVideoFrames)) fail();
            else if (!hasKeptUp && now - firstDrawn > 5000) {
                hasKeptUp = true;
                onKeptUp();
            }
        };
        frame = video.requestVideoFrameCallback(onFrame);
        const redraw = () => { if (video.readyState >= video.HAVE_CURRENT_DATA) draw(); };
        redraw(); // one that is already showing, and may be paused

        const restart = () => pace.restart();
        const resized = new ResizeObserver(redraw);
        resized.observe(host);
        for (const name of ['pause', 'seeking', 'waiting']) video.addEventListener(name, restart);
        document.addEventListener('visibilitychange', restart);
        return () => {
            hasFailed = true;
            video.cancelVideoFrameCallback(frame);
            resized.disconnect();
            for (const name of ['pause', 'seeking', 'waiting']) video.removeEventListener(name, restart);
            document.removeEventListener('visibilitychange', restart);
            drop();
        };
    }, [path, onShown, onGone, onFailed, onKeptUp]);

    return <div ref={hostRef} className="video-upscaler" />;
}
