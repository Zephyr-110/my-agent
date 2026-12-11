export type TabKey = 'home' | 'pet' | 'console' | 'memory';
export type ConsoleSection = 'ops' | 'approvals' | 'vault' | 'skills' | 'backup' | 'settings';
export type SettingsSection = 'providers' | 'routes' | 'appearance' | 'security' | 'users';
export type PetSubTab = 'social' | 'reviews' | 'appearance';
export type OpsAnchor = 'health' | 'snapshots' | 'audit';
export type ParsedVaultSubTab = 'vault' | 'skills' | 'backup';

export interface ParsedDeepLink {
  tab: TabKey;
  consoleSection?: ConsoleSection;
  approvalId: string | null;
  /** True when `/approvals/:id` directly targets a foreground submission card with zero animation */
  instantApproval?: boolean;
  settingsSection?: SettingsSection;
  petSubTab?: PetSubTab;
  petDraftId?: string | null;
  vaultSubTab?: ParsedVaultSubTab;
  vaultFilePath?: string | null;
  opsAnchor?: OpsAnchor;
  sessionId?: string | null;
  /** When set, caller should replaceState to this canonical URL (e.g. legacy /vault/pet -> /pet) */
  redirectPath?: string;
}

const VALID_SETTINGS_SECTIONS = new Set<SettingsSection>([
  'providers',
  'routes',
  'appearance',
  'security',
  'users',
]);

const VALID_CONSOLE_SECTIONS = new Set<ConsoleSection>([
  'ops',
  'approvals',
  'vault',
  'skills',
  'backup',
  'settings',
]);

function parseSettingsSection(raw: string | null | undefined): SettingsSection | undefined {
  if (!raw) return undefined;
  return VALID_SETTINGS_SECTIONS.has(raw as SettingsSection)
    ? (raw as SettingsSection)
    : undefined;
}

function parseConsoleSection(raw: string | null | undefined): ConsoleSection | undefined {
  if (!raw) return undefined;
  return VALID_CONSOLE_SECTIONS.has(raw as ConsoleSection)
    ? (raw as ConsoleSection)
    : undefined;
}

function parsePetSubTab(raw: string | null | undefined): PetSubTab | undefined {
  if (!raw) return undefined;
  if (raw === 'social') return 'social';
  if (raw === 'reviews' || raw === 'drafts') return 'reviews';
  if (raw === 'appearance' || raw === 'background') return 'appearance';
  return undefined;
}

function parseOpsAnchor(raw: string | null | undefined): OpsAnchor | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/^#/, '');
  if (cleaned === 'health' || cleaned === 'snapshots' || cleaned === 'audit') {
    return cleaned;
  }
  return undefined;
}

