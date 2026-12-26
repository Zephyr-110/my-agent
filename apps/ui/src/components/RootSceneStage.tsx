import { useEffect, useState } from 'react';
import { useAuthenticatedMediaUrl } from '../lib/authMedia';
import type { OpsBackgroundMode } from '../lib/opsStateBackground';
import { extractCustomBgUploadId, type PetBackgroundId } from '../lib/petBackgrounds';
import { PET_STATE_BG_POSTER_URL, type PetStateBackgroundMode } from '../lib/petStateBackground';
import type { StateBgEventPulse } from '../lib/stateBackgroundQueue';
import type { AppTheme } from '../lib/theme';
import type { TurnPhase } from '../lib/turnStateMachine';
import { AmbientSceneOverlay } from './AmbientSceneOverlay';
import { PetBackgroundLayer } from './PetBackgroundLayer';
import {
  StateBackgroundPlayer,
  type StateBackgroundStageBounds,
} from './StateBackgroundPlayer';

interface RootSceneStageProps {
  activeTheme: AppTheme;
  outgoingTheme: AppTheme | null;
  onSceneEntered?: () => void;
  authed: boolean;
  petBgId: PetBackgroundId;
  onMissingPetBackground: (missingId: PetBackgroundId) => void;
  petStateBgMode: PetStateBackgroundMode;
  petTargetState: string;
  petEventPulse: StateBgEventPulse | null;
  isKoukouSleeping: boolean;
  opsManifestUrl: string;
  opsSceneUrl: string;
  opsBgMode: OpsBackgroundMode;
  turnPhase: TurnPhase;
  isSleeping: boolean;
  opsSurfaceContext: 'chat-desktop-split' | 'chat-full' | 'panel';
  opsStageBounds: StateBackgroundStageBounds | null;
}

/**
 * Unified root full-screen scene stage with crossfade choreography during
 * Ops <-> Pet persona switches:
 * - Steady state: renders only the active persona scene (zero duplicate GPU layers)
 * - The incoming scene fades over the existing frame so there is no uncovered background.
 */
export function RootSceneStage({
  activeTheme,
  outgoingTheme,
  onSceneEntered,
  authed,
  petBgId,
  onMissingPetBackground,
  petStateBgMode,
  petTargetState,
  petEventPulse,
  isKoukouSleeping,
  opsManifestUrl,
  opsSceneUrl,
  opsBgMode,
  turnPhase,
  isSleeping,
  opsSurfaceContext,
  opsStageBounds,
}: RootSceneStageProps) {
  const isCrossfading = outgoingTheme !== null && outgoingTheme !== activeTheme;
  const customBgId = extractCustomBgUploadId(petBgId);
  const petMedia = useAuthenticatedMediaUrl(authed && customBgId ? `/api/uploads/${encodeURIComponent(customBgId)}` : null);
  const [previousLayouts, setPreviousLayouts] = useState<Partial<Record<AppTheme, {
    context: RootSceneStageProps['opsSurfaceContext'];
    bounds: StateBackgroundStageBounds | null;
  }>>>({});
  const activeLayout = previousLayouts[activeTheme];
  if (activeLayout?.context !== opsSurfaceContext || activeLayout.bounds !== opsStageBounds) {
    setPreviousLayouts({
      ...previousLayouts,
      [activeTheme]: { context: opsSurfaceContext, bounds: opsStageBounds },
    });
  }

  useEffect(() => {
    const sources = [
      opsBgMode === 'nook' ? opsSceneUrl : null,
      petMedia.url,
      petBgId === 'default' && petStateBgMode === 'animated' ? PET_STATE_BG_POSTER_URL : null,
    ];
    for (const src of sources) {
      if (!src) continue;
      const poster = new Image();
      poster.src = src;
      void poster.decode().catch(() => {});
    }
  }, [opsBgMode, opsSceneUrl, petBgId, petMedia.url, petStateBgMode]);

  const renderScene = (theme: AppTheme, isIncoming: boolean) => {
    const shouldBreathe = theme === 'pet' || opsBgMode === 'nook';
    const isActiveLayer = theme === activeTheme;
    const oldLayout = !isIncoming ? previousLayouts[theme] : undefined;
    const context = oldLayout?.context ?? opsSurfaceContext;
    const bounds = oldLayout ? oldLayout.bounds : opsStageBounds;
    const motionClass = isCrossfading
      ? isIncoming
        ? 'scene-crossfade-in'
        : 'scene-crossfade-out'
      : '';

    return (
      <div
        key={theme}
        data-theme={theme}
        data-scene-layer={theme}
        data-scene-phase={isSleeping ? 'sleeping' : turnPhase}
        onAnimationEnd={isIncoming && isCrossfading ? (event) => {
          if (event.target === event.currentTarget &&
              (event.animationName === 'scene-crossfade-in' || event.animationName === 'ui-fade-in')) {
            onSceneEntered?.();
          }
        } : undefined}
        data-scene-role={isCrossfading ? (isIncoming ? 'incoming' : 'outgoing') : 'steady'}
        className={`pointer-events-none absolute inset-0 overflow-hidden ${
          isCrossfading ? (theme === 'pet' ? 'scene-backdrop-pet' : 'scene-backdrop-ops') : ''
        } ${shouldBreathe ? 'ambient-scene-breathe' : ''} ${motionClass}`}
      >
        {theme === 'pet' ? (
          <PetBackgroundLayer
            bgId={petBgId}
            resolvedMedia={customBgId ? petMedia : undefined}
            isPetTheme
            isActiveSurface={authed && isActiveLayer}
            onMissingBackground={onMissingPetBackground}
            stateBgMode={petStateBgMode}
            turnPhase={turnPhase}
            isSleeping={isSleeping}
            targetState={petTargetState}
            eventPulse={petEventPulse}
            isKoukouSleeping={isKoukouSleeping}
            surfaceContext={context}
            stageBounds={context === 'chat-desktop-split' ? bounds : null}
          />
        ) : (
          <StateBackgroundPlayer
            manifestUrl={opsManifestUrl}
            sceneUrl={opsSceneUrl}
            mode={opsBgMode}
            presentation="full-frame-dark"
            turnPhase={turnPhase}
            isSleeping={isSleeping}
            enabled={opsBgMode !== 'off'}
            isActiveSurface={authed && isActiveLayer}
            surfaceContext={context}
            stageBounds={context === 'chat-desktop-split' ? bounds : null}
          />
        )}
        <AmbientSceneOverlay
          theme={theme}
          opsBgMode={opsBgMode}
          opsStageBounds={context === 'chat-desktop-split' ? bounds : null}
          opsSurfaceContext={context}
          isPetDefaultBg={petBgId === 'default' && petStateBgMode !== 'animated'}
        />
        {theme === 'ops' && (
          <div aria-hidden="true" data-ops-grain="true" className="ops-canvas-grain" />
        )}
      </div>
    );
  };

  return (
    <div
      aria-hidden="true"
      data-root-bg-theme={activeTheme}
      data-scene-crossfading={isCrossfading ? 'true' : undefined}
      className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
    >
      {isCrossfading && outgoingTheme ? renderScene(outgoingTheme, false) : null}
      {renderScene(activeTheme, true)}
    </div>
  );
}
