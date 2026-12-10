import { useEffect, useRef } from 'react';
import { LOGIN_TIMINGS } from '../../lib/loginCamera';
import { LOGIN_ASSET_URLS, type LoginScenePhase } from '../../lib/loginScene';

interface LoginVideoDeckProps {
  phase: LoginScenePhase;
  showVideoLayer: boolean;
  showTurnVideo: boolean;
  skipInstant: boolean;
  onTurnPushReady: () => void;
  onVideoError: () => void;
}

/**
 * Desktop landscape VP9 video deck inside `.login-stage-canvas`:
 * - Dual `<video>` seamless 0.6s crossfade loop on `ambient_loop.webm`
 * - `turn_segment.webm` 120ms crossfade handoff into dolly push-in at ~4.5s
 * - On instant Enter-skip (`skipInstant` or `phase === 'ready' | 'success'`), all videos
 *   pause synchronously and reset with zero ghosting or delayed crossfade.
 */
export function LoginVideoDeck({
  phase,
  showVideoLayer,
  showTurnVideo,
  skipInstant,
  onTurnPushReady,
  onVideoError,
}: LoginVideoDeckProps) {
  const ambientARef = useRef<HTMLVideoElement>(null);
  const ambientBRef = useRef<HTMLVideoElement>(null);
  const turnVideoRef = useRef<HTMLVideoElement>(null);
  const activeAmbientIdxRef = useRef<0 | 1>(0);
  const turnTriggeredRef = useRef(false);

  const stopImmediately = skipInstant || phase === 'ready' || phase === 'success';

  // Dual-video 0.6s seamless crossfade loop for ambient_loop.webm
  useEffect(() => {
    const vidA = ambientARef.current;
    const vidB = ambientBRef.current;
    if (!vidA || !vidB) return;

    const videos: [HTMLVideoElement, HTMLVideoElement] = [vidA, vidB];
    const shouldPlayAmbient = phase === 'ambient' || phase === 'returning';

    if (!shouldPlayAmbient) {
      if (stopImmediately) {
        vidA.pause();
        vidB.pause();
        return;
      }
      // Delay pausing slightly during turn crossfade so the 120ms handoff stays live
      const delayMs = phase === 'turn' ? LOGIN_TIMINGS.turnCrossfadeMs + 60 : 280;
      const pauseTimer = window.setTimeout(() => {
        vidA.pause();
        vidB.pause();
      }, delayMs);
      return () => window.clearTimeout(pauseTimer);
    }

    const activeIdx = activeAmbientIdxRef.current;
    const standbyIdx: 0 | 1 = activeIdx === 0 ? 1 : 0;
    const active = videos[activeIdx];
    const standby = videos[standbyIdx];

    active.style.zIndex = '1';
    active.style.opacity = '1';
    standby.style.zIndex = '2';
    standby.style.opacity = '0';
    standby.pause();
    if (standby.readyState >= 1) {
      try {
        standby.currentTime = 0;
      } catch {
        // Ignore seek before metadata ready
      }
    }

    void active.play().catch(() => {});

    let rafId = 0;
    const tick = () => {
      const curIdx = activeAmbientIdxRef.current;
      const nextIdx: 0 | 1 = curIdx === 0 ? 1 : 0;
      const cur = videos[curIdx];
      const next = videos[nextIdx];

      const dur =
        Number.isFinite(cur.duration) && cur.duration > 1.2
          ? cur.duration
          : LOGIN_TIMINGS.ambientLoopFallbackSec;
      const fadeSec = LOGIN_TIMINGS.ambientCrossfadeSec;
      const remaining = dur - cur.currentTime;

      if (remaining <= fadeSec) {
        if (next.paused) {
          try {
            next.currentTime = 0;
          } catch {
            // Ignore seek failure
          }
          void next.play().catch(() => {});
        }
        const alpha = Math.max(0, Math.min(1, 1 - remaining / fadeSec));
        next.style.zIndex = '2';
        next.style.opacity = alpha.toFixed(3);
      } else if (next.style.opacity !== '0') {
        next.style.opacity = '0';
      }

      if (cur.ended || remaining <= 0.04) {
        activeAmbientIdxRef.current = nextIdx;
        next.style.zIndex = '1';
        next.style.opacity = '1';
        cur.pause();
        try {
          cur.currentTime = 0;
        } catch {
          // Ignore seek failure
        }
        cur.style.zIndex = '2';
        cur.style.opacity = '0';
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [phase, stopImmediately]);

  // Turn segment video: 120ms fade-in on trigger, hand off to dolly push-in at ~4.5s
  useEffect(() => {
    const turnEl = turnVideoRef.current;
    if (!turnEl) return;

    const resetTurnVideo = () => {
      turnEl.pause();
      if (turnEl.readyState >= 1) {
        try {
          turnEl.currentTime = 0;
        } catch {
          // Ignore seek failure
        }
      }
    };

    if (phase !== 'turn') {
      turnTriggeredRef.current = false;
      if (stopImmediately) {
        resetTurnVideo();
        return;
      }
      const pauseTimer = window.setTimeout(
        resetTurnVideo,
        LOGIN_TIMINGS.videoToStaticCrossfadeMs + 80
      );
      return () => window.clearTimeout(pauseTimer);
    }

    turnTriggeredRef.current = false;
    try {
      turnEl.currentTime = 0;
    } catch {
      // Ignore seek failure before metadata
    }

    const triggerPushOnce = () => {
      if (turnTriggeredRef.current) return;
      turnTriggeredRef.current = true;
      onTurnPushReady();
    };

    void turnEl.play().catch(() => {
      triggerPushOnce();
    });

    let rafId = 0;
    const watchTurnProgress = () => {
      if (turnEl.ended || turnEl.currentTime >= LOGIN_TIMINGS.turnPushTriggerSec) {
        triggerPushOnce();
        return;
      }
      rafId = window.requestAnimationFrame(watchTurnProgress);
    };
    rafId = window.requestAnimationFrame(watchTurnProgress);

    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [onTurnPushReady, phase, stopImmediately]);

  return (
    <div
      aria-hidden="true"
      data-video-active={showVideoLayer ? 'true' : 'false'}
      data-skip-instant={skipInstant ? 'true' : undefined}
      className="login-video-deck"
    >
      <video
        ref={ambientARef}
        src={LOGIN_ASSET_URLS.ambientLoopVideo}
        muted
        playsInline
        preload="auto"
        data-login-video="ambient-a"
        onError={onVideoError}
        className="login-layer login-video-ambient"
      />
      <video
        ref={ambientBRef}
        src={LOGIN_ASSET_URLS.ambientLoopVideo}
        muted
        playsInline
        preload="auto"
        data-login-video="ambient-b"
        onError={onVideoError}
        className="login-layer login-video-ambient"
      />
      <video
        ref={turnVideoRef}
        src={LOGIN_ASSET_URLS.turnSegmentVideo}
        muted
        playsInline
        preload="auto"
        data-login-video="turn"
        data-turn-visible={showTurnVideo ? 'true' : 'false'}
        onError={() => {
          if (phase === 'turn') onTurnPushReady();
        }}
        className="login-layer login-video-turn"
      />
      {/* Targeted bottom-right vignette masks faint video watermark without cropping Koukou */}
      <div className="login-watermark-vignette" />
    </div>
  );
}