export function parseDeepLink(
  rawPath = typeof window !== 'undefined'
    ? window.location.pathname + window.location.search + window.location.hash
    : '/'
): ParsedDeepLink {
  const [withoutHash = '/', hashPart = ''] = rawPath.split('#');
  const [rawPathname = '/', search = ''] = withoutHash.split('?');
  const pathname = rawPathname.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(search);

  // Foreground Memory Prose view: /memory
  if (pathname === '/memory' || pathname === '/memory/prose') {
    return { tab: 'memory', approvalId: null };
  }

  // Console direct route: /console, /console/:section
  if (pathname === '/console' || pathname.startsWith('/console/')) {
    const seg = pathname.slice('/console'.length).replace(/^\/+/, '').split('/')[0];
    const consoleSection =
      parseConsoleSection(seg) ?? parseConsoleSection(params.get('section')) ?? 'ops';
    const settingsSection = parseSettingsSection(params.get('settingsSection'));
    return {
      tab: 'console',
      consoleSection,
      approvalId: params.get('approval') || null,
      settingsSection,
      vaultSubTab:
        consoleSection === 'vault' || consoleSection === 'skills' || consoleSection === 'backup'
          ? consoleSection
          : undefined,
      vaultFilePath: params.get('file') || null,
      opsAnchor: parseOpsAnchor(hashPart) ?? parseOpsAnchor(params.get('anchor')),
    };
  }

  // Approvals: /approvals/:id -> direct foreground SubmissionCard on Home (skip motion!);
  // /approvals -> Console Approval History
  const aprMatch = pathname.match(/^\/approvals\/([^/]+)/);
  if (aprMatch) {
    return {
      tab: 'home',
      approvalId: decodeURIComponent(aprMatch[1]!),
      instantApproval: true,
    };
  }
  if (pathname === '/approvals') {
    return { tab: 'console', consoleSection: 'approvals', approvalId: null };
  }

  // Koukou entry route: /pet, /pet/:sub, /pet?tab=...&draft=...
  if (pathname === '/pet' || pathname.startsWith('/pet/')) {
    const seg = pathname.slice('/pet'.length).replace(/^\/+/, '').split('/')[0];
    const petSubTab =
      parsePetSubTab(seg) ??
      parsePetSubTab(params.get('tab')) ??
      parsePetSubTab(params.get('section')) ??
      'social';
    const petDraftId = params.get('draft') || null;
    return { tab: 'pet', approvalId: null, petSubTab, petDraftId };
  }

  // Vault / Skills / Backup routes -> Console Screen (legacy /vault/pet still redirects to /pet)
  if (pathname === '/vault' || pathname.startsWith('/vault/')) {
    const seg = pathname.slice('/vault'.length).replace(/^\/+/, '').split('/')[0];
    const queryTab =
      params.get('tab') ?? params.get('sub') ?? params.get('subTab') ?? params.get('section');

    if (seg === 'pet' || queryTab === 'pet') {
      return {
        tab: 'pet',
        approvalId: null,
        petSubTab: 'social',
        redirectPath: '/pet',
      };
    }

    const rawSub = seg || queryTab;
    const vaultSubTab: ParsedVaultSubTab =
      rawSub === 'skills' ? 'skills' : rawSub === 'backup' ? 'backup' : 'vault';
    const vaultFilePath = params.get('file') || null;
    return {
      tab: 'console',
      consoleSection: vaultSubTab,
      approvalId: null,
      vaultSubTab,
      vaultFilePath,
    };
  }

  // Ops Health routes -> Console Screen (ops section)
  if (pathname === '/ops' || pathname.startsWith('/ops/')) {
    const seg = pathname.slice('/ops'.length).replace(/^\/+/, '').split('/')[0];
    const opsAnchor =
      parseOpsAnchor(hashPart) ?? parseOpsAnchor(params.get('anchor')) ?? parseOpsAnchor(seg);
    return { tab: 'console', consoleSection: 'ops', approvalId: null, opsAnchor };
  }

  // Settings routes -> Console Screen (settings section; preserves /settings/:section deep links)
  if (pathname === '/settings' || pathname.startsWith('/settings/')) {
    const seg = pathname.slice('/settings'.length).replace(/^\/+/, '').split('/')[0];
    const settingsSection = parseSettingsSection(seg) ?? parseSettingsSection(params.get('section'));
    return {
      tab: 'console',
      consoleSection: 'settings',
      approvalId: null,
      settingsSection,
    };
  }

  // Home Chat: /, /chat, /chat/:sessionId, /chat?session=:id
  if (pathname === '/chat' || pathname.startsWith('/chat/')) {
    const seg = pathname.slice('/chat'.length).replace(/^\/+/, '').split('/')[0];
    const sessionId = seg ? decodeURIComponent(seg) : params.get('session') || null;
    return { tab: 'home', approvalId: null, sessionId };
  }

  const rootSessionId = params.get('session') || null;
  return { tab: 'home', approvalId: null, sessionId: rootSessionId };
}

export function buildCanonicalPath(input: {
  tab: TabKey;
  consoleSection?: ConsoleSection;
  approvalId?: string | null;
  settingsSection?: SettingsSection;
  petSubTab?: PetSubTab;
  vaultSubTab?: ParsedVaultSubTab;
}): string {
  switch (input.tab) {
    case 'home':
      return input.approvalId
        ? `/approvals/${encodeURIComponent(input.approvalId)}`
        : '/';
    case 'pet':
      return input.petSubTab && input.petSubTab !== 'social'
        ? `/pet?tab=${input.petSubTab}`
        : '/pet';
    case 'memory':
      return '/memory';
    case 'console': {
      const sec = input.consoleSection ?? 'ops';
      if (sec === 'approvals') return '/approvals';
      if (sec === 'settings') {
        return input.settingsSection && input.settingsSection !== 'providers'
          ? `/settings?section=${input.settingsSection}`
          : '/settings';
      }
      if (sec === 'vault' || sec === 'skills' || sec === 'backup') {
        return sec === 'vault' ? '/vault' : `/vault?tab=${sec}`;
      }
      return '/ops';
    }
  }
}

export function syncBrowserPath(nextPath: string, mode: 'replace' | 'push' = 'replace'): void {
  if (typeof window === 'undefined') return;
  if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return;
  const current = window.location.pathname + window.location.search + window.location.hash;
  if (current === nextPath) return;
  try {
    if (mode === 'push') {
      window.history.pushState(null, '', nextPath);
    } else {
      window.history.replaceState(null, '', nextPath);
    }
  } catch {
    // Ignore history restrictions in embedded WebViews
  }
}
