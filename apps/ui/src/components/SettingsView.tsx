import { CheckForUpdates } from './settings/AppUpdates';
import { platform } from '../platform/index.ts';
import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Fingerprint,
  ImagePlus,
  KeyRound,
  Laptop,
  Loader2,
  Moon,
  Palette,
  Plug,
  Route,
  Save,
  Smartphone,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  LlmProtocol,
  LlmProviderPublicDto,
  LlmRole,
  LlmRoleRouteDto,
  UploadDto,
  VisionMode,
} from '@my-agent/shared';
import { api, type AuthSessionMeta, type PasskeyCredentialMeta } from '../lib/api';
import { useAuthenticatedMediaUrl } from '../lib/authMedia';
import { formatDateZh } from '../lib/formatDisplay';
import {
  getOpsBackgroundOption,
  OPS_BACKGROUND_OPTIONS,
  OPS_STATE_BG_SCENE_URL,
  type OpsBackgroundMode,
} from '../lib/opsStateBackground';
import {
  extractCustomBgUploadId,
  getPetBackgroundPreset,
  makeCustomPetBackgroundId,
  PET_BACKGROUNDS,
  type PetBackgroundId,
} from '../lib/petBackgrounds';
import {
  formatFileSize,
  PET_BACKGROUND_UPLOAD_ACCEPT,
  UI_UPLOAD_MAX_CUSTOM_BACKGROUNDS,
  validateClientBackgroundFile,
} from '../lib/uploadValidation';
import type { SettingsSection } from '../lib/routes';
import { isPasskeySupported, registerPasskey } from '../lib/webauthn';
import type { DefaultPersonaMode, PetStateBackgroundMode } from '../lib/petStateBackground';
import { LoadError } from './LoadError';
import { DefaultPersonaCard } from './settings/DefaultPersonaCard';
import { UserManagement } from './settings/UserManagement';
import { PageHeader, SegmentedTabs } from './PageHeader';
import { ErrorDetails } from './ErrorDetails';
import { ConfirmProviderSave } from './settings/ConfirmProviderSave';
import { PetBackgroundLayer } from './PetBackgroundLayer';

export type { SettingsSection };

interface SettingsViewProps {
  isActive?: boolean;
  activeSection?: SettingsSection;
  onSectionChange?: (section: SettingsSection) => void;
  petBgId?: PetBackgroundId;
  onPetBgChange?: (id: PetBackgroundId) => void;
  onMissingPetBg?: (missingBgId: PetBackgroundId) => void;
  opsBgMode?: OpsBackgroundMode;
  onOpsBgModeChange?: (mode: OpsBackgroundMode) => void;
  defaultPersona?: DefaultPersonaMode;
  onDefaultPersonaChange?: (mode: DefaultPersonaMode) => void;
  petStateBgMode?: PetStateBackgroundMode;
  onPetStateBgModeChange?: (mode: PetStateBackgroundMode) => void;
  consoleCardBlur?: boolean;
  onConsoleCardBlurChange?: (enabled: boolean) => void;
  isPetTheme?: boolean;
}

function CustomBackgroundThumb({
  item,
  active,
  deleting,
  onSelect,
  onDelete,
}: {
  item: UploadDto;
  active: boolean;
  deleting: boolean;
  onSelect: () => void;
  onDelete: () => void;
}) {
  const media = useAuthenticatedMediaUrl(item.url);

  return (
    <div
      className={`rounded-[var(--radius-card)] border p-3 flex flex-col gap-2 ${
        active
          ? 'border-[var(--primary)] ring-2 ring-[var(--primary)]/25 bg-[var(--bg-card)]'
          : 'border-[var(--border)] hover:border-[var(--border-strong)] bg-[var(--bg-soft)]'
      }`}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={active}
        className="btn-tactile relative h-20 w-full rounded-[var(--radius-control)] border border-[#E8DDD0] overflow-hidden bg-[#faf6f0] cursor-pointer block text-left"
      >
        {media.url ? (
          <img
            src={media.url}
            alt={item.name}
            loading="lazy"
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <div className="skeleton absolute inset-0" aria-label="正在加载背景预览" role="status" />
        )}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{ backgroundColor: 'rgba(250, 246, 240, 0.48)' }}
        />
        <div className="relative z-10 h-full p-2 flex flex-col justify-between pointer-events-none">
          <div className="self-end h-3.5 w-16 rounded-full bg-[var(--bg-user-bubble)]" />
          <div className="self-start h-5 w-24 rounded-[var(--radius-card)] bg-white/95 border border-[#E8DDD0] shadow-xs" />
        </div>
        {item.is_animated && (
          <span className="absolute top-1.5 left-1.5 z-20 px-2 py-1 rounded-[var(--radius-pill)] bg-[#241B15]/80 text-white text-xs font-mono font-medium">
            动图
          </span>
        )}
        {active && (
          <span className="absolute top-1.5 right-1.5 z-20 h-5 w-5 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] flex items-center justify-center shadow-sm">
            <Check className="h-3 w-3" />
          </span>
        )}
      </button>

      <div className="flex items-center justify-between gap-2 min-w-0 px-1">
        <div className="min-w-0">
          <div className="text-sm font-medium text-[var(--text-primary)] truncate">{item.name}</div>
          <div className="text-xs font-mono text-[var(--text-muted)] tabular-nums">
            {formatFileSize(item.size_bytes)}
          </div>
        </div>
        <button
          type="button"
          disabled={deleting}
          onClick={onDelete}
          aria-label={`删除背景 ${item.name}`}
          title="删除此背景"
          className="btn-icon h-10 w-10 md:h-8 md:w-8 text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:bg-[var(--neutral-bg)] cursor-pointer shrink-0"
        >
          {deleting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Trash2 className="h-3.5 w-3.5" />
          )}
        </button>
      </div>
    </div>
  );
}

const ROLES: Array<{
  role: LlmRole;
  title: string;
  desc: string;
  icon: typeof Cpu;
}> = [
  {
    role: 'main_ops',
    title: '主对话与运维排障',
    desc: '日常聊天、复杂问题规划与服务器排障主力模型',
    icon: Cpu,
  },
  {
    role: 'fast_worker',
    title: '后台分身与轻量任务',
    desc: '巡检告警分析与后台异步子任务，建议选响应快的模型',
    icon: Zap,
  },
  {
    role: 'memory_dream',
    title: '夜间记忆整理',
    desc: '会话压缩、索引提炼与每日工作切片整理',
    icon: Moon,
  },
  {
    role: 'pet_social',
    title: '抠抠日常与评论回复',
    desc: '抠抠的陪伴聊天',
    icon: Sparkles,
  },
];

