import { useLayoutEffect, useRef } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { consoleDollyFrame, consoleMotionDuration } from '../../lib/consoleTransition';
import { easeSignature, evaluateDollyFrame, formatSceneTransform } from '../../lib/loginCamera';
import { computeLandscapeStageLayout, LOGIN_ASSET_URLS } from '../../lib/loginScene';
import type { ConsoleTransition } from '../../lib/useConsoleCamera';

export function ConsoleCamera({ transition, finish }: {
  transition: ConsoleTransition;
  finish: (transition: ConsoleTransition) => void;
}) {
  const veil = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const room = useRef<HTMLImageElement>(null);

  useLayoutEffect(() => {
    const layer = veil.current!;
    const viewport = stage.current!;
    const image = room.current!;
    const { width, height } = layer.getBoundingClientRect();
    const { direction, anchor, startedAt } = transition;
    const duration = consoleMotionDuration(direction, 'dolly');
    const layout = computeLandscapeStageLayout(width, height);
    Object.assign(image.style, {
      left: `${layout.stageLeft}px`, top: `${layout.stageTop}px`,
      width: `${layout.stageWidth}px`, height: `${layout.stageHeight}px`,
      transformOrigin: `${layout.originPct.x}% ${layout.originPct.y}%`,
    });

    let frameId = 0;
    let navigated = false;
    function navigate() {
      if (navigated) return;
      navigated = true;
      flushSync(transition.navigate);
    }
    function paint(elapsed: number) {
      const frame = consoleDollyFrame(direction, elapsed);
      const camera = evaluateDollyFrame(frame.cameraProgress, layout, direction);
      image.style.transform = formatSceneTransform(camera.scene);
      layer.style.opacity = String(easeSignature(frame.roomOpacity));

      if (anchor) {
        const inset = 1 - easeSignature(frame.boxProgress);
        const scale = Math.max(anchor.width / width, anchor.height / height);
        const left = anchor.left + (anchor.width - width * scale) / 2;
        const top = anchor.top + (anchor.height - height * scale) / 2;
        layer.style.clipPath = `inset(${anchor.top * inset}px ${Math.max(0, width - anchor.left - anchor.width) * inset}px ${Math.max(0, height - anchor.top - anchor.height) * inset}px ${anchor.left * inset}px)`;
        viewport.style.transform = `translate3d(${left * inset}px, ${top * inset}px, 0) scale(${1 - (1 - scale) * inset})`;
      }
      return frame.revealDestination;
    }
    function complete() {
      cancelAnimationFrame(frameId);
      layer.style.opacity = '0';
      navigate();
      finish(transition);
    }
    function tick(now: number) {
      const elapsed = now - startedAt;
      if (elapsed >= duration) {
        complete();
        return;
      }
      if (paint(elapsed)) navigate();
      frameId = requestAnimationFrame(tick);
    }
    function onVisibilityChange() {
      if (document.hidden) complete();
    }

    paint(0);
    frameId = requestAnimationFrame(tick);
    const deadline = window.setTimeout(complete, Math.max(0, duration - (performance.now() - startedAt)));
    window.addEventListener('resize', complete);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      cancelAnimationFrame(frameId);
      window.clearTimeout(deadline);
      window.removeEventListener('resize', complete);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [finish, transition]);

  return createPortal(
    <div
      ref={veil}
      data-console-camera={transition.direction}
      data-camera-motion="dolly"
      data-camera-anchor={transition.anchor ? 'chat-room' : undefined}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[95] overflow-hidden opacity-0"
    >
      <div ref={stage} className="absolute inset-0 origin-top-left">
        <img ref={room} src={LOGIN_ASSET_URLS.poster16x9} alt="" className="absolute max-w-none select-none" />
      </div>
    </div>,
    document.body,
  );
}
