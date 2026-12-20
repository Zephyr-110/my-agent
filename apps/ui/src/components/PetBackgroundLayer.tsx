import { useCallback, useEffect, useRef, useState } from 'react';
import { type AuthMediaState, useAuthenticatedMediaUrl } from '../lib/authMedia';
import { useDocumentVisible, usePrefersReducedMotion } from '../lib/mediaHooks';
import {
  extractCustomBgUploadId,
  getPetBackgroundPreset,
  type PetBackgroundId,
} from '../lib/petBackgrounds';

import {
  isSaveDataEnabled,
  PET_STATE_BG_MANIFEST_URL,
  PET_STATE_BG_POSTER_URL,
  type PetStateBackgroundMode,
} from '../lib/petStateBackground';
import type { StateBgEventPulse } from '../lib/stateBackgroundQueue';
import type { TurnPhase } from '../lib/turnStateMachine';
import { PetSleepingZzz } from './pet/PetSleepingZzz';
import {
  StateBackgroundPlayer,
  type StateBackgroundStageBounds,
  type StateBackgroundSurfaceContext,
} from './StateBackgroundPlayer';

interface PetBackgroundLayerProps {
  bgId: PetBackgroundId;
  resolvedMedia?: AuthMediaState;
  /** True only when this component is mounted inside the currently active pet background surface */
  isActiveSurface: boolean;
  /** True when the app is currently in Pet theme */
  isPetTheme: boolean;
  /** Only enabled in Settings -> 宠物主题 preview card so users can preview while on Ops theme */
  forcePetPreview?: boolean;
  /** Invoked when a custom uploaded background 404s so clients silently fall back to default */
  onMissingBackground?: (missingBgId: PetBackgroundId) => void;
  /** Koukou animated state background mode (`animated` by default on live stage; `off` in mini previews) */
  stateBgMode?: PetStateBackgroundMode;
  turnPhase?: TurnPhase;
  isSleeping?: boolean;
  targetState?: string | null;
  eventPulse?: StateBgEventPulse | null;
  isKoukouSleeping?: boolean;
  surfaceContext?: StateBackgroundSurfaceContext;
  stageBounds?: StateBackgroundStageBounds | null;
}

/**
 * Unified Pet-only background renderer shared across ChatView, VaultPetView, and SettingsView preview.
 * - Built-in 5 presets keep their original CSS classes & soft scrim untouched.
 * - Custom uploaded images/GIFs/WebP/APNG:
 *   - Drawn to a static first-frame <canvas> on load.
 *   - Animated <img> is ONLY mounted when ALL FOUR strict conditions hold:
 *       1) document.visibilityState === 'visible'
 *       2) Pet theme active (or explicit Settings preview)
 *       3) Current tab/page is an active pet background surface
 *       4) prefers-reduced-motion is NOT reduce
 *   - Whenever any condition is false (and first frame is captured), the animated <img> is UNMOUNTED
 *     so mobile browser decoding CPU drops to 0 while the static <canvas> first frame remains visible.
 *   - Applies slightly denser cream scrim rgba(250,246,240,0.48) ONLY on custom uploaded images.
 */