const PROVIDER_PRESETS: Array<{
  label: string;
  id: string;
  protocol: LlmProtocol;
  baseURL: string;
}> = [
  {
    label: 'DeepSeek',
    id: 'deepseek',
    protocol: 'openai-compatible',
    baseURL: 'https://api.deepseek.com/v1',
  },
  {
    label: 'OpenAI 官方',
    id: 'openai',
    protocol: 'openai',
    baseURL: 'https://api.openai.com/v1',
  },
  {
    label: 'Anthropic',
    id: 'anthropic',
    protocol: 'anthropic',
    baseURL: 'https://api.anthropic.com',
  },
  {
    label: 'Google Gemini',
    id: 'google',
    protocol: 'google',
    baseURL: '',
  },
  {
    label: '自定义中转站',
    id: 'custom_relay',
    protocol: 'openai-compatible',
    baseURL: '',
  },
];

const OFFICIAL_HOSTS = new Set([
  'api.openai.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
]);

function isThirdPartyBaseUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const host = new URL(trimmed).hostname.toLowerCase();
    return Boolean(host) && !OFFICIAL_HOSTS.has(host);
  } catch {
    return !trimmed.includes('api.openai.com');
  }
}

function parseDeviceLabel(raw: string): {
  title: string;
  isMobile: boolean;
  hasRawUa: boolean;
} {
  const ua = raw || '';
  const isMobile = /Android|iPhone|iPad|Mobile/i.test(ua);

  let browser = '客户端';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome/i.test(ua)) browser = 'Safari';
  else if (/curl/i.test(ua)) browser = '命令行客户端';

  let osName = '';
  if (/Windows/i.test(ua)) osName = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) osName = 'macOS';
  else if (/Android/i.test(ua)) osName = 'Android';
  else if (/iPhone|iPad|iOS/i.test(ua)) osName = 'iOS';
  else if (/Linux/i.test(ua)) osName = 'Linux';

  if (osName) {
    return { title: `${browser} · ${osName}`, isMobile, hasRawUa: ua.length > 24 };
  }
  return {
    title: ua.length > 28 ? `${browser} · 网页端` : ua || '未知设备',
    isMobile,
    hasRawUa: ua.length > 24,
  };
}

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚活跃';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前活跃`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前活跃`;
  return `最后活跃 ${formatDateZh(ts)}`;
}

