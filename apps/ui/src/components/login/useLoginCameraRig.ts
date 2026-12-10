import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  evaluateDollyFrame,
  formatForegroundTransform,
  formatMatrix3d,
  formatSceneTransform,
} from '../../lib/loginCamera';
import type { StageCameraLayout } from '../../lib/loginScene';

interface UseLoginCameraRigOptions {
  layout: StageCameraLayout;
  isStaticMode: boolean;
  isInstant: boolean;
}

/**
 * 60fps requestAnimationFrame camera & homography controller for the v9 login dolly:
 * - Zero React re-renders per frame (writes transform & opacity directly to DOM refs)
 * - Pins scene transform-origin to exact screen quad center (landscape 16:9 or portrait 9:16)
 * - Drives Kuku foreground rightward slide, fx_screen_glow bloom, and terminal matrix3d homography
 * - Snaps terminal transform to `none` at p=1 for native subpixel text rendering
 */
export function useLoginCameraRig({
  layout,
  isStaticMode,
  isInstant,
}: UseLoginCameraRigOptions) {
  const stageRef = useRef<HTMLDivElement>(null);
  const kukuLayerRef = useRef<HTMLImageElement>(null);
  const screenGlowRef = useRef<HTMLDivElement>(null);
  const brandLogoRef = useRef<HTMLDivElement>(null);
  const terminalPlaneRef = useRef<HTMLDivElement>(null);
  const vignetteRef = useRef<HTMLDivElement>(null);

  const layoutRef = useRef(layout);
  const isStaticRef = useRef(isStaticMode);
  const progressRef = useRef(isInstant ? 1 : 0);
  const rafIdRef = useRef<number | null>(null);
  const [cameraMoving, setCameraMoving] = useState(false);

  const applyFrame = useCallback(
    (rawT: number, direction: 'push' | 'pull' | 'static') => {
      const clamped = Math.max(0, Math.min(1, rawT));
      progressRef.current = clamped;

      if (stageRef.current) {
        stageRef.current.dataset.cameraProgress = clamped.toFixed(3);
      }

      // Static fallback (reduced-motion / Safari no-webm / video error): unzoomed poster + direct terminal
      if (isStaticRef.current) {
        if (stageRef.current) stageRef.current.style.transform = 'none';
        if (kukuLayerRef.current) {
          kukuLayerRef.current.style.transform = 'none';
          kukuLayerRef.current.style.opacity = '1';
        }
        if (screenGlowRef.current) {
          screenGlowRef.current.style.transform = 'none';
          screenGlowRef.current.style.opacity = '';
        }
        if (brandLogoRef.current) {
          brandLogoRef.current.style.opacity = '0';
        }
        if (terminalPlaneRef.current) {
          terminalPlaneRef.current.style.transform = 'none';
          terminalPlaneRef.current.style.opacity = '1';
        }
        if (vignetteRef.current) {
          vignetteRef.current.style.opacity = '0.32';
        }
        return;
      }

      const frame = evaluateDollyFrame(clamped, layoutRef.current, direction);

      if (stageRef.current) {
        stageRef.current.style.transform =
          clamped <= 0.0005 ? 'translate3d(0px, 0px, 0) scale(1)' : formatSceneTransform(frame.scene);
      }

      if (kukuLayerRef.current) {
        kukuLayerRef.current.style.transform =
          clamped <= 0.0005 ? 'none' : formatForegroundTransform(frame.kuku);
        kukuLayerRef.current.style.opacity = frame.kuku.opacity.toFixed(3);
      }

      if (screenGlowRef.current) {
        screenGlowRef.current.style.transform =
          clamped <= 0.0005 ? 'scale(1)' : `scale(${frame.screenGlow.scale.toFixed(5)})`;
        screenGlowRef.current.style.opacity = frame.screenGlow.opacity.toFixed(3);
      }

      if (brandLogoRef.current) {
        brandLogoRef.current.style.opacity = frame.brandLogoOpacity.toFixed(3);
      }

      if (terminalPlaneRef.current) {
        terminalPlaneRef.current.style.transform = frame.terminalIsIdentity
          ? 'none'
          : formatMatrix3d(frame.terminalMatrix3d);
        terminalPlaneRef.current.style.opacity = frame.terminalOpacity.toFixed(3);
      }

      if (vignetteRef.current) {
        vignetteRef.current.style.opacity = frame.vignetteOpacity.toFixed(3);
      }
    },
    []
  );

  const cancelAnimation = useCallback(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    setCameraMoving(false);
  }, []);

  const snapTo = useCallback(
    (targetT: number) => {
      cancelAnimation();
      applyFrame(targetT, 'static');
    },
    [applyFrame, cancelAnimation]
  );

  const animateTo = useCallback(
    (
      targetT: number,
      fullDurationMs: number,
      direction: 'push' | 'pull',
      onComplete?: () => void
    ) => {
      cancelAnimation();
      const startT = progressRef.current;
      const distance = Math.abs(targetT - startT);
      if (fullDurationMs <= 0 || distance < 0.001) {
        applyFrame(targetT, 'static');
        onComplete?.();
        return;
      }

      const durationMs = Math.max(120, fullDurationMs * distance);
      const startTime = performance.now();
      setCameraMoving(true);

      const tick = (now: number) => {
        const frac = Math.min(1, (now - startTime) / durationMs);
        const rawT = startT + (targetT - startT) * frac;
        applyFrame(rawT, direction);

        if (frac < 1) {
          rafIdRef.current = window.requestAnimationFrame(tick);
        } else {
          rafIdRef.current = null;
          applyFrame(targetT, 'static');
          setCameraMoving(false);
          onComplete?.();
        }
      };

      rafIdRef.current = window.requestAnimationFrame(tick);
    },
    [applyFrame, cancelAnimation]
  );

  // Sync latest viewport/orientation layout and immediately re-apply current progress frame
  useLayoutEffect(() => {
    layoutRef.current = layout;
    isStaticRef.current = isStaticMode;
    if (isInstant) {
      applyFrame(1, 'static');
    } else if (rafIdRef.current === null) {
      applyFrame(progressRef.current, 'static');
    }
  }, [applyFrame, isInstant, isStaticMode, layout]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
      }
    };
  }, []);

  return {
    stageRef,
    kukuLayerRef,
    screenGlowRef,
    brandLogoRef,
    terminalPlaneRef,
    vignetteRef,
    progressRef,
    cameraMoving,
    animateTo,
    snapTo,
    cancelAnimation,
  };
}
