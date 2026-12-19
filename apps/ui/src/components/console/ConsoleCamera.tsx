import { CONTROL_MS, SCENE_MS } from '../../lib/motionTimings';
import { useLayoutEffect, useRef } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { easeSignature, evaluateDollyFrame, formatMatrix3d, formatSceneTransform } from '../../lib/loginCamera';
import { computeLandscapeStageLayout, LOGIN_ASSET_URLS } from '../../lib/loginScene';
import type { ConsoleTransition } from '../../lib/useConsoleCamera';

const clamp = (value: number) => Math.min(1, Math.max(0, value));

export function ConsoleCamera({ transition, finish }: {
  transition: ConsoleTransition;
  finish: () => void;
}) {
  const veil = useRef<HTMLDivElement>(null);
  const room = useRef<HTMLImageElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const { moving } = transition;

  useLayoutEffect(() => {
    const layer = veil.current!;
    const push = transition.direction === 'push';
    const duration = moving ? SCENE_MS : CONTROL_MS;
    const coverAt = moving ? (push ? 260 : 55) : duration / 2;
    // Mount the destination while the CRT still covers it.
    const navigateAt = moving && push ? 195 : coverAt;
    const start = performance.now();
    let frameId = 0;
    let navigated = false;

    function navigate() {
      if (navigated) return;
      navigated = true;
      flushSync(transition.navigate);
    }

    function paint(elapsed: number) {
      if (moving) {
        const width = layer.clientWidth;
        const height = layer.clientHeight;
        const layout = computeLandscapeStageLayout(width, height);
        if (width < height) {
          // Keep the CRT visible in the portrait crop while covering the viewport.
          layout.stageLeft = width / 2 - layout.originStagePx.x;
          layout.originViewportPx = { ...layout.originViewportPx, x: width / 2 };
          layout.zoomTx = 0;
        }
        // Keep the room in frame until the push is close to the console handoff.
        const raw = push ? clamp(elapsed / coverAt) ** 2 : 1 - clamp((elapsed - coverAt) / 300);
        const camera = evaluateDollyFrame(raw, layout, transition.direction);
        Object.assign(room.current!.style, {
          left: `${layout.stageLeft}px`, top: `${layout.stageTop}px`,
          width: `${layout.stageWidth}px`, height: `${layout.stageHeight}px`,
          transformOrigin: `${layout.originPct.x}% ${layout.originPct.y}%`,
          transform: formatSceneTransform(camera.scene),
        });
        Object.assign(screen.current!.style, {
          transform: formatMatrix3d(camera.terminalMatrix3d),
          opacity: String(camera.terminalOpacity),
        });
      }
      const fadeIn = moving ? 55 : coverAt;
      const fadeOut = moving ? (push ? 210 : 260) : coverAt;
      const fadeProgress = clamp((elapsed - fadeOut) / (duration - fadeOut));
      const fadeOpacity = moving && push
        ? 1 - easeSignature(fadeProgress)
        : easeSignature(1 - fadeProgress);
      layer.style.opacity = String(easeSignature(clamp(elapsed / fadeIn)) *
        fadeOpacity);
    }

    function tick(now: number) {
      const elapsed = now - start;
      paint(elapsed);
      if (elapsed >= navigateAt) navigate();
      if (elapsed < duration) frameId = requestAnimationFrame(tick);
      else finish();
    }

    function onVisibilityChange() {
      if (!document.hidden) return;
      cancelAnimationFrame(frameId);
      navigate();
      finish();
    }

    paint(0);
    frameId = requestAnimationFrame(tick);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      cancelAnimationFrame(frameId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [finish, moving, transition]);

  return createPortal(
    <div ref={veil} data-console-camera={transition.direction} data-camera-motion={moving ? 'dolly' : 'fade'}
      data-theme="ops" aria-hidden="true" className="fixed inset-0 z-[95] overflow-hidden bg-[var(--crt-base)] opacity-0">
      {moving && <>
        <img ref={room} src={LOGIN_ASSET_URLS.poster16x9} alt="" className="pointer-events-none absolute max-w-none select-none" />
        <div
          ref={screen}
          className="absolute inset-0 origin-top-left [background:var(--crt-glow)]"
        />
      </>}
    </div>, document.body
  );
}
