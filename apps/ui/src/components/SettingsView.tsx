import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Fingerprint,
  KeyRound,
  Laptop,
  Plus,
  Route,
  Save,
  Trash2,
} from 'lucide-react';
import type {
  LlmProtocol,
  LlmProviderPublicDto,
  LlmRole,
  LlmRoleRouteDto,
} from '@my-agent/shared';
import { api, type AuthSessionMeta, type PasskeyCredentialMeta } from '../lib/api';
import { isPasskeySupported, registerPasskey } from '../lib/webauthn';

const ROLES: Array<{ role: LlmRole; label: string; desc: string }> = [
  { role: 'main_ops', label: 'main_ops', desc: '抠抠主对话、排障与复杂规划' },
  { role: 'fast_worker', label: 'fast_worker', desc: '异常分析与后台子任务' },
  { role: 'memory_dream', label: 'memory_dream', desc: '记忆压缩与 L4 夜间整理' },
  { role: 'pet_social', label: 'pet_social', desc: '抠抠日常与吐槽软广文案' },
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

export function SettingsView() {
  const [section, setSection] = useState<'providers' | 'routes' | 'security'>('providers');
  const [providers, setProviders] = useState<LlmProviderPublicDto[]>([]);
  const [routes, setRoutes] = useState<LlmRoleRouteDto[]>([]);
  const [passkeys, setPasskeys] = useState<PasskeyCredentialMeta[]>([]);
  const [authSessions, setAuthSessions] = useState<AuthSessionMeta[]>([]);
  const [passkeyLabel, setPasskeyLabel] = useState('本机 Passkey');
  const [msg, setMsg] = useState('');

  // Provider form (default openai-compatible for third-party relays)
  const [provId, setProvId] = useState('openai_compat');
  const [protocol, setProtocol] = useState<LlmProtocol>('openai-compatible');
  const [baseURL, setBaseURL] = useState('https://api.deepseek.com/v1');
  const [apiKey, setApiKey] = useState('');
  const [autoProtocolHint, setAutoProtocolHint] = useState(false);

  // Role route drafts — ALL default promptCache: false to prevent third-party relay errors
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
      .catch(() => {});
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

  const handleBaseUrlChange = (nextUrl: string) => {
    setBaseURL(nextUrl);
    if (isThirdPartyBaseUrl(nextUrl) && protocol === 'openai') {
      setProtocol('openai-compatible');
      setAutoProtocolHint(true);
    } else if (!isThirdPartyBaseUrl(nextUrl)) {
      setAutoProtocolHint(false);
    }
  };

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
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
    setMsg(`已保存 Provider "${provId}"（Key 仅写入 brain.env）`);
    await refreshAll();
  };

  const handleSaveRoute = async (role: LlmRole) => {
    const d = routeDrafts[role];
    if (!d.providerId || !d.modelId) {
      setMsg(`请先为 ${role} 选择 Provider 并填写 Model ID`);
      return;
    }
    setMsg('');
    await api.upsertRoleRoute(role, {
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
    setMsg(`已更新 ${role} 路由槽位`);
    await refreshAll();
  };

  const handleEnrollPasskey = async () => {
    setMsg('');
    try {
      const created = await registerPasskey(passkeyLabel);
      setMsg(`Passkey "${created.label}" 已注册`);
      await refreshAll();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Passkey 注册失败');
    }
  };

  const handleDeletePasskey = async (id: string) => {
    await api.deletePasskey(id);
    setMsg('Passkey 已吊销');
    await refreshAll();
  };

  const handleRevokeSession = async (id: string) => {
    await api.revokeAuthSession(id);
    setMsg('目标设备会话已踢出');
    await refreshAll();
  };

  const hasSavedProvider = providers.some((p) => p.has_key);
  const hasMainOpsRoute = routes.some((r) => r.role === 'main_ops');

  return (
    <div className="h-full overflow-y-auto px-4 md:px-8 py-6">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Header + Apricot Segmented Switch */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-[var(--text-primary)]">设置</h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              模型凭证、四角色路由与设备安全
            </p>
          </div>

          <div className="inline-flex rounded-full bg-[var(--bg-sidebar)] border border-[var(--border)] p-1 text-xs">
            <button
              type="button"
              onClick={() => setSection('providers')}
              className={`px-3.5 py-1.5 rounded-full inline-flex items-center gap-1.5 transition cursor-pointer ${
                section === 'providers'
                  ? 'bg-white text-[var(--text-primary)] font-semibold shadow-sm'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5 text-[var(--coral)]" />
              模型凭证
            </button>
            <button
              type="button"
              onClick={() => setSection('routes')}
              className={`px-3.5 py-1.5 rounded-full inline-flex items-center gap-1.5 transition cursor-pointer ${
                section === 'routes'
                  ? 'bg-white text-[var(--text-primary)] font-semibold shadow-sm'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Route className="h-3.5 w-3.5 text-[var(--gold-deep)]" />
              角色路由
              <span className="font-mono text-[10px] text-[var(--text-muted)]">
                {routes.length}/4
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSection('security')}
              className={`px-3.5 py-1.5 rounded-full inline-flex items-center gap-1.5 transition cursor-pointer ${
                section === 'security'
                  ? 'bg-white text-[var(--text-primary)] font-semibold shadow-sm'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Fingerprint className="h-3.5 w-3.5 text-[var(--mint)]" />
              安全与设备
            </button>
          </div>
        </div>

        {/* Guardrail banner when provider exists but main_ops is still unbound */}
        {hasSavedProvider && !hasMainOpsRoute && (
          <div className="rounded-2xl bg-[var(--gold-soft)] border border-[var(--gold-border)] px-4 py-3 text-xs text-[var(--gold-deep)] flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 font-medium">
              <AlertCircle className="h-4 w-4 shrink-0" />
              已保存模型凭证，还差一步：前往「角色路由」为 <code className="font-mono">main_ops</code> 绑定模型即可开始对话
            </span>
            {section !== 'routes' && (
              <button
                type="button"
                onClick={() => setSection('routes')}
                className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-white border border-[var(--gold-border)] font-semibold text-[var(--gold-deep)] hover:bg-[var(--bg-soft)] transition cursor-pointer"
              >
                去绑定
                <ArrowRight className="h-3 w-3" />
              </button>
            )}
          </div>
        )}

        {msg && (
          <div className="rounded-2xl bg-[var(--mint-soft)] border border-[var(--mint-border)] px-4 py-2.5 text-xs text-[var(--mint)] font-medium">
            {msg}
          </div>
        )}

        {/* Section 1: Provider Pool */}
        {section === 'providers' && (
          <div className="grid lg:grid-cols-2 gap-4">
            <form
              onSubmit={handleSaveProvider}
              className="muse-card rounded-[22px] p-5 space-y-3.5"
            >
              <div className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                <Plus className="h-4 w-4 text-[var(--coral)]" />
                新增 / 更新 Provider
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    Provider ID
                  </label>
                  <input
                    value={provId}
                    onChange={(e) => setProvId(e.target.value)}
                    required
                    className="w-full h-9 rounded-xl bg-[var(--bg-soft)] border border-[var(--border)] px-3 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:bg-white focus:border-[var(--coral)]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">协议</label>
                  <select
                    value={protocol}
                    onChange={(e) => {
                      setProtocol(e.target.value as LlmProtocol);
                      setAutoProtocolHint(false);
                    }}
                    className="w-full h-9 rounded-xl bg-[var(--bg-soft)] border border-[var(--border)] px-3 text-xs text-[var(--text-primary)] focus:outline-none focus:bg-white focus:border-[var(--coral)]"
                  >
                    <option value="openai-compatible">openai-compatible（推荐中转）</option>
                    <option value="anthropic">anthropic</option>
                    <option value="google">google</option>
                    <option value="openai">openai（仅官方）</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                  Base URL（第三方中转自动切至 openai-compatible）
                </label>
                <input
                  value={baseURL}
                  onChange={(e) => handleBaseUrlChange(e.target.value)}
                  placeholder="https://api.deepseek.com/v1"
                  className="w-full h-9 rounded-xl bg-[var(--bg-soft)] border border-[var(--border)] px-3 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:bg-white focus:border-[var(--coral)]"
                />
                {autoProtocolHint && (
                  <p className="mt-1 text-[11px] text-[var(--gold-deep)]">
                    检测到第三方 Base URL，已自动选用 <code className="font-mono">openai-compatible</code> 协议防止接口不兼容。
                  </p>
                )}
              </div>

              <div>
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                  API Key（仅写入 brain.env，SQLite 不落明文）
                </label>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="sk-…"
                  className="w-full h-9 rounded-xl bg-[var(--bg-soft)] border border-[var(--border)] px-3 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:bg-white focus:border-[var(--coral)]"
                />
              </div>

              <button
                type="submit"
                className="h-9 px-4.5 rounded-full bg-[var(--coral)] hover:bg-[var(--coral-hover)] text-white font-semibold text-xs inline-flex items-center gap-1.5 shadow-sm transition cursor-pointer"
              >
                <Save className="h-3.5 w-3.5" />
                保存凭证
              </button>
            </form>

            <div className="muse-card rounded-[22px] p-5 space-y-3">
              <div className="text-sm font-semibold text-[var(--text-primary)]">
                已配置凭证 ({providers.length})
              </div>
              {providers.length === 0 ? (
                <div className="py-12 text-center text-xs text-[var(--text-muted)]">
                  暂未配置模型厂商
                </div>
              ) : (
                <div className="divide-y divide-[var(--border)] rounded-2xl bg-[var(--bg-soft)] border border-[var(--border)]">
                  {providers.map((p) => (
                    <div
                      key={p.id}
                      className="px-3.5 py-3 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-mono font-semibold text-[var(--text-primary)]">
                          {p.id}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)] truncate">
                          {p.protocol}
                          {p.base_url ? ` · ${p.base_url}` : ''}
                        </div>
                      </div>
                      <div className="text-right font-mono text-[11px] shrink-0">
                        <div
                          className={
                            p.has_key ? 'text-[var(--mint)] font-medium' : 'text-[var(--danger)]'
                          }
                        >
                          {p.masked_api_key || '未配置'}
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)]">{p.env_key_name}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Section 2: 4 Role Routes */}
        {section === 'routes' && (
          <div className="grid md:grid-cols-2 gap-4">
            {ROLES.map(({ role, label, desc }) => {
              const d = routeDrafts[role];
              const update = (patch: Partial<typeof d>) =>
                setRouteDrafts((prev) => ({ ...prev, [role]: { ...prev[role], ...patch } }));

              return (
                <div key={role} className="muse-card rounded-[22px] p-5 space-y-3">
                  <div>
                    <div className="inline-block px-2.5 py-0.5 rounded-full bg-[var(--coral-soft)] text-[var(--coral)] text-xs font-mono font-semibold">
                      {label}
                    </div>
                    <div className="text-xs text-[var(--text-secondary)] mt-1.5">{desc}</div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <select
                      value={d.providerId}
                      onChange={(e) => update({ providerId: e.target.value })}
                      className="h-9 rounded-xl bg-[var(--bg-soft)] border border-[var(--border)] px-2.5 text-xs text-[var(--text-primary)] focus:outline-none focus:bg-white focus:border-[var(--coral)]"
                    >
                      <option value="">主 Provider</option>
                      {providers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.id}
                        </option>
                      ))}
                    </select>
                    <input
                      value={d.modelId}
                      onChange={(e) => update({ modelId: e.target.value })}
                      placeholder="Model ID"
                      className="h-9 rounded-xl bg-[var(--bg-soft)] border border-[var(--border)] px-3 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:bg-white focus:border-[var(--coral)]"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <select
                      value={d.fallbackProviderId}
                      onChange={(e) => update({ fallbackProviderId: e.target.value })}
                      className="h-9 rounded-xl bg-[var(--bg-soft)] border border-[var(--border)] px-2.5 text-xs text-[var(--text-secondary)] focus:outline-none focus:bg-white focus:border-[var(--coral)]"
                    >
                      <option value="">Fallback (可选)</option>
                      {providers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.id}
                        </option>
                      ))}
                    </select>
                    <input
                      value={d.fallbackModelId}
                      onChange={(e) => update({ fallbackModelId: e.target.value })}
                      placeholder="Fallback Model"
                      className="h-9 rounded-xl bg-[var(--bg-soft)] border border-[var(--border)] px-3 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:bg-white focus:border-[var(--coral)]"
                    />
                  </div>

                  <div className="flex items-center justify-between pt-1">
                    <label
                      className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)] cursor-pointer"
                      title="仅官方 Anthropic 建议勾选，第三方中转站保持关闭"
                    >
                      <input
                        type="checkbox"
                        checked={d.promptCache}
                        onChange={(e) => update({ promptCache: e.target.checked })}
                        className="accent-[var(--coral)]"
                      />
                      Prompt Caching（仅官方 Anthropic）
                    </label>
                    <button
                      type="button"
                      onClick={() => void handleSaveRoute(role)}
                      className="h-8 px-4 rounded-full bg-[var(--bg-sidebar)] hover:bg-[var(--bg-hover)] border border-[var(--border)] text-[var(--text-primary)] text-xs font-semibold transition cursor-pointer"
                    >
                      保存
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Section 3: Passkeys & Active Device Sessions */}
        {section === 'security' && (
          <div className="space-y-4">
            <div className="muse-card rounded-[22px] p-5 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                    <Fingerprint className="h-4 w-4 text-[var(--coral)]" />
                    Passkey 免密认证
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                    绑定 TouchID、Windows Hello 或安卓生物识别凭据
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    value={passkeyLabel}
                    onChange={(e) => setPasskeyLabel(e.target.value)}
                    placeholder="设备名称"
                    className="h-9 w-36 rounded-full bg-[var(--bg-soft)] border border-[var(--border)] px-3.5 text-xs text-[var(--text-primary)] focus:outline-none focus:bg-white focus:border-[var(--coral)]"
                  />
                  <button
                    type="button"
                    disabled={!isPasskeySupported()}
                    onClick={() => void handleEnrollPasskey()}
                    className="h-9 px-4 rounded-full bg-[var(--coral)] hover:bg-[var(--coral-hover)] disabled:opacity-40 text-white text-xs font-semibold shadow-sm transition cursor-pointer"
                  >
                    添加 Passkey
                  </button>
                </div>
              </div>

              {passkeys.length > 0 && (
                <div className="rounded-2xl bg-[var(--bg-soft)] border border-[var(--border)] divide-y divide-[var(--border)]">
                  {passkeys.map((pk) => (
                    <div
                      key={pk.credential_id}
                      className="px-4 py-3 flex items-center justify-between text-xs"
                    >
                      <div>
                        <span className="font-semibold text-[var(--text-primary)]">{pk.label}</span>
                        <span className="ml-2 font-mono text-[11px] text-[var(--text-muted)]">
                          signCount={pk.sign_count} · {new Date(pk.created_at).toLocaleDateString()}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDeletePasskey(pk.credential_id)}
                        className="p-1.5 rounded-full text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] transition cursor-pointer"
                        title="吊销"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="muse-card rounded-[22px] p-5 space-y-3.5">
              <div>
                <div className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                  <Laptop className="h-4 w-4 text-[var(--mint)]" />
                  已登录设备会话 ({authSessions.length})
                </div>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  每台设备使用独立随机 Session Token，支持随时单点踢出
                </p>
              </div>

              {authSessions.length > 0 && (
                <div className="rounded-2xl bg-[var(--bg-soft)] border border-[var(--border)] divide-y divide-[var(--border)]">
                  {authSessions.map((s) => (
                    <div
                      key={s.id}
                      className="px-4 py-3 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-[var(--text-primary)] truncate">
                            {s.label}
                          </span>
                          {s.is_current && (
                            <span className="px-2 py-0.5 rounded-full bg-[var(--mint-soft)] text-[var(--mint)] text-[10px] font-semibold">
                              当前设备
                            </span>
                          )}
                          <span className="px-2 py-0.5 rounded-full bg-white border border-[var(--border)] text-[var(--text-muted)] text-[10px] font-mono">
                            {s.auth_method}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-[var(--text-muted)] mt-0.5">
                          最近活跃 {new Date(s.last_used_at).toLocaleString()}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRevokeSession(s.id)}
                        className="p-1.5 rounded-full text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] transition cursor-pointer shrink-0"
                        title="踢出该设备"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
