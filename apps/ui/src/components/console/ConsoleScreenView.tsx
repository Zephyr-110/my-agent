import { lazy, Suspense, useLayoutEffect, useRef } from 'react';
import { CONTROL_MS } from '../../lib/motionTimings';
import {
  Activity,
  Archive,
  ArrowLeft,
  BookOpen,
  History,
  Puzzle,
  Sliders,
} from 'lucide-react';
import type { WsClientMessage } from '@my-agent/shared';
import type { OpsBackgroundMode } from '../../lib/opsStateBackground';
import type { PetBackgroundId } from '../../lib/petBackgrounds';
import type { DefaultPersonaMode, PetStateBackgroundMode } from '../../lib/petStateBackground';
import type {
  ConsoleSection,
  OpsAnchor,
  SettingsSection,
} from '../../lib/routes';
import type { AppTheme } from '../../lib/theme';
import type { WsSubscribeFn } from '../../lib/ws';
import { SegmentedTabs, type SegmentedTabItem } from '../PageHeader';
import { loadApprovals, loadOps, loadSettings, loadVault } from './consoleSections';

const ApprovalsView = lazy(loadApprovals);
const OpsView = lazy(loadOps);
const SettingsView = lazy(loadSettings);
const VaultPetView = lazy(loadVault);

interface ConsoleScreenViewProps {
  isActive: boolean;
  skipMotion: boolean;
  section: ConsoleSection;
  onSectionChange: (section: ConsoleSection) => void;
  onBack: () => void;
  activeTheme: AppTheme;
  subscribeWs: WsSubscribeFn;
  sendWs: (msg: WsClientMessage) => void;
  // OpsView props
  opsFocusAnchor: OpsAnchor | null;
  opsFocusAnchorNonce: number;
  backupSignal: number;
  // ApprovalsView props
  approvalSignal: number;
  historyApprovalId: string | null;
  onApprovalsChanged: () => void;
  // VaultPetView props
  vaultFocusFilePath: string | null;
  vaultFocusFileNonce: number;
  onBackupChanged: () => void;
  // SettingsView props
  settingsSection: SettingsSection;
  onSettingsSectionChange: (section: SettingsSection) => void;
  petBgId: PetBackgroundId;
  onPetBgChange: (nextId: PetBackgroundId) => void;
  onMissingPetBg: (missingId: PetBackgroundId) => void;
  opsBgMode: OpsBackgroundMode;
  onOpsBgModeChange: (nextMode: OpsBackgroundMode) => void;
  defaultPersona: DefaultPersonaMode;
  onDefaultPersonaChange: (nextMode: DefaultPersonaMode) => void;
  petStateBgMode: PetStateBackgroundMode;
  onPetStateBgModeChange: (nextMode: PetStateBackgroundMode) => void;
  consoleCardBlur: boolean;
  onConsoleCardBlurChange: (enabled: boolean) => void;
}

const CONSOLE_TABS: Array<SegmentedTabItem<ConsoleSection>> = [
  { key: 'ops', label: '体检', icon: <Activity className="h-3.5 w-3.5" /> },
  { key: 'approvals', label: '审批历史', icon: <History className="h-3.5 w-3.5" /> },
  { key: 'vault', label: '原始记忆', icon: <BookOpen className="h-3.5 w-3.5" /> },
  { key: 'skills', label: '技能', icon: <Puzzle className="h-3.5 w-3.5" /> },
  { key: 'backup', label: '备份', icon: <Archive className="h-3.5 w-3.5" /> },
  { key: 'settings', label: '设置', icon: <Sliders className="h-3.5 w-3.5" /> },
];

/**
 * Kuku's Console Screen (`后台`):
 * Houses existing admin/system panels verbatim without modifying their internals:
 * - Host Health (`OpsView`)
 * - Approval History (`ApprovalsView`)
 * - Raw Vault Files / Skills / Backup (`VaultPetView`)
 * - Models & System Settings (`SettingsView`)
 */
