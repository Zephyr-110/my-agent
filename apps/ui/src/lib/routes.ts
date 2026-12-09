export type TabKey = 'chat' | 'pet' | 'approvals' | 'vault' | 'ops' | 'settings';
export type SettingsSection = 'providers' | 'routes' | 'appearance' | 'security';
export type PetSubTab = 'social' | 'reviews' | 'appearance';
export type OpsAnchor = 'health' | 'snapshots' | 'audit';
export type ParsedVaultSubTab = 'vault' | 'skills' | 'backup';

export interface ParsedDeepLink {
  tab: TabKey;
  approvalId: string | null;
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
]);

function parseSettingsSection(raw: string | null | undefined): SettingsSection | undefined {
  if (!raw) return undefined;
  return VALID_SETTINGS_SECTIONS.has(raw as SettingsSection)
    ? (raw as SettingsSection)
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

  // Approvals: /approvals and /approvals/:id
  const aprMatch = pathname.match(/^\/approvals\/([^/]+)/);
  if (aprMatch) {
    return { tab: 'approvals', approvalId: decodeURIComponent(aprMatch[1]!) };
  }
  if (pathname === '/approvals') {
    return { tab: 'approvals', approvalId: null };
  }

  // Pet top-level route: /pet, /pet/:sub, /pet?tab=...&draft=...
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

  // Legacy Vault -> Pet deep link redirect: /vault/pet*, /vault?tab=pet, /vault?sub=pet, /vault?subTab=pet, /vault?section=pet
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
    const vaultSubTab: ParsedVaultSubTab | undefined =
      rawSub === 'skills'
        ? 'skills'
        : rawSub === 'backup'
          ? 'backup'
          : rawSub === 'vault' || rawSub === 'files'
            ? 'vault'
            : undefined;
    const vaultFilePath = params.get('file') || null;
    return { tab: 'vault', approvalId: null, vaultSubTab, vaultFilePath };
  }

  // Ops: /ops, /ops#health|snapshots|audit, /ops?anchor=...
  if (pathname === '/ops' || pathname.startsWith('/ops/')) {
    const seg = pathname.slice('/ops'.length).replace(/^\/+/, '').split('/')[0];
    const opsAnchor =
      parseOpsAnchor(hashPart) ?? parseOpsAnchor(params.get('anchor')) ?? parseOpsAnchor(seg);
    return { tab: 'ops', approvalId: null, opsAnchor };
  }

  // Settings: /settings, /settings/:section, /settings?section=:section
  if (pathname === '/settings' || pathname.startsWith('/settings/')) {
    const seg = pathname.slice('/settings'.length).replace(/^\/+/, '').split('/')[0];
    const settingsSection = parseSettingsSection(seg) ?? parseSettingsSection(params.get('section'));
    return { tab: 'settings', approvalId: null, settingsSection };
  }

  // Chat: /, /chat, /chat/:sessionId, /chat?session=:id
  if (pathname === '/chat' || pathname.startsWith('/chat/')) {
    const seg = pathname.slice('/chat'.length).replace(/^\/+/, '').split('/')[0];
    const sessionId = seg ? decodeURIComponent(seg) : params.get('session') || null;
    return { tab: 'chat', approvalId: null, sessionId };
  }

  const rootSessionId = params.get('session') || null;
  return { tab: 'chat', approvalId: null, sessionId: rootSessionId };
}

export function buildCanonicalPath(input: {
  tab: TabKey;
  approvalId?: string | null;
  settingsSection?: SettingsSection;
  petSubTab?: PetSubTab;
  vaultSubTab?: ParsedVaultSubTab;
}): string {
  switch (input.tab) {
    case 'chat':
      return '/';
    case 'pet':
      return input.petSubTab && input.petSubTab !== 'social'
        ? `/pet?tab=${input.petSubTab}`
        : '/pet';
    case 'approvals':
      return input.approvalId
        ? `/approvals/${encodeURIComponent(input.approvalId)}`
        : '/approvals';
    case 'vault':
      return input.vaultSubTab && input.vaultSubTab !== 'vault'
        ? `/vault?tab=${input.vaultSubTab}`
        : '/vault';
    case 'ops':
      return '/ops';
    case 'settings':
      return input.settingsSection && input.settingsSection !== 'providers'
        ? `/settings?section=${input.settingsSection}`
        : '/settings';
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
