import {
  Activity,
  Archive,
  BookOpen,
  History,
  Monitor,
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
import { ApprovalsView } from '../ApprovalsView';
import { OpsView } from '../OpsView';
import { SegmentedTabs, type SegmentedTabItem } from '../PageHeader';
import { SettingsView } from '../SettingsView';
import { VaultPetView } from '../VaultPetView';

interface ConsoleScreenViewProps {
  isActive: boolean;
  section: ConsoleSection;
  onSectionChange: (section: ConsoleSection) => void;
  activeTheme: AppTheme;
  subscribeWs: WsSubscribeFn;
  sendWs: (msg: WsClientMessage) => void;
  // OpsView props
  opsFocusAnchor: OpsAnchor | null;
  opsFocusAnchorNonce: number;
  draftReviewSignal: number;
  backupSignal: number;
  onJumpPetReviews: () => void;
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
  section,
  onSectionChange,
  activeTheme,
  subscribeWs,
  sendWs,
  opsFocusAnchor,
  opsFocusAnchorNonce,
  draftReviewSignal,
  backupSignal,
  onJumpPetReviews,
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
}: ConsoleScreenViewProps) {
  const isVaultSection = section === 'vault' || section === 'skills' || section === 'backup';

  return (
    <div
      data-console-screen="true"
      data-console-section={section}
      className="h-full flex flex-col min-w-0 min-h-0 overflow-hidden"
    >
      {/* Compact Console Section Switcher Bar */}
      <div className="shrink-0 px-3 md:px-6 py-2.5 border-b border-[var(--border)] bg-[var(--bg-bar)] backdrop-blur-sm flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 shrink-0">
          <span className="h-7 w-7 rounded-[var(--radius-control)] bg-[var(--bg-surface)] border border-[var(--border)] text-[var(--primary)] inline-flex items-center justify-center shrink-0">
            <Monitor className="h-3.5 w-3.5" />
          </span>
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span className="text-xs font-semibold text-[var(--text-primary)] whitespace-nowrap">
              后台屏幕
            </span>
            <span className="ops-display-kicker text-[10px] font-mono text-[var(--text-muted)] hidden sm:inline">
              CONSOLE
            </span>
          </div>
        </div>

        <div className="min-w-0 max-w-full">
          <SegmentedTabs
            size="sm"
            activeKey={section}
            onChange={onSectionChange}
            items={CONSOLE_TABS}
          />
        </div>
      </div>

      {/* Housed Existing Views (mounted verbatim without modifying internals) */}
      <div className="flex-1 min-w-0 min-h-0 overflow-hidden relative">
        {section === 'ops' && (
          <div data-ops-short-scrim="true" className="h-full min-w-0 overflow-hidden">
            <OpsView
              isActive={isActive && section === 'ops'}
              focusAnchor={opsFocusAnchor}
              focusAnchorNonce={opsFocusAnchorNonce}
              subscribeWs={subscribeWs}
              sendWs={sendWs}
              draftReviewSignal={draftReviewSignal}
              backupSignal={backupSignal}
              onJumpApprovals={() => onSectionChange('approvals')}
              onJumpPetReviews={onJumpPetReviews}
              onJumpVaultBackup={() => onSectionChange('backup')}
            />
          </div>
        )}

        {section === 'approvals' && (
          <div className="h-full min-w-0 overflow-hidden">
            <ApprovalsView
              activeTheme={activeTheme}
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
          <div data-ops-short-scrim="true" className="h-full min-w-0 overflow-hidden">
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
              isPetTheme={false}
            />
          </div>
        )}
      </div>
    </div>
  );
}