export function PetBackgroundLayer({
  bgId,
  resolvedMedia,
  isActiveSurface,
  isPetTheme,
  forcePetPreview = false,
  onMissingBackground,
  stateBgMode = 'off',
  turnPhase = 'idle',
  isSleeping = false,
  targetState = 'idle',
  eventPulse = null,
  isKoukouSleeping = false,
  surfaceContext = 'chat-full',
  stageBounds = null,
}: PetBackgroundLayerProps) {
  const pageVisible = useDocumentVisible();
  const prefersReducedMotion = usePrefersReducedMotion();
  const [videoFailed, setVideoFailed] = useState(false);
  const saveDataEnabled = isSaveDataEnabled();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [capturedUrl, setCapturedUrl] = useState<string | null>(null);
  const reportedMissingRef = useRef<string | null>(null);

  const customUploadId = extractCustomBgUploadId(bgId);
  const apiPath = customUploadId ? `/api/uploads/${encodeURIComponent(customUploadId)}` : null;
  const themeEligible = isPetTheme || forcePetPreview;
  const canPlayStateVideo =
    isPetTheme &&
    !forcePetPreview &&
    bgId === 'default' &&
    stateBgMode === 'animated' &&
    !prefersReducedMotion &&
    !saveDataEnabled &&
    !videoFailed;
  const shouldRenderLayer = themeEligible && (bgId !== 'default' || forcePetPreview);

  const handleVideoError = useCallback(() => {
    setVideoFailed(true);
  }, []);

  const localMedia = useAuthenticatedMediaUrl(!resolvedMedia && shouldRenderLayer ? apiPath : null);
  const media = resolvedMedia ?? localMedia;
  const hasCapturedFrame = Boolean(media.url && capturedUrl === media.url);

  // Strict 4-condition animation activation gate
  const shouldPlayAnimated =
    pageVisible && themeEligible && isActiveSurface && !prefersReducedMotion;

  // Mount <img> when actively playing OR once during initial load to populate the <canvas> first frame
  const shouldMountImg = Boolean(media.url && (shouldPlayAnimated || !hasCapturedFrame));

  const notifyMissing = useCallback(() => {
    if (!customUploadId) return;
    if (reportedMissingRef.current === bgId) return;
    reportedMissingRef.current = bgId;
    onMissingBackground?.(bgId);
  }, [bgId, customUploadId, onMissingBackground]);

  useEffect(() => {
    if (media.notFound) {
      notifyMissing();
    }
  }, [media.notFound, notifyMissing]);

  const handleImgLoad = useCallback(
    (e: React.SyntheticEvent<HTMLImageElement>) => {
      const img = e.currentTarget;
      const canvas = canvasRef.current;
      if (!canvas || !img.naturalWidth || !img.naturalHeight) return;
      try {
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          setCapturedUrl(media.url);
        }
      } catch {
        // Ignore canvas draw failures gracefully
      }
    },
    [media.url]
  );

  if (canPlayStateVideo) {
    return (
      <StateBackgroundPlayer
        manifestUrl={PET_STATE_BG_MANIFEST_URL}
        sceneUrl={PET_STATE_BG_POSTER_URL}
        presentation="full-frame-vignette"
        turnPhase={turnPhase}
        isSleeping={isSleeping}
        targetState={targetState}
        eventPulse={eventPulse}
        enabled
        isActiveSurface={isActiveSurface}
        surfaceContext={surfaceContext}
        stageBounds={surfaceContext === 'chat-desktop-split' ? stageBounds : null}
        onPlaybackError={handleVideoError}
        overlay={isKoukouSleeping ? <PetSleepingZzz /> : null}
      />
    );
  }

  if (!shouldRenderLayer) return null;

  // Built-in 5 CSS backgrounds (unchanged visual appearance & scrim)
  if (!customUploadId) {
    const preset = getPetBackgroundPreset(bgId);
    return (
      <div
        aria-hidden="true"
        className={`${forcePetPreview ? '' : 'pet-bg-layer '}pointer-events-none absolute inset-0 z-0 ${preset.className}`}
      >
        {preset.id !== 'default' && <div className="pet-bg-scrim absolute inset-0" />}
      </div>
    );
  }

  return (
    <div
      aria-hidden="true"
      className={`${forcePetPreview ? '' : 'pet-bg-layer '}pointer-events-none absolute inset-0 z-0 overflow-hidden bg-[#faf6f0]`}
    >
      {/* Static first-frame canvas stays painted whenever animated <img> is unmounted */}
      <canvas
        ref={canvasRef}
        className={`absolute inset-0 h-full w-full object-cover ${
          hasCapturedFrame ? 'opacity-100' : 'opacity-0'
        }`}
      />
      {/* Live animated/static <img> — unmounted on pause/hidden/ops/reduced-motion for 0 decoding CPU */}
      {shouldMountImg && media.url && (
        <img
          src={media.url}
          alt=""
          onLoad={handleImgLoad}
          onError={notifyMissing}
          className={`absolute inset-0 h-full w-full object-cover ${
            shouldPlayAnimated ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
      {/* Slightly denser cream scrim exclusively for user-uploaded photos/GIFs (existing cream tone) */}
      <div
        className="absolute inset-0"
        style={{ backgroundColor: 'rgba(250, 246, 240, 0.48)' }}
      />
    </div>
  );
}
