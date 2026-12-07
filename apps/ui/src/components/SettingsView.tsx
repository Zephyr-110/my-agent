import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Fingerprint,
  KeyRound,
  Laptop,
  Moon,
  Plug,
  Route,
  Save,
  Smartphone,
  Sparkles,
  Zap,
} from 'lucide-react';
import type {
  LlmProtocol,
  LlmProviderPublicDto,
  LlmRole,
  LlmRoleRouteDto,
} from '@my-agent/shared';
import { api, type AuthSessionMeta, type PasskeyCredentialMeta } from '../lib/api';
import { isPasskeySupported, registerPasskey } from '../lib/webauthn';
import { PageHeader, SegmentedTabs } from './PageHeader';

export type SettingsSection = 'providers' | 'routes' | 'security';

interface SettingsViewProps {
  activeSection?: SettingsSection;
  onSectionChange?: (section: SettingsSection) => void;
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
    desc: '营业模式下的社媒文案、吐槽软广与评论互动',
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
    baseURL: 'https://',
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
  return `最后活跃 ${new Date(ts).toLocaleDateString()}`;
}

export function SettingsView({ activeSection, onSectionChange }: SettingsViewProps) {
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
  const [passkeyLabel, setPasskeyLabel] = useState('本机 Passkey');
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  // Provider form
  const [provId, setProvId] = useState('deepseek');
  const [protocol, setProtocol] = useState<LlmProtocol>('openai-compatible');
  const [baseURL, setBaseURL] = useState('https://api.deepseek.com/v1');
  const [apiKey, setApiKey] = useState('');
  const [autoProtocolHint, setAutoProtocolHint] = useState(false);
  const [showAdvancedHelp, setShowAdvancedHelp] = useState(false);
  const [savingProvider, setSavingProvider] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [testResult, setTestResult] = useState<{ reachable: boolean; message: string } | null>(
    null
  );

  // Role route drafts — ALL default promptCache: false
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
    },
    fast_worker: {
      providerId: '',
      modelId: '',
      fallbackProviderId: '',
      fallbackModelId: '',
      temperature: '0.2',
      maxTokens: '2048',
      promptCache: false,
    },
    memory_dream: {
      providerId: '',
      modelId: '',
      fallbackProviderId: '',
      fallbackModelId: '',
      temperature: '0.1',
      maxTokens: '4096',
      promptCache: false,
    },
    pet_social: {
      providerId: '',
      modelId: '',
      fallbackProviderId: '',
      fallbackModelId: '',
      temperature: '0.85',
      maxTokens: '1024',
      promptCache: false,
    },
  });

  // Security confirmations & UA expansion
  const [expandedUaIds, setExpandedUaIds] = useState<Record<string, boolean>>({});
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [confirmPasskeyId, setConfirmPasskeyId] = useState<string | null>(null);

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
        };
      }
      return next;
    });
  };

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.getModelSettings(), api.listPasskeys(), api.listAuthSessions()])
      .then(([modelsData, pks, sessions]) => {
        if (cancelled) return;
        applyModelData(modelsData);
        setPasskeys(pks);
        setAuthSessions(sessions);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshAll = async () => {
    const [modelsData, pks, sessions] = await Promise.all([
      api.getModelSettings(),
      api.listPasskeys(),
      api.listAuthSessions(),
    ]);
    applyModelData(modelsData);
    setPasskeys(pks);
    setAuthSessions(sessions);
  };

  const applyPreset = (preset: (typeof PROVIDER_PRESETS)[number]) => {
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

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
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
        text: err instanceof Error ? err.message : '保存失败，请检查表单内容',
      });
    } finally {
      setSavingProvider(false);
    }
  };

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
          });
        })
      );
      setMsg({ tone: 'success', text: `已全部保存 ${readyRoles.length} 个角色的模型分配` });
      await refreshAll();
    } catch (err) {
      setMsg({
        tone: 'error',
        text: err instanceof Error ? err.message : '保存角色路由失败',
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
        text: err instanceof Error ? err.message : 'Passkey 添加失败',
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

  const hasSavedProvider = providers.some((p) => p.has_key);
  const hasMainOpsRoute = routes.some((r) => r.role === 'main_ops');
  const configuredDraftCount = ROLES.filter(
    ({ role }) => routeDrafts[role].providerId && routeDrafts[role].modelId.trim()
  ).length;

  return (
    <div className="h-full overflow-y-auto px-4 md:px-8 py-6">
      <div className="max-w-4xl mx-auto space-y-5">
        <PageHeader
          title="设置"
          description="配置大模型服务商、角色模型分工与设备登录安全"
          tabs={
            <SegmentedTabs
              activeKey={section}
              onChange={setSection}
              items={[
                {
                  key: 'providers',
                  label: '模型凭证',
                  badge: loading ? '…' : providers.length,
                  icon: <KeyRound className="h-3.5 w-3.5" />,
                },
                {
                  key: 'routes',
                  label: '角色路由',
                  badge: loading ? '…' : `${routes.length}/4`,
                  icon: <Route className="h-3.5 w-3.5" />,
                },
                {
                  key: 'security',
                  label: '安全与设备',
                  badge: loading ? '…' : authSessions.length,
                  icon: <Fingerprint className="h-3.5 w-3.5" />,
                },
              ]}
            />
          }
        />

        {/* Guardrail banner when provider exists but main_ops is still unbound */}
        {!loading && hasSavedProvider && !hasMainOpsRoute && (
          <div className="rounded-2xl bg-[var(--warning-soft)] border border-[var(--warning-border)] px-4 py-3 text-xs text-[var(--warning)] flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 font-medium">
              <AlertCircle className="h-4 w-4 shrink-0" />
              模型凭证已保存，还差最后一步：去「角色路由」给主对话选好模型就能开聊
            </span>
            {section !== 'routes' && (
              <button
                type="button"
                onClick={() => setSection('routes')}
                className="btn-secondary inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs cursor-pointer"
              >
                去分配模型
                <ArrowRight className="h-3 w-3" />
              </button>
            )}
          </div>
        )}

        {msg && (
          <div
            className={`rounded-2xl border px-4 py-2.5 text-xs font-medium ${
              msg.tone === 'error'
                ? 'bg-[var(--danger-soft)] border-[var(--danger-border)] text-[var(--danger)]'
                : 'bg-[var(--success-soft)] border-[var(--success-border)] text-[var(--success)]'
            }`}
          >
            {msg.text}
          </div>
        )}

        {/* Section 1: Provider Pool + 0-Config 3-Step Wizard */}
        {section === 'providers' && (
          <div className="space-y-4">
            {!loading && providers.length === 0 && (
              <div className="muse-card rounded-2xl p-5 space-y-3">
                <div className="text-sm font-bold text-[var(--text-primary)]">
                  首次接入大模型 · 三步完成配置
                </div>
                <div className="grid sm:grid-cols-3 gap-2.5 text-xs">
                  <div className="rounded-xl bg-[var(--bg-soft)] border border-[var(--border)] px-3.5 py-2.5">
                    <div className="font-bold text-[var(--text-primary)]">1. 选服务商</div>
                    <div className="text-[var(--text-secondary)] mt-0.5">
                      点下方快捷预设，自动填好协议和地址
                    </div>
                  </div>
                  <div className="rounded-xl bg-[var(--bg-soft)] border border-[var(--border)] px-3.5 py-2.5">
                    <div className="font-bold text-[var(--text-primary)]">2. 填密钥</div>
                    <div className="text-[var(--text-secondary)] mt-0.5">
                      粘贴 API Key，服务端安全落盘
                    </div>
                  </div>
                  <div className="rounded-xl bg-[var(--bg-soft)] border border-[var(--border)] px-3.5 py-2.5">
                    <div className="font-bold text-[var(--text-primary)]">3. 测试并保存</div>
                    <div className="text-[var(--text-secondary)] mt-0.5">
                      先点测试连接确认可用，再保存
                    </div>
                  </div>
                </div>
              </div>
            )}

            <div className="grid lg:grid-cols-5 gap-4">
              {/* Form (3 cols wide for comfortable inputs & full protocol text) */}
              <form
                onSubmit={handleSaveProvider}
                className="lg:col-span-3 muse-card rounded-2xl p-5 space-y-4"
              >
                <div className="space-y-2">
                  <div className="text-sm font-bold text-[var(--text-primary)]">
                    添加或更新服务商
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {PROVIDER_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => applyPreset(preset)}
                        className={`px-3 py-1 rounded-full text-xs border transition cursor-pointer ${
                          provId === preset.id
                            ? 'bg-[var(--text-primary)] border-[var(--text-primary)] text-white font-semibold'
                            : 'bg-[var(--bg-soft)] border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                      服务商名字
                    </label>
                    <input
                      value={provId}
                      onChange={(e) => setProvId(e.target.value)}
                      placeholder="例如 deepseek 或 my_relay"
                      required
                      className="w-full h-10 rounded-xl bg-[var(--bg-soft)] border border-[var(--border-strong)] px-3 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:bg-white focus:border-[var(--primary)]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                      接口协议
                    </label>
                    <select
                      value={protocol}
                      onChange={(e) => {
                        setProtocol(e.target.value as LlmProtocol);
                        setAutoProtocolHint(false);
                        setTestResult(null);
                      }}
                      className="w-full h-10 rounded-xl bg-[var(--bg-soft)] border border-[var(--border-strong)] px-3 text-xs text-[var(--text-primary)] focus:outline-none focus:bg-white focus:border-[var(--primary)]"
                    >
                      <option value="openai-compatible">OpenAI 兼容协议</option>
                      <option value="anthropic">Anthropic 协议</option>
                      <option value="google">Google Gemini 协议</option>
                      <option value="openai">OpenAI 官方协议</option>
                    </select>
                    <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                      {autoProtocolHint
                        ? '已自动切换为 OpenAI 兼容协议，避免第三方中转站报错'
                        : '绝大多数中转站与国产模型选「OpenAI 兼容协议」'}
                    </p>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    接口地址（官方默认可留空）
                  </label>
                  <input
                    value={baseURL}
                    onChange={(e) => handleBaseUrlChange(e.target.value)}
                    placeholder="https://api.deepseek.com/v1"
                    className="w-full h-10 rounded-xl bg-[var(--bg-soft)] border border-[var(--border-strong)] px-3 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:bg-white focus:border-[var(--primary)]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    API 密钥
                  </label>
                  <input
                    type="password"
                    value={apiKey}
                    onChange={(e) => {
                      setApiKey(e.target.value);
                      setTestResult(null);
                    }}
                    placeholder="sk-…"
                    className="w-full h-10 rounded-xl bg-[var(--bg-soft)] border border-[var(--border-strong)] px-3 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:bg-white focus:border-[var(--primary)]"
                  />
                </div>

                {testResult && (
                  <div
                    className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-start gap-2 ${
                      testResult.reachable
                        ? 'bg-[var(--success-soft)] border-[var(--success-border)] text-[var(--success)]'
                        : 'bg-[var(--danger-soft)] border-[var(--danger-border)] text-[var(--danger)]'
                    }`}
                  >
                    {testResult.reachable ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    )}
                    <span>{testResult.message}</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={testingConn}
                    onClick={() => void handleTestConnection()}
                    className="btn-secondary h-10 px-4 rounded-full text-xs inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Plug className="h-3.5 w-3.5" />
                    {testingConn ? '正在测试…' : '测试连接'}
                  </button>

                  <button
                    type="submit"
                    disabled={savingProvider || !provId.trim()}
                    className="btn-primary h-10 px-5 rounded-full text-xs inline-flex items-center gap-1.5 shadow-sm cursor-pointer"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {savingProvider ? '保存中…' : '保存凭证'}
                  </button>
                </div>

                {/* Technical hints tucked into collapsible Advanced Help */}
                <div className="pt-2 border-t border-[var(--border)]">
                  <button
                    type="button"
                    onClick={() => setShowAdvancedHelp((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-secondary)] cursor-pointer"
                  >
                    <span>高级说明（密钥存储与隔离机制）</span>
                    {showAdvancedHelp ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                  {showAdvancedHelp && (
                    <p className="mt-2 text-xs text-[var(--text-secondary)] leading-relaxed bg-[var(--bg-soft)] rounded-xl p-3 border border-[var(--border)]">
                      API 密钥只写入服务端受保护的 <code className="font-mono">brain.env</code> 环境变量文件，SQLite 数据库仅保存服务商标识、接口地址与环境变量名，不会落盘明文密钥，也不会被终端子进程读取。
                    </p>
                  )}
                </div>
              </form>

              {/* Saved Providers List (2 cols) */}
              <div className="lg:col-span-2 muse-card rounded-2xl p-5 space-y-3">
                <div className="text-sm font-bold text-[var(--text-primary)]">
                  已保存的服务商（{loading ? '…' : providers.length}）
                </div>
                {loading ? (
                  <div className="space-y-2.5">
                    <div className="skeleton h-14 rounded-xl" />
                    <div className="skeleton h-14 rounded-xl" />
                  </div>
                ) : providers.length === 0 ? (
                  <div className="py-10 text-center text-xs text-[var(--text-secondary)] leading-relaxed">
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
                          setProtocol(p.protocol);
                          setBaseURL(p.base_url ?? '');
                          setApiKey('');
                          setTestResult(null);
                        }}
                        className="w-full text-left rounded-xl bg-[var(--bg-soft)] hover:bg-white border border-[var(--border)] hover:border-[var(--border-strong)] px-3.5 py-3 transition cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-[var(--text-primary)] font-mono">
                            {p.id}
                          </span>
                          <span
                            className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${
                              p.has_key
                                ? 'bg-[var(--success-soft)] text-[var(--success)]'
                                : 'bg-[var(--danger-soft)] text-[var(--danger)]'
                            }`}
                          >
                            {p.has_key ? '密钥已配置' : '缺少密钥'}
                          </span>
                        </div>
                        <div className="text-[11px] text-[var(--text-secondary)] mt-1 truncate">
                          {p.protocol}
                          {p.base_url ? ` · ${p.base_url}` : ''}
                        </div>
                        {p.masked_api_key && (
                          <div className="text-[11px] font-mono text-[var(--text-muted)] mt-0.5">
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

        {/* Section 2: 4 Role Routes — Human-First Titles + Single "全部保存" Button */}
        {section === 'routes' && (
          <div className="space-y-4">
            <div className="muse-card rounded-2xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-[var(--text-secondary)]">
                为不同场景分配模型（至少配置「主对话与运维排障」即可开始聊天，其余未配角色会自动复用主对话模型）
              </div>
              <button
                type="button"
                disabled={savingRoutes || configuredDraftCount === 0}
                onClick={() => void handleSaveAllRoutes()}
                className="btn-primary h-9 px-5 rounded-full text-xs inline-flex items-center gap-1.5 shadow-sm cursor-pointer shrink-0"
              >
                <Save className="h-3.5 w-3.5" />
                {savingRoutes ? '保存中…' : '全部保存'}
              </button>
            </div>

            <div className="grid md:grid-cols-2 gap-4">
              {ROLES.map(({ role, title, desc, icon: Icon }) => {
                const d = routeDrafts[role];
                const update = (patch: Partial<typeof d>) =>
                  setRouteDrafts((prev) => ({ ...prev, [role]: { ...prev[role], ...patch } }));

                return (
                  <div key={role} className="muse-card rounded-2xl p-5 space-y-3.5">
                    <div className="flex items-start gap-3">
                      <span className="h-9 w-9 rounded-xl bg-[var(--bg-soft)] border border-[var(--border)] text-[var(--primary)] flex items-center justify-center shrink-0">
                        <Icon className="h-4 w-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-baseline gap-2">
                          <h3 className="text-[14.5px] font-bold text-[var(--text-primary)]">
                            {title}
                          </h3>
                          <span className="text-[11px] font-mono text-[var(--text-muted)]">
                            {role}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--text-secondary)] mt-0.5">{desc}</p>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                          主服务商
                        </label>
                        <select
                          value={d.providerId}
                          onChange={(e) => update({ providerId: e.target.value })}
                          className="w-full h-9 rounded-xl bg-[var(--bg-soft)] border border-[var(--border-strong)] px-2.5 text-xs text-[var(--text-primary)] focus:outline-none focus:bg-white focus:border-[var(--primary)]"
                        >
                          <option value="">请选择服务商</option>
                          {providers.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.id}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                          模型名称
                        </label>
                        <input
                          value={d.modelId}
                          onChange={(e) => update({ modelId: e.target.value })}
                          placeholder="如 deepseek-chat"
                          className="w-full h-9 rounded-xl bg-[var(--bg-soft)] border border-[var(--border-strong)] px-3 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:bg-white focus:border-[var(--primary)]"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <select
                        value={d.fallbackProviderId}
                        onChange={(e) => update({ fallbackProviderId: e.target.value })}
                        className="h-9 rounded-xl bg-[var(--bg-soft)] border border-[var(--border)] px-2.5 text-xs text-[var(--text-secondary)] focus:outline-none focus:bg-white focus:border-[var(--primary)]"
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
                        className="h-9 rounded-xl bg-[var(--bg-soft)] border border-[var(--border)] px-3 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:bg-white focus:border-[var(--primary)]"
                      />
                    </div>

                    <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer pt-0.5">
                      <input
                        type="checkbox"
                        checked={d.promptCache}
                        onChange={(e) => update({ promptCache: e.target.checked })}
                        className="accent-[var(--primary)]"
                      />
                      启用 Prompt Caching（仅 Anthropic 官方接口支持）
                    </label>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Section 3: Passkeys & Humanized Device Sessions */}
        {section === 'security' && (
          <div className="space-y-4">
            <div className="muse-card rounded-2xl p-5 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                    <Fingerprint className="h-4 w-4 text-[var(--primary)]" />
                    Passkey 免密登录
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                    绑定 TouchID、Windows Hello 或手机指纹/面容，下次无需输入主口令
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    value={passkeyLabel}
                    onChange={(e) => setPasskeyLabel(e.target.value)}
                    placeholder="设备名称"
                    className="h-9 w-36 rounded-full bg-[var(--bg-soft)] border border-[var(--border-strong)] px-3.5 text-xs text-[var(--text-primary)] focus:outline-none focus:bg-white focus:border-[var(--primary)]"
                  />
                  <button
                    type="button"
                    disabled={!isPasskeySupported()}
                    onClick={() => void handleEnrollPasskey()}
                    className="btn-primary h-9 px-4 rounded-full text-xs cursor-pointer"
                  >
                    添加 Passkey
                  </button>
                </div>
              </div>

              {passkeys.length > 0 && (
                <div className="rounded-2xl bg-[var(--bg-soft)] border border-[var(--border)] divide-y divide-[var(--border)]">
                  {passkeys.map((pk) => {
                    const confirming = confirmPasskeyId === pk.credential_id;
                    return (
                      <div
                        key={pk.credential_id}
                        className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div>
                          <span className="font-semibold text-[var(--text-primary)]">
                            {pk.label}
                          </span>
                          <span className="ml-2 text-[var(--text-secondary)]">
                            添加于 {new Date(pk.created_at).toLocaleDateString()}
                          </span>
                        </div>

                        {confirming ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleDeletePasskey(pk.credential_id)}
                              className="btn-danger h-7 px-3 rounded-full text-[11px] cursor-pointer"
                            >
                              确认吊销
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmPasskeyId(null)}
                              className="btn-secondary h-7 px-2.5 rounded-full text-[11px] cursor-pointer"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmPasskeyId(pk.credential_id)}
                            className="btn-danger-outline h-7 px-3 rounded-full text-[11px] cursor-pointer"
                          >
                            吊销凭据
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="muse-card rounded-2xl p-5 space-y-3.5">
              <div>
                <div className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                  <Laptop className="h-4 w-4 text-[var(--success)]" />
                  已登录设备（{loading ? '…' : authSessions.length}）
                </div>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  每台设备使用独立登录凭据，发现陌生设备可随时将其退出
                </p>
              </div>

              {authSessions.length > 0 && (
                <div className="rounded-2xl bg-[var(--bg-soft)] border border-[var(--border)] divide-y divide-[var(--border)]">
                  {authSessions.map((s) => {
                    const parsed = parseDeviceLabel(s.label);
                    const DeviceIcon = parsed.isMobile ? Smartphone : Laptop;
                    const uaOpen = Boolean(expandedUaIds[s.id]);
                    const confirming = confirmRevokeId === s.id;

                    return (
                      <div key={s.id} className="px-4 py-3.5 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-start gap-3 min-w-0">
                            <span className="h-9 w-9 rounded-xl bg-white border border-[var(--border)] text-[var(--text-secondary)] flex items-center justify-center shrink-0 mt-0.5">
                              <DeviceIcon className="h-4 w-4" />
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-sm font-bold text-[var(--text-primary)]">
                                  {parsed.title}
                                </span>
                                {s.is_current && (
                                  <span className="px-2 py-0.5 rounded-full bg-[var(--success-soft)] text-[var(--success)] text-[11px] font-semibold">
                                    当前设备
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-[var(--text-secondary)] mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                <span>{formatRelativeTime(s.last_used_at)}</span>
                                <span>·</span>
                                <span>
                                  {s.auth_method === 'passkey' ? 'Passkey 登录' : '主口令登录'}
                                </span>
                                {parsed.hasRawUa && (
                                  <>
                                    <span>·</span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedUaIds((prev) => ({
                                          ...prev,
                                          [s.id]: !prev[s.id],
                                        }))
                                      }
                                      className="text-[var(--text-muted)] hover:text-[var(--text-primary)] underline underline-offset-2 cursor-pointer"
                                    >
                                      {uaOpen ? '收起设备详情' : '查看设备详情'}
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="shrink-0">
                            {confirming ? (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleRevokeSession(s.id)}
                                  className="btn-danger h-8 px-3.5 rounded-full text-xs cursor-pointer"
                                >
                                  确认退出
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRevokeId(null)}
                                  className="btn-secondary h-8 px-3 rounded-full text-xs cursor-pointer"
                                >
                                  取消
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmRevokeId(s.id)}
                                className="btn-danger-outline h-8 px-3.5 rounded-full text-xs cursor-pointer"
                              >
                                {s.is_current ? '退出本机' : '退出该设备'}
                              </button>
                            )}
                          </div>
                        </div>

                        {uaOpen && (
                          <div className="ml-12 rounded-xl bg-white border border-[var(--border)] px-3 py-2 text-[11px] font-mono text-[var(--text-secondary)] break-all">
                            {s.label}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