export function ConsoleScreenView({
  isActive,
  skipMotion,
  section,
  onSectionChange,
  onBack,
  activeTheme,
  subscribeWs,
  sendWs,
  opsFocusAnchor,
  opsFocusAnchorNonce,
  backupSignal,
  approvalSignal,
  historyApprovalId,
  onApprovalsChanged,
  vaultFocusFilePath,
  vaultFocusFileNonce,
  onBackupChanged,
  settingsSection,
  onSettingsSectionChange,
  petBgId,
  onPetBgChange,
  onMissingPetBg,
  opsBgMode,
  onOpsBgModeChange,
  defaultPersona,
  onDefaultPersonaChange,
  petStateBgMode,
  onPetStateBgModeChange,
  consoleCardBlur,
  onConsoleCardBlurChange,
}: ConsoleScreenViewProps) {
  const body = useRef<HTMLDivElement>(null);
  const page = section === 'settings' ? settingsSection : section;
  const previousPage = useRef(page);
  useLayoutEffect(() => {
    const changed = previousPage.current !== page;
    previousPage.current = page;
    if (!changed || !isActive || skipMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Preserve the vault and settings subtrees, focus and scroll position.
    const animation = body.current?.animate(
      [{ opacity: 0.48, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
      { duration: CONTROL_MS, easing: 'ease-out' }
    );
    return () => animation?.cancel();
  }, [isActive, page, skipMotion]);
  const isVaultSection = section === 'vault' || section === 'skills' || section === 'backup';

  return (
    <div
      data-console-screen="true"
      data-console-section={section}
      data-console-card-blur={consoleCardBlur ? 'on' : 'off'}
      className="h-full flex flex-col min-w-0 min-h-0 overflow-hidden"
    >
      {/* Compact Console Section Switcher Bar */}
      <div className="shrink-0 px-3 md:px-6 py-3 border-b border-[var(--border)] bg-[var(--bg-reading-scrim)] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 shrink-0">
          <button
            type="button"
            data-console-back="true"
            onClick={onBack}
            className="btn-primary hidden md:inline-flex h-9 px-4 text-sm items-center gap-2 cursor-pointer shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>回家</span>
          </button>
          <div className="flex items-baseline gap-2 min-w-0">
            <span className="text-sm font-medium text-[var(--text-primary)] whitespace-nowrap">
              后台屏幕
            </span>
            <span className="ops-display-kicker text-xs text-[var(--text-muted)] hidden sm:inline">
              CONSOLE
            </span>
          </div>
        </div>

        <nav aria-label="后台栏目" className="min-w-0 max-w-full">
          <SegmentedTabs
            size="sm"
            activeKey={section}
            onChange={onSectionChange}
            items={CONSOLE_TABS}
          />
        </nav>
      </div>

      {/* Housed Existing Views (mounted verbatim without modifying internals) */}
      <div ref={body} className="flex-1 min-w-0 min-h-0 overflow-hidden relative bg-[var(--bg-reading-scrim)]">
        <Suspense fallback={<p role="status" className="px-4 py-5 text-sm text-[var(--text-secondary)]">正在加载后台…</p>}>
        {section === 'ops' && (
          <div className="h-full min-w-0 overflow-hidden">
            <OpsView
              isActive={isActive && section === 'ops'}
              focusAnchor={opsFocusAnchor}
              focusAnchorNonce={opsFocusAnchorNonce}
              subscribeWs={subscribeWs}
              sendWs={sendWs}
              backupSignal={backupSignal}
              onJumpApprovals={() => onSectionChange('approvals')}
              onJumpVaultBackup={() => onSectionChange('backup')}
            />
          </div>
        )}

        {section === 'approvals' && (
          <div className="h-full min-w-0 overflow-hidden">
            <ApprovalsView
              activeTheme={activeTheme}
              skipMotion={skipMotion}
              refreshSignal={approvalSignal}
              focusApprovalId={historyApprovalId}
              onChanged={onApprovalsChanged}
            />
          </div>
        )}

        {isVaultSection && (
          <div className="h-full min-w-0 overflow-hidden">
            <VaultPetView
              activeTheme={activeTheme}
              isActive={isActive && isVaultSection}
              activeSubTab={section}
              onSubTabChange={(sub) => onSectionChange(sub)}
              focusFilePath={vaultFocusFilePath}
              focusFileNonce={vaultFocusFileNonce}
              onBackupChanged={onBackupChanged}
            />
          </div>
        )}

        {section === 'settings' && (
          <div className="h-full min-w-0 overflow-hidden">
            <SettingsView
              isActive={isActive && section === 'settings'}
              activeSection={settingsSection}
              onSectionChange={onSettingsSectionChange}
              petBgId={petBgId}
              onPetBgChange={onPetBgChange}
              onMissingPetBg={onMissingPetBg}
              opsBgMode={opsBgMode}
              onOpsBgModeChange={onOpsBgModeChange}
              defaultPersona={defaultPersona}
              onDefaultPersonaChange={onDefaultPersonaChange}
              petStateBgMode={petStateBgMode}
              onPetStateBgModeChange={onPetStateBgModeChange}
              consoleCardBlur={consoleCardBlur}
              onConsoleCardBlurChange={onConsoleCardBlurChange}
              isPetTheme={false}
            />
          </div>
        )}
        </Suspense>
      </div>
    </div>
  );
}