export function SettingsView({
  isActive = true,
  activeSection,
  onSectionChange,
  petBgId = 'default',
  onPetBgChange,
  onMissingPetBg,
  opsBgMode = 'nook',
  onOpsBgModeChange,
  defaultPersona = 'main',
  onDefaultPersonaChange,
  petStateBgMode = 'animated',
  onPetStateBgModeChange,
  consoleCardBlur = true,
  onConsoleCardBlurChange,
  isPetTheme = true,
}: SettingsViewProps) {
  const [internalSection, setInternalSection] = useState<SettingsSection>(
    activeSection ?? 'providers'
  );
  const section = activeSection ?? internalSection;
  const setSection = (next: SettingsSection) => {
    setInternalSection(next);
    onSectionChange?.(next);
  };

  const [providers, setProviders] = useState<LlmProviderPublicDto[]>([]);
  const [routes, setRoutes] = useState<LlmRoleRouteDto[]>([]);
  const [passkeys, setPasskeys] = useState<PasskeyCredentialMeta[]>([]);
  const [authSessions, setAuthSessions] = useState<AuthSessionMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [modelsFailed, setModelsFailed] = useState(false);
  const [securityFailed, setSecurityFailed] = useState(false);
  const [passkeyLabel, setPasskeyLabel] = useState('本机 Passkey');
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string; raw?: string } | null>(null);

  const [provId, setProvId] = useState('');
  const [presetId, setPresetId] = useState<string | null>(null);
  const [protocol, setProtocol] = useState<LlmProtocol | ''>('');
  const [baseURL, setBaseURL] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [autoProtocolHint, setAutoProtocolHint] = useState(false);
  const [showAdvancedHelp, setShowAdvancedHelp] = useState(false);
  const [savingProvider, setSavingProvider] = useState(false);
  const [confirmProvider, setConfirmProvider] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [testResult, setTestResult] = useState<{ reachable: boolean; message: string } | null>(
    null
  );

  const [savingRoutes, setSavingRoutes] = useState(false);
  const [routeDrafts, setRouteDrafts] = useState<
    Record<
      LlmRole,
      {
        providerId: string;
        modelId: string;
        fallbackProviderId: string;
        fallbackModelId: string;
        temperature: string;
        maxTokens: string;
        promptCache: boolean;
        visionMode: VisionMode;
      }
    >
  >({
    main_ops: {
      providerId: '',
      modelId: '',
      fallbackProviderId: '',
      fallbackModelId: '',
      temperature: '0.2',
      maxTokens: '4096',
      promptCache: false,
      visionMode: 'auto',
    },
    fast_worker: {
      providerId: '',
      modelId: '',
      fallbackProviderId: '',
      fallbackModelId: '',
      temperature: '0.2',
      maxTokens: '2048',
      promptCache: false,
      visionMode: 'auto',
    },
    memory_dream: {
      providerId: '',
      modelId: '',
      fallbackProviderId: '',
      fallbackModelId: '',
      temperature: '0.1',
      maxTokens: '4096',
      promptCache: false,
      visionMode: 'auto',
    },
    pet_social: {
      providerId: '',
      modelId: '',
      fallbackProviderId: '',
      fallbackModelId: '',
      temperature: '0.85',
      maxTokens: '1024',
      promptCache: false,
      visionMode: 'auto',
    },
  });

  // Security confirmations & UA expansion
  const [expandedUaIds, setExpandedUaIds] = useState<Record<string, boolean>>({});
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [confirmPasskeyId, setConfirmPasskeyId] = useState<string | null>(null);

  // Custom pet background gallery (up to 8 images/GIFs synced via /api/uploads)
  const [customBgs, setCustomBgs] = useState<UploadDto[]>([]);
  const [uploadingBg, setUploadingBg] = useState(false);
  const [uploadBgProgress, setUploadBgProgress] = useState(0);
  const [deletingBgId, setDeletingBgId] = useState<string | null>(null);
  const [bgError, setBgError] = useState<string | null>(null);
  const bgFileInputRef = useRef<HTMLInputElement>(null);

  const applyModelData = (data: {
    providers: LlmProviderPublicDto[];
    routes: LlmRoleRouteDto[];
  }) => {
    setProviders(data.providers);
    setRoutes(data.routes);
    setRouteDrafts((prev) => {
      const next = { ...prev };
      for (const r of data.routes) {
        next[r.role] = {
          providerId: r.provider_id,
          modelId: r.model_id,
          fallbackProviderId: r.fallback_prov_id ?? '',
          fallbackModelId: r.fallback_model ?? '',
          temperature: r.temperature !== null ? String(r.temperature) : '0.3',
          maxTokens: r.max_tokens !== null ? String(r.max_tokens) : '4096',
          promptCache: Boolean(r.provider_opts),
          visionMode: r.vision_mode ?? 'auto',
        };
      }
      return next;
    });
  };

  // A device-list outage must not discard a successful model configuration.
  const refreshAll = (signal?: AbortSignal) =>
    Promise.allSettled([
      api.getModelSettings(),
      platform.allowsPasskeys ? api.listPasskeys() : [],
      api.listAuthSessions(),
    ]).then(([models, passkeys, sessions]) => {
      if (signal?.aborted) return;
      setModelsFailed(models.status === 'rejected');
      setSecurityFailed(passkeys.status === 'rejected' || sessions.status === 'rejected');
      if (models.status === 'fulfilled') applyModelData(models.value);
      if (passkeys.status === 'fulfilled') setPasskeys(passkeys.value);
      if (sessions.status === 'fulfilled') setAuthSessions(sessions.value);
      setLoading(false);
    });

  useEffect(() => {
    const controller = new AbortController();
    void refreshAll(controller.signal);
    void api.listUploads('pet_background', 20).then((uploads) => {
      if (!controller.signal.aborted) setCustomBgs(uploads);
    }).catch(() => {});
    return () => controller.abort();
  }, []);

  const applyPreset = (preset: (typeof PROVIDER_PRESETS)[number]) => {
    setPresetId(preset.id);
    if (provId !== preset.id) setApiKey('');
    setProvId(preset.id);
    setProtocol(preset.protocol);
    setBaseURL(preset.baseURL);
    setAutoProtocolHint(false);
    setTestResult(null);
  };

  const handleBaseUrlChange = (nextUrl: string) => {
    setBaseURL(nextUrl);
    setTestResult(null);
    if (isThirdPartyBaseUrl(nextUrl) && protocol === 'openai') {
      setProtocol('openai-compatible');
      setAutoProtocolHint(true);
    } else if (!isThirdPartyBaseUrl(nextUrl)) {
      setAutoProtocolHint(false);
    }
  };

  const handleTestConnection = async () => {
    if (!protocol) return;
    setTestingConn(true);
    setTestResult(null);
    try {
      const effectiveProtocol: LlmProtocol =
        isThirdPartyBaseUrl(baseURL) && protocol === 'openai' ? 'openai-compatible' : protocol;
      const res = await api.testProviderConnection({
        providerId: provId.trim() || undefined,
        protocol: effectiveProtocol,
        baseURL: baseURL.trim() || undefined,
        apiKey: apiKey.trim() || undefined,
      });
      setTestResult({ reachable: res.reachable, message: res.message });
    } catch (err) {
      setTestResult({
        reachable: false,
        message: err instanceof Error ? err.message : '测试连接失败',
      });
    } finally {
      setTestingConn(false);
    }
  };

  const requestProviderSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (provId.trim() && protocol && !savingProvider) setConfirmProvider(true);
  };

  const handleSaveProvider = async () => {
    if (!provId.trim() || !protocol || savingProvider) return;
    setConfirmProvider(false);
    setMsg(null);
    setSavingProvider(true);
    try {
      const effectiveProtocol: LlmProtocol =
        isThirdPartyBaseUrl(baseURL) && protocol === 'openai' ? 'openai-compatible' : protocol;
      if (effectiveProtocol !== protocol) {
        setProtocol(effectiveProtocol);
        setAutoProtocolHint(true);
      }
      await api.upsertProvider(provId.trim(), {
        protocol: effectiveProtocol,
        baseURL: baseURL.trim() || undefined,
        apiKey: apiKey.trim() || undefined,
      });
      setApiKey('');
      setMsg({ tone: 'success', text: `已保存服务商「${provId.trim()}」的凭证` });
      await refreshAll();
    } catch (err) {
      setMsg({
        tone: 'error',
        text: '保存凭证失败，请检查表单内容后重试。',
        raw: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingProvider(false);
    }
  };
  useEffect(() => {
    if (isActive && section === 'providers') return;
    const frame = requestAnimationFrame(() => setConfirmProvider(false));
    return () => cancelAnimationFrame(frame);
  }, [isActive, section]);

  const handleSaveAllRoutes = async () => {
    const readyRoles = ROLES.filter(
      ({ role }) => routeDrafts[role].providerId && routeDrafts[role].modelId.trim()
    );
    if (readyRoles.length === 0) {
      setMsg({ tone: 'error', text: '请至少为一个角色选择服务商并填写模型名称后再保存' });
      return;
    }
    setSavingRoutes(true);
    setMsg(null);
    try {
      await Promise.all(
        readyRoles.map(({ role }) => {
          const d = routeDrafts[role];
          return api.upsertRoleRoute(role, {
            providerId: d.providerId,
            modelId: d.modelId.trim(),
            fallbackProviderId: d.fallbackProviderId || null,
            fallbackModelId: d.fallbackModelId.trim() || null,
            temperature: d.temperature ? Number(d.temperature) : null,
            maxTokens: d.maxTokens ? Number(d.maxTokens) : null,
            providerOptions: d.promptCache
              ? { anthropic: { cacheControl: { type: 'ephemeral' } } }
              : null,
            visionMode: d.visionMode,
          });
        })
      );
      setMsg({ tone: 'success', text: `已全部保存 ${readyRoles.length} 个角色的模型分配` });
      await refreshAll();
    } catch (err) {
      setMsg({
        tone: 'error',
        text: '保存角色路由失败，请检查服务商和模型配置。',
        raw: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingRoutes(false);
    }
  };

  const handleEnrollPasskey = async () => {
    setMsg(null);
    try {
      const created = await registerPasskey(passkeyLabel);
      setMsg({ tone: 'success', text: `已添加 Passkey「${created.label}」` });
      await refreshAll();
    } catch (err) {
      setMsg({
        tone: 'error',
        text: '添加通行密钥失败，请重试。',
        raw: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleDeletePasskey = async (id: string) => {
    await api.deletePasskey(id);
    setConfirmPasskeyId(null);
    setMsg({ tone: 'success', text: '已吊销该 Passkey 凭据' });
    await refreshAll();
  };

  const handleRevokeSession = async (id: string) => {
    await api.revokeAuthSession(id);
    setConfirmRevokeId(null);
    setMsg({ tone: 'success', text: '已退出目标设备登录' });
    await refreshAll();
  };

  const handleUploadCustomBackground = async (file: File) => {
    setBgError(null);
    if (customBgs.length >= UI_UPLOAD_MAX_CUSTOM_BACKGROUNDS) {
      setBgError(
        `最多保留 ${UI_UPLOAD_MAX_CUSTOM_BACKGROUNDS} 张自定义背景，请先删除旧背景后再上传。`
      );
      return;
    }
    const check = validateClientBackgroundFile(file);
    if (!check.ok) {
      setBgError(check.error);
      return;
    }
    setUploadingBg(true);
    setUploadBgProgress(5);
    try {
      const uploaded = await api.uploadFile(file, {
        purpose: 'pet_background',
        onProgress: (pct) => setUploadBgProgress(pct),
      });
      setCustomBgs((prev) => [uploaded, ...prev]);
      const nextBgId = makeCustomPetBackgroundId(uploaded.id);
      onPetBgChange?.(nextBgId);
      setMsg({ tone: 'success', text: `已上传并启用自定义背景「${uploaded.name}」` });
    } catch (err) {
      setBgError(err instanceof Error ? err.message : '背景上传失败');
    } finally {
      setUploadingBg(false);
      setUploadBgProgress(0);
    }
  };

  const handleDeleteCustomBackground = async (item: UploadDto) => {
    setBgError(null);
    setDeletingBgId(item.id);
    try {
      await api.deleteUpload(item.id);
      setCustomBgs((prev) => prev.filter((b) => b.id !== item.id));
      if (petBgId === makeCustomPetBackgroundId(item.id)) {
        onPetBgChange?.('default');
      }
      setMsg({ tone: 'success', text: `已删除自定义背景「${item.name}」` });
    } catch (err) {
      setBgError(err instanceof Error ? err.message : '删除背景失败');
    } finally {
      setDeletingBgId(null);
    }
  };

  const hasSavedProvider = providers.some((p) => p.has_key);
  const hasMainOpsRoute = routes.some((r) => r.role === 'main_ops');
  const configuredDraftCount = ROLES.filter(
    ({ role }) => routeDrafts[role].providerId && routeDrafts[role].modelId.trim()
  ).length;

  const activeCustomUploadId = extractCustomBgUploadId(petBgId);
  const activeCustomBg = activeCustomUploadId
    ? customBgs.find((b) => b.id === activeCustomUploadId) ?? null
    : null;
  const selectedBgLabel = activeCustomUploadId
    ? activeCustomBg?.name ?? '自定义背景'
    : getPetBackgroundPreset(petBgId).name;
  const selectedOpsBgLabel = getOpsBackgroundOption(opsBgMode).name;

  return (
    <div className="h-full overflow-y-auto px-4 md:px-6 py-[var(--density-page-y)]">
      <div data-page-stagger-root="true" className="max-w-4xl mx-auto space-y-6">
        <PageHeader
          title="设置"
          description="配置大模型服务商、角色模型分工、双人格背景外观与设备登录安全"
          tabs={
            <SegmentedTabs
              activeKey={section}
              onChange={setSection}
              items={[
                {
                  key: 'providers',
                  label: '模型凭证',
                  badge: loading ? '…' : modelsFailed ? null : providers.length,
                  icon: <KeyRound className="h-3.5 w-3.5" />,
                },
                {
                  key: 'routes',
                  label: '角色路由',
                  badge: loading ? '…' : modelsFailed ? null : `${routes.length}/4`,
                  icon: <Route className="h-3.5 w-3.5" />,
                },
                {
                  key: 'appearance',
                  label: '外观',
                  icon: <Palette className="h-3.5 w-3.5" />,
                },
                {
                  key: 'security',
                  label: '安全与设备',
                  badge: loading ? '…' : securityFailed ? null : authSessions.length,
                  icon: <Fingerprint className="h-3.5 w-3.5" />,
                },
                { key: 'users', label: '用户管理' },
              ]}
            />
          }
        />

        {!loading && (modelsFailed || securityFailed) && (
          <LoadError
            message={modelsFailed ? '没能加载模型设置，请检查网络连接。' : '没能加载登录设备信息，请检查网络连接。'}
            onRetry={() => {
              setLoading(true);
              void refreshAll();
            }}
          />
        )}

        {!loading && !modelsFailed && hasSavedProvider && !hasMainOpsRoute && (
          <div className="rounded-[var(--radius-card)] bg-[var(--neutral-bg)] px-4 py-3 text-sm text-[var(--text-secondary)] flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 font-medium">
              <AlertCircle className="h-4 w-4 shrink-0" />
              模型凭证已保存，还差最后一步：去「角色路由」给主对话选好模型就能开聊
            </span>
            {section !== 'routes' && (
              <button
                type="button"
                onClick={() => setSection('routes')}
                className="btn-secondary inline-flex items-center gap-1 px-3 py-2 text-sm cursor-pointer"
              >
                去分配模型
                <ArrowRight className="h-3 w-3" />
              </button>
            )}
          </div>
        )}

        {msg && (
          <div
            role={msg.tone === 'success' ? 'status' : undefined}
            className="rounded-[var(--radius-card)] bg-[var(--neutral-bg)] px-4 py-3 text-sm text-[var(--text-primary)]"
          >
            {msg.tone === 'error' ? <ErrorDetails key={msg.raw} raw={msg.raw ?? ''} fallback={msg.text} /> : msg.text}
          </div>
        )}

        {section === 'users' && isActive && <UserManagement />}

        {section === 'providers' && !modelsFailed && (
          <div className="space-y-4">
            {!loading && !securityFailed && providers.length === 0 && (
              <div className="muse-card p-[var(--density-card-pad)] space-y-3">
                <div className="text-sm font-medium text-[var(--text-primary)]">
                  首次接入大模型 · 三步完成配置
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
                  <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-4 py-3 min-w-0">
                    <div className="font-medium text-[var(--text-primary)]">1. 选服务商</div>
                    <div className="text-[var(--text-secondary)] mt-0.5">
                      点下方快捷预设，自动填好协议和地址
                    </div>
                  </div>
                  <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-4 py-3 min-w-0">
                    <div className="font-medium text-[var(--text-primary)]">2. 填密钥</div>
                    <div className="text-[var(--text-secondary)] mt-0.5">
                      粘贴 API Key，服务端安全落盘
                    </div>
                  </div>
                  <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-4 py-3 min-w-0">
                    <div className="font-medium text-[var(--text-primary)]">3. 测试并保存</div>
                    <div className="text-[var(--text-secondary)] mt-0.5">
                      先点测试连接确认可用，再保存
                    </div>
                  </div>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
              <form
                onSubmit={requestProviderSave}
                autoComplete="off"
                className="lg:col-span-3 min-w-0 muse-card p-[var(--density-card-pad)] space-y-4"
              >
                <div className="space-y-2">
                  <div className="text-sm font-medium text-[var(--text-primary)]">
                    添加或更新服务商
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {PROVIDER_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        aria-pressed={presetId === preset.id}
                        data-active-tab={presetId === preset.id ? 'true' : undefined}
                        onClick={() => applyPreset(preset)}
                        className={`btn-tactile min-h-[40px] md:min-h-[30px] px-3 py-1 rounded-[var(--radius-pill)] text-sm border cursor-pointer ${
                          presetId === preset.id
                            ? 'bg-[var(--bg-active-pill)] border-[var(--bg-active-pill)] text-[var(--text-active-pill)] font-medium'
                            : 'bg-[var(--bg-soft)] border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="min-w-0">
                    <label htmlFor="provider-id" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                      服务商名字
                    </label>
                    <input
                      id="provider-id"
                      value={provId}
                      onChange={(e) => { setProvId(e.target.value); setPresetId(null); setTestResult(null); }}
                      placeholder="选择服务商或输入自定义名称"
                      required
                      className="w-full min-w-0 h-10 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-3 text-sm font-mono text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                    />
                  </div>

                  <div className="min-w-0">
                    <label htmlFor="provider-protocol" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                      接口协议
                    </label>
                    <select
                      id="provider-protocol"
                      value={protocol}
                      required
                      onChange={(e) => {
                        setProtocol(e.target.value as LlmProtocol);
                        setAutoProtocolHint(false);
                        setTestResult(null);
                      }}
                      className="w-full min-w-0 h-10 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-3 text-sm text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                    >
                      <option value="" disabled>请选择接口协议</option>
                      <option value="openai-compatible">OpenAI 兼容协议</option>
                      <option value="anthropic">Anthropic 协议</option>
                      <option value="google">Google Gemini 协议</option>
                      <option value="openai">OpenAI 官方协议</option>
                    </select>
                    <p className="mt-1 text-sm text-[var(--text-muted)]">
                      {autoProtocolHint
                        ? '已自动切换为 OpenAI 兼容协议，避免第三方中转站报错'
                        : '绝大多数中转站与国产模型选「OpenAI 兼容协议」'}
                    </p>
                  </div>
                </div>

                <div>
                  <label htmlFor="provider-endpoint" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    接口地址（官方默认可留空）
                  </label>
                  <input
                    id="provider-endpoint"
                    value={baseURL}
                    onChange={(e) => handleBaseUrlChange(e.target.value)}
                    placeholder="https://"
                    className="w-full h-10 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-3 text-sm font-mono text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                  />
                </div>

                <div>
                  <label htmlFor="provider-key" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    API 密钥
                  </label>
                  <input
                    id="provider-key"
                    type="password"
                    autoComplete="new-password"
                    value={apiKey}
                    onChange={(e) => {
                      setApiKey(e.target.value);
                      setTestResult(null);
                    }}
                    placeholder="sk-…"
                    className="w-full h-10 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-3 text-sm font-mono text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                  />
                </div>

                {testResult && (
                  <div
                    className="rounded-[var(--radius-control)] bg-[var(--neutral-bg)] px-4 py-3 text-sm text-[var(--text-secondary)] flex items-start gap-2"
                  >
                    {testResult.reachable ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    )}
                    {testResult.reachable
                      ? <span role="status">连接成功</span>
                      : <ErrorDetails key={testResult.message} raw={testResult.message} fallback="测试连接失败，请检查接口地址、协议和密钥。" />}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    disabled={testingConn || !protocol}
                    data-loading={testingConn ? 'true' : undefined}
                    onClick={() => void handleTestConnection()}
                    className="btn-secondary h-10 px-4 text-sm inline-flex items-center gap-2 cursor-pointer"
                  >
                    {testingConn ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Plug className="h-3.5 w-3.5" />
                    )}
                    {testingConn ? '正在测试…' : '测试连接'}
                  </button>

                  <button
                    type="submit"
                    disabled={savingProvider || !provId.trim() || !protocol}
                    data-loading={savingProvider ? 'true' : undefined}
                    className="btn-primary h-10 px-6 text-sm inline-flex items-center gap-2 cursor-pointer"
                  >
                    {savingProvider ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    {savingProvider ? '保存中…' : '保存凭证'}
                  </button>
                </div>

                <div className="pt-2 border-t border-[var(--border)]">
                  <button
                    type="button"
                    onClick={() => setShowAdvancedHelp((v) => !v)}
                    className="btn-tactile btn-touch inline-flex items-center gap-1 text-sm text-[var(--text-muted)] hover:text-[var(--text-secondary)] cursor-pointer"
                  >
                    <span>高级说明（密钥存储与隔离机制）</span>
                    {showAdvancedHelp ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                  {showAdvancedHelp && (
                    <p className="mt-2 text-sm text-[var(--text-secondary)] leading-relaxed bg-[var(--bg-soft)] rounded-[var(--radius-control)] p-3 border border-[var(--border)]">
                      API 密钥只写入服务端受保护的 <code className="font-mono">brain.env</code> 环境变量文件，SQLite 数据库仅保存服务商标识、接口地址与环境变量名，不会落盘明文密钥，也不会被终端子进程读取。
                    </p>
                  )}
                </div>
              </form>

              <div className="lg:col-span-2 min-w-0 muse-card p-[var(--density-card-pad)] space-y-3">
                <div className="text-sm font-medium text-[var(--text-primary)] tabular-nums">
                  已保存的服务商（{loading ? '…' : providers.length}）
                </div>
                {loading ? (
                  <div className="space-y-3">
                    <div className="skeleton h-14 rounded-[var(--radius-control)]" />
                    <div className="skeleton h-14 rounded-[var(--radius-control)]" />
                  </div>
                ) : providers.length === 0 ? (
                  <div className="py-8 text-center text-sm text-[var(--text-secondary)] leading-relaxed">
                    还没有配置模型服务商。<br />
                    在左侧选一个服务商、填好密钥并保存即可。
                  </div>
                ) : (
                  <div className="space-y-2">
                    {providers.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setProvId(p.id);
                          setPresetId(null);
                          setProtocol(p.protocol);
                          setBaseURL(p.base_url ?? '');
                          setApiKey('');
                          setTestResult(null);
                        }}
                        className="btn-tactile w-full text-left rounded-[var(--radius-control)] bg-[var(--bg-soft)] hover:bg-[var(--bg-surface)] px-4 py-3 cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2 min-w-0">
                          <span className="text-sm font-medium text-[var(--text-primary)] truncate min-w-0">
                            {p.id}
                          </span>
                          <span className="text-xs px-2 py-1 rounded-[var(--radius-pill)] shrink-0 bg-[var(--neutral-bg)] text-[var(--text-secondary)]">
                            {p.has_key ? '密钥已配置' : '缺少密钥'}
                          </span>
                        </div>
                        <div className="text-sm text-[var(--text-secondary)] mt-1 truncate">
                          {p.protocol}
                          {p.base_url ? ` · ${p.base_url}` : ''}
                        </div>
                        {p.masked_api_key && (
                          <div className="text-sm font-mono text-[var(--text-muted)] mt-0.5">
                            {p.masked_api_key}
                          </div>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {section === 'routes' && !modelsFailed && (
          <div className="space-y-4">
            <div className="muse-card p-[var(--density-card-pad)] flex flex-wrap items-center justify-between gap-3">
              <div className="text-sm text-[var(--text-secondary)]">
                为不同场景分配模型（至少配置「主对话与运维排障」即可开始聊天，其余未配角色会自动复用主对话模型）
              </div>
              <button
                type="button"
                disabled={savingRoutes || configuredDraftCount === 0}
                data-loading={savingRoutes ? 'true' : undefined}
                onClick={() => void handleSaveAllRoutes()}
                className="btn-primary h-10 md:h-9 px-6 text-sm inline-flex items-center gap-2 cursor-pointer shrink-0"
              >
                {savingRoutes ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                {savingRoutes ? '保存中…' : '全部保存'}
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {ROLES.map(({ role, title, desc, icon: Icon }) => {
                const d = routeDrafts[role];
                const update = (patch: Partial<typeof d>) =>
                  setRouteDrafts((prev) => ({ ...prev, [role]: { ...prev[role], ...patch } }));

                return (
                  <div key={role} className="muse-card p-[var(--density-card-pad)] space-y-4 min-w-0">
                    <div className="flex items-start gap-3">
                      <span className="h-9 w-9 rounded-[var(--radius-control)] bg-[var(--bg-soft)] text-[var(--primary)] flex items-center justify-center shrink-0">
                        <Icon className="h-4 w-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-baseline gap-2">
                          <h3 className="text-sm font-bold text-[var(--text-primary)]">
                            {title}
                          </h3>
                          <span className="text-xs font-mono text-[var(--text-muted)]">
                            {role}
                          </span>
                        </div>
                        <p className="text-sm text-[var(--text-secondary)] mt-0.5">{desc}</p>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="min-w-0">
                        <label className="block text-xs text-[var(--text-secondary)] mb-1">
                          主服务商
                        </label>
                        <select
                          value={d.providerId}
                          onChange={(e) => update({ providerId: e.target.value })}
                          className="w-full min-w-0 h-10 md:h-9 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-3 text-sm text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                        >
                          <option value="">请选择服务商</option>
                          {providers.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.id}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="min-w-0">
                        <label className="block text-xs text-[var(--text-secondary)] mb-1">
                          模型名称
                        </label>
                        <input
                          value={d.modelId}
                          onChange={(e) => update({ modelId: e.target.value })}
                          placeholder="如 deepseek-chat"
                          className="w-full min-w-0 h-10 md:h-9 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-3 text-sm font-mono text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <select
                        value={d.fallbackProviderId}
                        onChange={(e) => update({ fallbackProviderId: e.target.value })}
                        className="w-full min-w-0 h-10 md:h-9 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border)] px-3 text-sm text-[var(--text-secondary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                      >
                        <option value="">备用服务商（可选）</option>
                        {providers.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.id}
                          </option>
                        ))}
                      </select>
                      <input
                        value={d.fallbackModelId}
                        onChange={(e) => update({ fallbackModelId: e.target.value })}
                        placeholder="备用模型（可选）"
                        className="w-full min-w-0 h-10 md:h-9 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border)] px-3 text-sm font-mono text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <div className="flex items-center gap-2 min-w-0">
                        <label className="text-xs text-[var(--text-secondary)] shrink-0">
                          视觉能力
                        </label>
                        <select
                          value={d.visionMode}
                          onChange={(e) => update({ visionMode: e.target.value as VisionMode })}
                          aria-label={`${title} 视觉能力覆盖`}
                          className="h-9 md:h-8 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border)] px-2 text-sm text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                        >
                          <option value="auto">自动识别</option>
                          <option value="supported">支持看图</option>
                          <option value="unsupported">不支持（纯文本）</option>
                        </select>
                      </div>

                      <label className="inline-flex items-center gap-2 text-sm text-[var(--text-secondary)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={d.promptCache}
                          onChange={(e) => update({ promptCache: e.target.checked })}
                          className="accent-[var(--primary)]"
                        />
                        启用 Prompt Caching（仅 Anthropic 官方）
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Section 3: Pet Theme & Switchable Backgrounds (Pet Persona Only) */}
        {section === 'appearance' && (
          <div className="space-y-4">
            {onConsoleCardBlurChange && (
              <label className="muse-card flex cursor-pointer items-center justify-between gap-4 p-[var(--density-card-pad)]">
                <span className="text-sm font-medium text-[var(--text-primary)]">后台卡片背景模糊</span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={consoleCardBlur}
                  onChange={(event) => onConsoleCardBlurChange(event.currentTarget.checked)}
                  className="h-5 w-5 shrink-0 accent-[var(--primary)]"
                />
              </label>
            )}
            <DefaultPersonaCard
              defaultPersona={defaultPersona}
              onDefaultPersonaChange={(next) => onDefaultPersonaChange?.(next)}
              petStateBgMode={petStateBgMode}
              onPetStateBgModeChange={(next) => onPetStateBgModeChange?.(next)}
            />
            <div className="muse-card p-[var(--density-card-pad)] space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-medium text-[var(--text-primary)] flex items-center gap-2">
                    <Palette className="h-4 w-4 text-[var(--primary)]" />
                    宠物面内容区背景
                  </div>
                  <p className="text-sm text-[var(--text-secondary)] mt-1 leading-relaxed">
                    宠物模式下全站背景生效（覆盖对话、宠物、审批、记忆与设置页），刷新后自动记住，与下方运维背景互不干扰。
                  </p>
                </div>
                <span className="text-xs px-3 py-1 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] shrink-0">
                  当前：{selectedBgLabel}
                </span>
              </div>

              {!isPetTheme && (
                <div className="rounded-[var(--radius-control)] bg-[var(--primary-soft)] border border-[var(--primary-border)] px-4 py-3 text-sm text-[var(--text-primary)]">
                  当前正处于运维深色面；背景已保存，切回宠物面对话页或「宠物」页后立即呈现。下方可直接实时预览效果。
                </div>
              )}

              {/* Built-in Pet Background Presets Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {PET_BACKGROUNDS.map((bg) => {
                  const active = petBgId === bg.id;
                  return (
                    <button
                      key={bg.id}
                      type="button"
                      onClick={() => onPetBgChange?.(bg.id)}
                      aria-pressed={active}
                      className={`btn-tactile text-left rounded-[var(--radius-card)] border p-3 cursor-pointer flex flex-col gap-2 ${
                        active
                          ? 'border-[var(--primary)] ring-2 ring-[var(--primary)]/25 bg-[var(--bg-card)]'
                          : 'border-[var(--border)] hover:border-[var(--border-strong)] bg-[var(--bg-soft)]'
                      }`}
                    >
                      {/* Miniature Live Swatch with Mini Chat Bubbles */}
                      <div
                        className={`relative h-20 w-full rounded-[var(--radius-control)] border border-[#E8DDD0] overflow-hidden ${bg.className}`}
                      >
                        {bg.id !== 'default' && (
                          <div className="pet-bg-scrim absolute inset-0 pointer-events-none" />
                        )}
                        <div className="relative z-10 h-full p-2 flex flex-col justify-between">
                          <div className="self-end h-3.5 w-16 rounded-full bg-[var(--bg-user-bubble)]" />
                          <div className="self-start h-5 w-24 rounded-[var(--radius-card)] bg-white/95 border border-[#E8DDD0] shadow-xs" />
                        </div>
                        {active && (
                          <span className="absolute top-1.5 right-1.5 z-20 h-5 w-5 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] flex items-center justify-center shadow-sm">
                            <Check className="h-3 w-3" />
                          </span>
                        )}
                      </div>

                      <div className="min-w-0 px-1">
                        <div className="text-sm font-medium text-[var(--text-primary)] truncate">
                          {bg.name}
                        </div>
                        <div className="text-sm text-[var(--text-secondary)] truncate mt-0.5">
                          {bg.description}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Custom Uploaded Backgrounds Gallery (up to 8 static images or animated GIF/WebP/APNG) */}
              <div className="space-y-3 pt-2 border-t border-[var(--border)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[var(--text-primary)] tabular-nums">
                      自定义背景画廊（{customBgs.length} / {UI_UPLOAD_MAX_CUSTOM_BACKGROUNDS}）
                    </div>
                    <p className="text-sm text-[var(--text-secondary)] mt-0.5">
                      支持 jpg / png / webp / gif / apng（单张 ≤ 8MB，多端自动同步；切后台或切运维面自动冻结动图省电）
                    </p>
                  </div>

                  <input
                    ref={bgFileInputRef}
                    type="file"
                    accept={PET_BACKGROUND_UPLOAD_ACCEPT}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadCustomBackground(f);
                      e.target.value = '';
                    }}
                    className="hidden"
                  />

                  <button
                    type="button"
                    disabled={uploadingBg || customBgs.length >= UI_UPLOAD_MAX_CUSTOM_BACKGROUNDS}
                    data-loading={uploadingBg ? 'true' : undefined}
                    onClick={() => bgFileInputRef.current?.click()}
                    className="btn-secondary h-10 md:h-9 px-4 text-sm inline-flex items-center gap-2 cursor-pointer shrink-0"
                  >
                    {uploadingBg ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ImagePlus className="h-3.5 w-3.5" />
                    )}
                    {uploadingBg ? `上传中 ${uploadBgProgress}%` : '上传背景图'}
                  </button>
                </div>

                {bgError && (
                  <div className="rounded-[var(--radius-control)] bg-[var(--neutral-bg)] px-4 py-2 text-sm text-[var(--text-secondary)]">
                    <ErrorDetails key={bgError} raw={bgError} fallback="未能更新背景，请检查文件或稍后重试。" />
                  </div>
                )}

                {customBgs.length > 0 ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {customBgs.map((item) => {
                      const itemBgId = makeCustomPetBackgroundId(item.id);
                      return (
                        <CustomBackgroundThumb
                          key={item.id}
                          item={item}
                          active={petBgId === itemBgId}
                          deleting={deletingBgId === item.id}
                          onSelect={() => onPetBgChange?.(itemBgId)}
                          onDelete={() => void handleDeleteCustomBackground(item)}
                        />
                      );
                    })}
                  </div>
                ) : (
                  <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-dashed border-[var(--border-strong)] px-4 py-6 text-center text-sm text-[var(--text-secondary)]">
                    还没有上传自定义背景，点击右上角「上传背景图」即可添加静态照片或 GIF/WebP 动图。
                  </div>
                )}
              </div>

              {/* Instant Live Readability Preview Strip (reuses unified <PetBackgroundLayer />) */}
              <div className="space-y-2 pt-1">
                <div className="text-sm font-medium text-[var(--text-secondary)]">
                  实时气泡对比度预览（宠物面）
                </div>
                <div className="relative rounded-[var(--radius-card)] border border-[#E8DDD0] overflow-hidden p-4 bg-[#faf6f0]">
                  <PetBackgroundLayer
                    bgId={petBgId}
                    isPetTheme={isPetTheme}
                    forcePetPreview
                    isActiveSurface={isActive && section === 'appearance'}
                    onMissingBackground={onMissingPetBg}
                  />
                  <div className="relative z-10 space-y-3 max-w-md mx-auto">
                    <div className="flex justify-end">
                      <div className="rounded-[var(--radius-card)] rounded-br-[var(--radius-control)] bg-[var(--bg-user-bubble)] px-4 py-2 text-sm text-[#241B15]">
                        抠抠，陪我聊聊今天做的新功能。
                      </div>
                    </div>
                    <div className="flex justify-start">
                      <div className="rounded-[var(--radius-card)] rounded-tl-[var(--radius-control)] bg-white border border-[#E8DDD0] shadow-xs px-4 py-2 text-sm text-[#241B15]">
                        收到！先看一眼公开记忆红线，马上给你安排得明明白白 ✨
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Ops Attribution Card: Unified Ops Background Selector (Nook / Pure Black / Off — merged with legacy state-bg switch) */}
            <div className="muse-card p-[var(--density-card-pad)] space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-[var(--text-primary)] inline-flex items-center gap-2">
                      <Cpu className="h-4 w-4 text-[var(--primary)]" />
                      运维背景
                    </span>
                    <span className="text-xs px-2 py-1 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)]">
                      运维归属
                    </span>
                  </div>
                  <p className="text-sm text-[var(--text-secondary)] mt-1.5 leading-relaxed">
                    运维模式下全站统一生效。选择「小窝」或「纯黑」时跟随真实对话状态播放酷酷动画；选择「关闭」则回退纯黑静止画布。等待审批与出错仍归顶栏头像提示。
                  </p>
                </div>
                <span className="text-xs px-3 py-1 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] shrink-0">
                  当前：{selectedOpsBgLabel}
                </span>
              </div>

              <div
                role="radiogroup"
                aria-label="运维背景选择"
                className="grid grid-cols-1 sm:grid-cols-3 gap-3"
              >
                {OPS_BACKGROUND_OPTIONS.map((opt) => {
                  const active = opsBgMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => onOpsBgModeChange?.(opt.id)}
                      className={`btn-tactile text-left rounded-[var(--radius-card)] border p-3 cursor-pointer flex flex-col gap-2 ${
                        active
                          ? 'border-[var(--primary)] ring-2 ring-[var(--primary)]/25 bg-[var(--bg-card)]'
                          : 'border-[var(--border)] hover:border-[var(--border-strong)] bg-[var(--bg-soft)]'
                      }`}
                    >
                      {/* Miniature Ops Backdrop Swatch (scoped to live Ops theme variables) */}
                      <div
                        data-theme="ops"
                        className="relative h-20 w-full rounded-[var(--radius-control)] border border-[var(--border)] overflow-hidden bg-[var(--bg-canvas)]"
                      >
                        {opt.id === 'nook' && (
                          <>
                            <img
                              src={OPS_STATE_BG_SCENE_URL}
                              alt=""
                              className="absolute inset-0 h-full w-full object-cover object-center"
                            />
                            <div
                              className="absolute inset-0 pointer-events-none"
                              style={{
                                background:
                                  'linear-gradient(to top, rgba(12,11,10,0.75) 0%, rgba(12,11,10,0.12) 60%, rgba(12,11,10,0.3) 100%)',
                              }}
                            />
                          </>
                        )}
                        {opt.id === 'pure-black' && (
                          <div
                            className="absolute inset-0 pointer-events-none"
                            style={{
                              background:
                                'radial-gradient(ellipse 68% 60% at 52% 54%, rgba(242, 239, 233, 0.08) 0%, rgba(255, 214, 165, 0.06) 42%, transparent 76%)',
                            }}
                          />
                        )}
                        <div className="relative z-10 h-full p-2 flex flex-col justify-between pointer-events-none">
                          <div className="self-end h-3 w-14 rounded-full bg-[var(--bg-user-bubble)]/90" />
                          <div className="self-start h-4 w-20 rounded-[var(--radius-control)] bg-[var(--bg-card)]/90 border border-[var(--border)]" />
                        </div>
                        {active && (
                          <span className="absolute top-1.5 right-1.5 z-20 h-5 w-5 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] flex items-center justify-center shadow-sm">
                            <Check className="h-3 w-3" />
                          </span>
                        )}
                      </div>

                      <div className="min-w-0 px-1">
                        <div className="text-sm font-medium text-[var(--text-primary)] truncate">
                          {opt.name}
                        </div>
                        <div className="text-sm text-[var(--text-secondary)] leading-snug mt-0.5">
                          {opt.description}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="text-sm text-[var(--text-muted)] border-t border-[var(--border)] pt-3">
                本机偏好自动保存；页面不可见时自动暂停解码，系统开启「减弱动态效果」时自动冻结为静态首帧。
              </div>
            </div>
          </div>
        )}

        {/* Section 4: Passkeys & Humanized Device Sessions */}
        {section === 'security' && (
          <div className="space-y-4">
            {platform.isNative && <CheckForUpdates />}
            {platform.allowsPasskeys && <div className="muse-card p-[var(--density-card-pad)] space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[var(--text-primary)] flex items-center gap-2">
                    <Fingerprint className="h-4 w-4 text-[var(--primary)]" />
                    Passkey 免密登录
                  </div>
                  <p className="text-sm text-[var(--text-secondary)] mt-0.5">
                    绑定 TouchID、Windows Hello 或手机指纹/面容，下次无需输入主口令
                  </p>
                </div>
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <input
                    value={passkeyLabel}
                    onChange={(e) => setPasskeyLabel(e.target.value)}
                    placeholder="设备名称"
                    className="h-10 md:h-9 flex-1 sm:flex-initial sm:w-36 min-w-0 rounded-[var(--radius-pill)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-4 text-xs text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                  />
                  <button
                    type="button"
                    disabled={!isPasskeySupported()}
                    onClick={() => void handleEnrollPasskey()}
                    className="btn-primary h-10 md:h-9 px-4 text-sm cursor-pointer shrink-0"
                  >
                    添加 Passkey
                  </button>
                </div>
              </div>

              {passkeys.length > 0 && (
                <div className="rounded-[var(--radius-card)] bg-[var(--bg-soft)] divide-y divide-[var(--border)]">
                  {passkeys.map((pk) => {
                    const confirming = confirmPasskeyId === pk.credential_id;
                    return (
                      <div
                        key={pk.credential_id}
                        className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-sm"
                      >
                        <div>
                          <span className="font-medium text-[var(--text-primary)]">
                            {pk.label}
                          </span>
                          <span className="ml-2 text-[var(--text-secondary)] tabular-nums">
                            添加于 {formatDateZh(pk.created_at)}
                          </span>
                        </div>

                        {confirming ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleDeletePasskey(pk.credential_id)}
                              className="btn-secondary h-10 md:h-7 px-3 text-sm cursor-pointer"
                            >
                              确认吊销
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmPasskeyId(null)}
                              className="btn-secondary h-10 md:h-7 px-3 text-sm cursor-pointer"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmPasskeyId(pk.credential_id)}
                            className="btn-secondary h-10 md:h-7 px-3 text-sm cursor-pointer"
                          >
                            吊销凭据
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>}

            {!securityFailed && <div className="muse-card p-[var(--density-card-pad)] space-y-4">
              <div>
                <div className="text-sm font-medium text-[var(--text-primary)] flex items-center gap-2 tabular-nums">
                  <Laptop className="h-4 w-4 text-[var(--text-secondary)]" />
                  已登录设备（{loading ? '…' : authSessions.length}）
                </div>
                <p className="text-sm text-[var(--text-secondary)] mt-0.5">
                  每台设备显示最近活跃的登录，退出设备会结束它的全部会话
                </p>
              </div>

              {authSessions.length > 0 && (
                <div className="rounded-[var(--radius-card)] bg-[var(--bg-soft)] divide-y divide-[var(--border)]">
                  {authSessions.map((s) => {
                    const parsed = parseDeviceLabel(s.label);
                    const DeviceIcon = parsed.isMobile ? Smartphone : Laptop;
                    const uaOpen = Boolean(expandedUaIds[s.id]);
                    const confirming = confirmRevokeId === s.id;

                    return (
                      <div key={s.id} className="px-4 py-4 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-start gap-3 min-w-0">
                            <span className="h-9 w-9 rounded-[var(--radius-control)] bg-[var(--bg-surface)] text-[var(--text-secondary)] flex items-center justify-center shrink-0 mt-0.5">
                              <DeviceIcon className="h-4 w-4" />
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-sm font-medium text-[var(--text-primary)]">
                                  {parsed.title}
                                </span>
                                {s.is_current && (
                                  <span className="px-2 py-1 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--text-secondary)] text-xs font-medium">
                                    当前设备
                                  </span>
                                )}
                              </div>
                              <div
                                data-device-meta="true"
                                className="text-sm text-[var(--text-secondary)] mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1"
                              >
                                <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                                  {[
                                    formatRelativeTime(s.last_used_at),
                                    { passkey: 'Passkey 登录', master_token: '主口令登录', password: '密码登录' }[s.auth_method],
                                  ]
                                    .filter(Boolean)
                                    .map((part, idx) => (
                                      <span key={part} className="inline-flex items-center gap-x-2">
                                        {idx > 0 && <span aria-hidden="true">·</span>}
                                        <span>{part}</span>
                                      </span>
                                    ))}
                                </span>
                                {parsed.hasRawUa && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedUaIds((prev) => ({
                                        ...prev,
                                        [s.id]: !prev[s.id],
                                      }))
                                    }
                                    className="btn-tactile btn-touch px-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] underline underline-offset-2 cursor-pointer inline-flex items-center"
                                  >
                                    {uaOpen ? '收起设备详情' : '查看设备详情'}
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="shrink-0">
                            {confirming ? (
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => void handleRevokeSession(s.id)}
                                  className="btn-secondary h-10 md:h-8 px-4 text-sm cursor-pointer"
                                >
                                  确认退出
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRevokeId(null)}
                                  className="btn-secondary h-10 md:h-8 px-3 text-sm cursor-pointer"
                                >
                                  取消
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmRevokeId(s.id)}
                                className="btn-secondary h-10 md:h-8 px-4 text-sm cursor-pointer"
                              >
                                {s.is_current ? '退出本机' : '退出该设备'}
                              </button>
                            )}
                          </div>
                        </div>

                        {uaOpen && (
                          <div className="ml-12 rounded-[var(--radius-control)] bg-[var(--bg-surface)] px-3 py-2 text-sm font-mono text-[var(--text-secondary)] break-all">
                            {s.label}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>}
          </div>
        )}
      </div>
      {confirmProvider && isActive && section === 'providers' && protocol && (
        <ConfirmProviderSave provider={provId.trim()} protocol={protocol} endpoint={baseURL.trim()}
          replacesKey={Boolean(apiKey.trim())} cancel={() => setConfirmProvider(false)}
          confirm={() => void handleSaveProvider()} />
      )}
    </div>
  );
}
