import { useEffect, useRef, useState } from 'react';
import { ambientLoopOpacity, watchFrames } from '../../lib/loginVideo';
import { LOGIN_TIMINGS } from '../../lib/loginCamera';
import {
  classifyVideoPlayError,
  getLoginVideoDeckMode,
  LOGIN_ASSET_URLS,
  type LoginScenePhase,
} from '../../lib/loginScene';

interface LoginVideoDeckProps {
  phase: LoginScenePhase;
  isPortraitMobile: boolean;
  showVideoLayer: boolean;
  showTurnVideo: boolean;
  skipInstant: boolean;
  onTurnPushReady: () => void;
  onVideoError: () => void;
}

/** One steady-state decoder in portrait, dual crossfade on desktop. The CRT movie
 * loads on demand; blocked autoplay leaves the poster in place until a gesture. */
export function LoginVideoDeck({
  phase,
  isPortraitMobile,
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

  const [ambientVisible, setAmbientVisible] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [turnFrameReady, setTurnFrameReady] = useState(false);

  const deckMode = getLoginVideoDeckMode(isPortraitMobile);
  const isSingleLoopMode = deckMode === 'portrait-single-loop';
  const stopImmediately = skipInstant || phase === 'ready' || phase === 'success';
  const shouldPlayAmbient = phase === 'ambient' || phase === 'returning';

  // Ambient playback controller: single-video loop on portrait mobile, dual-video crossfade on desktop
  useEffect(() => {
    const vidA = ambientARef.current;
    const vidB = ambientBRef.current;
    if (!vidA) return;

    const pauseAmbient = () => {
      vidA.pause();
      vidB?.pause();
    };

    if (!shouldPlayAmbient) {
      if (stopImmediately) {
        pauseAmbient();
        return;
      }
      // During turn phase on mobile, keep ambient alive until turn's first frame is ready + crossfade finishes
      if (phase === 'turn' && !turnFrameReady) {
        return;
      }
      const delayMs = phase === 'turn' ? LOGIN_TIMINGS.turnCrossfadeMs + 60 : 280;
      const pauseTimer = window.setTimeout(pauseAmbient, delayMs);
      return () => window.clearTimeout(pauseTimer);
    }

    let cancelled = false;
    const playAmbientElement = (el: HTMLVideoElement) => {
      el.muted = true;
      void el
        .play()
        .then(() => {
          if (cancelled) return;
          setAutoplayBlocked(false);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          if (classifyVideoPlayError(err) === 'autoplay-blocked') {
            setAutoplayBlocked(true);
            setAmbientVisible(false);
          }
        });
    };

    if (isSingleLoopMode || !vidB) {
      activeAmbientIdxRef.current = 0;
      vidA.style.zIndex = '1';
      // Dissolve the tail into the first-frame poster before the loop seek. No
      // second decoder on portrait devices; hold the poster through a slow seek.
      let firstFrame = true;
      const stopWatching = watchFrames(vidA, time => {
        vidA.style.opacity = String(vidA.seeking ? 0 : ambientLoopOpacity(vidA.duration, time));
        if (firstFrame) setAmbientVisible(true);
        firstFrame = false;
        return true;
      });
      playAmbientElement(vidA);
      return () => {
        stopWatching();
        cancelled = true;
      };
    }

    const videos: [HTMLVideoElement, HTMLVideoElement] = [vidA, vidB];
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

    const stopWatching = watchFrames(active, () => {
      setAmbientVisible(true);
      return false;
    });
    playAmbientElement(active);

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
          next.muted = true;
          void next.play().catch(() => {});
        }
        if (next.seeking || next.readyState < 2 || next.currentTime === 0) {
          rafId = window.requestAnimationFrame(tick);
          return;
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
      cancelled = true;
      stopWatching();
      window.cancelAnimationFrame(rafId);
    };
  }, [isSingleLoopMode, phase, shouldPlayAmbient, stopImmediately, turnFrameReady]);

  // Android Chrome autoplay-blocked retry: keep poster visible and retry play() on first user gesture
  useEffect(() => {
    if (!autoplayBlocked || stopImmediately || !shouldPlayAmbient) return;

    const retryPlayback = () => {
      const target = isSingleLoopMode || activeAmbientIdxRef.current === 0 ? ambientARef.current : ambientBRef.current;
      if (!target) return;
      target.muted = true;
      // Keep armed on rejection so a later tap can still unlock playback.
      void target.play().then(() => setAutoplayBlocked(false)).catch(() => {});
    };

    window.addEventListener('pointerdown', retryPlayback, true);
    window.addEventListener('click', retryPlayback, true);
    window.addEventListener('keydown', retryPlayback, true);
    return () => {
      window.removeEventListener('pointerdown', retryPlayback, true);
      window.removeEventListener('click', retryPlayback, true);
      window.removeEventListener('keydown', retryPlayback, true);
    };
  }, [autoplayBlocked, isSingleLoopMode, shouldPlayAmbient, stopImmediately]);

  // Turn segment video: 120ms fade-in on trigger, hand off to dolly push-in at ~4.5s
  useEffect(() => {
    const turnEl = turnVideoRef.current;
    if (!turnEl) return;

    const resetTurnVideo = () => {
      turnEl.pause();
      // Seek only on the next play. Seeking during the dolly competes with
      // the room layers for decoding and can expose the movie's first frame.
      setTurnFrameReady(false);
    };

    if (phase !== 'turn') {
      turnTriggeredRef.current = false;
      if (stopImmediately) {
        resetTurnVideo();
        return;
      }
      if (phase === 'zoom') {
        const pauseTimer = window.setTimeout(
          resetTurnVideo,
          LOGIN_TIMINGS.videoToStaticCrossfadeMs + 80
        );
        return () => window.clearTimeout(pauseTimer);
      }
      resetTurnVideo();
      return;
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

    const stopWatching = watchFrames(turnEl, () => {
      setTurnFrameReady(true);
      return false;
    });
    turnEl.muted = true;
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
      stopWatching();
      window.cancelAnimationFrame(rafId);
    };
  }, [onTurnPushReady, phase, stopImmediately]);

  const ambientReady = ambientVisible && !autoplayBlocked;
  const turnVisible = showTurnVideo && turnFrameReady;

  return (
    <div
      aria-hidden="true"
      data-video-active={showVideoLayer ? 'true' : 'false'}
      data-video-deck-mode={deckMode}
      data-ambient-ready={ambientReady ? 'true' : 'false'}
      data-autoplay-blocked={autoplayBlocked ? 'true' : undefined}
      data-skip-instant={skipInstant ? 'true' : undefined}
      className="login-video-deck"
    >
      <div className="login-video-ambient-group" data-ambient-ready={ambientReady ? 'true' : 'false'}>
        <video
          ref={ambientARef}
          src={LOGIN_ASSET_URLS.ambientLoopVideo}
          muted
          playsInline
          loop={isSingleLoopMode}
          preload="metadata"
          data-login-video="ambient-a"
          onError={onVideoError}
          className="login-layer login-video-ambient"
        />
        {!isSingleLoopMode && (
          <video
            ref={ambientBRef}
            src={LOGIN_ASSET_URLS.ambientLoopVideo}
            muted
            playsInline
            preload="metadata"
            data-login-video="ambient-b"
            onError={onVideoError}
            className="login-layer login-video-ambient"
          />
        )}
      </div>
      <video
        ref={turnVideoRef}
        src={LOGIN_ASSET_URLS.turnSegmentVideo}
        muted
        playsInline
        preload={phase === 'turn' || turnFrameReady ? 'auto' : 'none'}
        data-login-video="turn"
        data-turn-visible={turnVisible ? 'true' : 'false'}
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
