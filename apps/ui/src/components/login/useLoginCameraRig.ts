import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  evaluateOverShoulderFrame,
  formatPlaneTransform,
} from '../../lib/loginCamera';
import type { StageCameraLayout } from '../../lib/loginScene';

interface UseLoginCameraRigOptions {
  layout: StageCameraLayout;
  isPortraitMobile: boolean;
  isInstant: boolean;
}

/**
 * 60fps requestAnimationFrame camera controller for the 4-plane over-the-shoulder login rig:
 * - Zero React re-renders per animation frame (writes strictly transform & opacity directly to DOM refs)
 * - Fully interruptible in both directions (push-in <-> pull-back with zero snap)
 * - Guarantees 0.000px alignment on the CRT landing plane when rawT = 1 and on window resize
 */
export function useLoginCameraRig({
  layout,
  isPortraitMobile,
  isInstant,
}: UseLoginCameraRigOptions) {
  const stageRef = useRef<HTMLDivElement>(null);
  const crtPlaneRef = useRef<HTMLDivElement>(null);
  const dustPlaneRef = useRef<HTMLDivElement>(null);
  const midPlaneRef = useRef<HTMLDivElement>(null);
  const fgPlaneRef = useRef<HTMLDivElement>(null);
  const vignetteRef = useRef<HTMLDivElement>(null);

  const layoutRef = useRef(layout);
  const isPortraitRef = useRef(isPortraitMobile);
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

      if (isPortraitRef.current) {
        if (crtPlaneRef.current) crtPlaneRef.current.style.transform = '';
        if (vignetteRef.current) vignetteRef.current.style.opacity = '';
        return;
      }

      const frame = evaluateOverShoulderFrame(clamped, layoutRef.current, direction);
      if (crtPlaneRef.current) {
        crtPlaneRef.current.style.transform = formatPlaneTransform(frame.crt);
      }
      if (dustPlaneRef.current) {
        dustPlaneRef.current.style.transform = formatPlaneTransform(frame.dust);
        dustPlaneRef.current.style.opacity = frame.dust.opacity.toFixed(3);
      }
      if (midPlaneRef.current) {
        midPlaneRef.current.style.transform = formatPlaneTransform(frame.mid);
        midPlaneRef.current.style.opacity = frame.mid.opacity.toFixed(3);
      }
      if (fgPlaneRef.current) {
        fgPlaneRef.current.style.transform = formatPlaneTransform(frame.fg);
        fgPlaneRef.current.style.opacity = frame.fg.opacity.toFixed(3);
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

  // Sync latest layout/orientation and immediately re-apply exact landing/ambient transform
  useLayoutEffect(() => {
    layoutRef.current = layout;
    isPortraitRef.current = isPortraitMobile;
    if (isInstant) {
      applyFrame(1, 'static');
    } else if (rafIdRef.current === null) {
      applyFrame(progressRef.current, 'static');
    }
  }, [applyFrame, isInstant, isPortraitMobile, layout]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
      }
    };
  }, []);

  return {
    stageRef,
    crtPlaneRef,
    dustPlaneRef,
    midPlaneRef,
    fgPlaneRef,
    vignetteRef,
    progressRef,
    cameraMoving,
    animateTo,
    snapTo,
    cancelAnimation,
  };
}
