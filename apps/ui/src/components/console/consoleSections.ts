import type { ConsoleSection } from '../../lib/routes';

export const loadApprovals = () => import('../ApprovalsView').then((m) => ({ default: m.ApprovalsView }));
export const loadOps = () => import('../OpsView').then((m) => ({ default: m.OpsView }));
export const loadSettings = () => import('../SettingsView').then((m) => ({ default: m.SettingsView }));
export const loadVault = () => import('../VaultPetView').then((m) => ({ default: m.VaultPetView }));

export function preloadConsoleSection(section: ConsoleSection) {
  const load = section === 'ops' ? loadOps
    : section === 'approvals' ? loadApprovals
      : section === 'settings' ? loadSettings
        : loadVault;
  void load().catch(() => {});
}
