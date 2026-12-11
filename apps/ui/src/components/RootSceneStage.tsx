import type { OpsBackgroundMode } from '../lib/opsStateBackground';
import type { PetBackgroundId } from '../lib/petBackgrounds';
import type { PetStateBackgroundMode } from '../lib/petStateBackground';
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
  switchSeq: number;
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
 * Unified root full-screen scene stage with 300ms crossfade choreography during
 * Ops <-> Pet persona switches:
 * - Steady state: renders only the active persona scene (zero duplicate GPU layers)
 * - Switching window (300ms): mounts outgoing scene fading out (1 -> 0) underneath
 *   incoming scene fading in (0 -> 1) so Ops dark room <-> Pet cream never hard-cuts.
 */
export function RootSceneStage({
  activeTheme,
  outgoingTheme,
  switchSeq,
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

  const renderScene = (theme: AppTheme, isIncoming: boolean) => {
    const shouldBreathe = theme === 'pet' || opsBgMode === 'nook';
    const isActiveLayer = theme === activeTheme;
    const motionClass = isCrossfading
      ? isIncoming
        ? 'scene-crossfade-in'
        : 'scene-crossfade-out'
      : '';

    return (
      <div
        key={`${theme}-${isCrossfading ? switchSeq : 'steady'}`}
        data-scene-layer={theme}
        data-scene-role={isCrossfading ? (isIncoming ? 'incoming' : 'outgoing') : 'steady'}
        className={`pointer-events-none absolute inset-0 overflow-hidden ${
          isCrossfading ? (theme === 'pet' ? 'scene-backdrop-pet' : 'scene-backdrop-ops') : ''
        } ${shouldBreathe ? 'ambient-scene-breathe' : ''} ${motionClass}`}
      >
        {theme === 'pet' ? (
          <PetBackgroundLayer
            bgId={petBgId}
            isPetTheme
            isActiveSurface={authed && isActiveLayer}
            onMissingBackground={onMissingPetBackground}
            stateBgMode={petStateBgMode}
            turnPhase={turnPhase}
            isSleeping={isSleeping}
            targetState={petTargetState}
            eventPulse={petEventPulse}
            isKoukouSleeping={isKoukouSleeping}
            surfaceContext={opsSurfaceContext}
            stageBounds={opsSurfaceContext === 'chat-desktop-split' ? opsStageBounds : null}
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
            surfaceContext={opsSurfaceContext}
            stageBounds={opsSurfaceContext === 'chat-desktop-split' ? opsStageBounds : null}
          />
        )}
        <AmbientSceneOverlay
          theme={theme}
          opsBgMode={opsBgMode}
          opsStageBounds={opsSurfaceContext === 'chat-desktop-split' ? opsStageBounds : null}
          opsSurfaceContext={opsSurfaceContext}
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
