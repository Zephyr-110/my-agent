import { useEffect, useState } from 'react';
import { Fingerprint, KeyRound, Laptop, Plus, Save, Sliders, Trash2 } from 'lucide-react';
import type {
  LlmProtocol,
  LlmProviderPublicDto,
  LlmRole,
  LlmRoleRouteDto,
} from '@my-agent/shared';
import { api, type AuthSessionMeta, type PasskeyCredentialMeta } from '../lib/api';
import { isPasskeySupported, registerPasskey } from '../lib/webauthn';

const ROLES: Array<{ role: LlmRole; label: string; desc: string }> = [
  { role: 'main_ops', label: 'main_ops', desc: '主对话、服务器排障、复杂规划' },
  { role: 'fast_worker', label: 'fast_worker', desc: '定时异常分析、简单后台子任务' },
  { role: 'memory_dream', label: 'memory_dream', desc: 'Pre-Compaction Flush 与 L4 夜间 Dreaming' },
  { role: 'pet_social', label: 'pet_social', desc: '电子宠物日常与吐槽接单软广文案' },
];

export function SettingsView() {
  const [providers, setProviders] = useState<LlmProviderPublicDto[]>([]);
  const [routes, setRoutes] = useState<LlmRoleRouteDto[]>([]);
  const [passkeys, setPasskeys] = useState<PasskeyCredentialMeta[]>([]);
  const [authSessions, setAuthSessions] = useState<AuthSessionMeta[]>([]);
  const [passkeyLabel, setPasskeyLabel] = useState('本机 Passkey');
  const [msg, setMsg] = useState('');

  // Provider form
  const [provId, setProvId] = useState('openai_compat');
  const [protocol, setProtocol] = useState<LlmProtocol>('openai-compatible');
  const [baseURL, setBaseURL] = useState('https://api.deepseek.com/v1');
  const [apiKey, setApiKey] = useState('');

  // Role route drafts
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
      promptCache: true,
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

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    await api.upsertProvider(provId.trim(), {
      protocol,
      baseURL: baseURL.trim() || undefined,
      apiKey: apiKey.trim() || undefined,
    });
    setApiKey('');
    setMsg(`Provider "${provId}" 已保存（API Key 写入 brain.env，SQLite 不存明文）`);
    await refreshAll();
  };

  const handleSaveRoute = async (role: LlmRole) => {
    const d = routeDrafts[role];
    if (!d.providerId || !d.modelId) {
      setMsg(`请为 ${role} 选择 Provider 并填写 Model ID`);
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
    setMsg(`角色路由 ${role} 已更新`);
    await refreshAll();
  };

  const handleEnrollPasskey = async () => {
    setMsg('');
    try {
      const created = await registerPasskey(passkeyLabel);
      setMsg(`Passkey "${created.label}" 注册成功，下次可直接指纹/面容登录！`);
      await refreshAll();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Passkey 注册失败');
    }
  };

  const handleDeletePasskey = async (id: string) => {
    await api.deletePasskey(id);
    setMsg('Passkey 凭据已吊销');
    await refreshAll();
  };

  const handleRevokeSession = async (id: string) => {
    await api.revokeAuthSession(id);
    setMsg('目标设备会话已单点吊销');
    await refreshAll();
  };

  return (
    <div className="h-full overflow-y-auto p-4 md:p-6 max-w-5xl mx-auto space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-zinc-100 flex items-center gap-2">
          <Sliders className="h-5 w-5 text-emerald-400" />
          多厂商模型路由与安全凭据
        </h2>
        <p className="text-xs text-zinc-400 mt-0.5">
          统一支持 Anthropic、Google、OpenAI 及 OpenAI-Compatible（DeepSeek / Qwen / Kimi / OpenRouter / 中转站）
        </p>
      </div>

      {msg && (
        <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-3.5 py-2 text-xs text-emerald-200">
          {msg}
        </div>
      )}

      {/* Provider Pool */}
      <div className="grid lg:grid-cols-2 gap-4">
        <form
          onSubmit={handleSaveProvider}
          className="rounded-2xl border border-zinc-800/80 bg-zinc-900/50 p-4 space-y-3"
        >
          <div className="text-sm font-semibold text-zinc-100 flex items-center gap-1.5">
            <Plus className="h-4 w-4 text-emerald-400" />
            新增 / 更新 Provider 凭证
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">Provider ID</label>
              <input
                value={provId}
                onChange={(e) => setProvId(e.target.value)}
                required
                className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-100 font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">协议</label>
              <select
                value={protocol}
                onChange={(e) => setProtocol(e.target.value as LlmProtocol)}
                className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-100"
              >
                <option value="anthropic">anthropic</option>
                <option value="google">google</option>
                <option value="openai">openai</option>
                <option value="openai-compatible">openai-compatible</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-[11px] text-zinc-400 mb-1">
              Base URL（官方默认可留空，兼容中转站必填）
            </label>
            <input
              value={baseURL}
              onChange={(e) => setBaseURL(e.target.value)}
              placeholder="https://api.deepseek.com/v1"
              className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-100 font-mono"
            />
          </div>
          <div>
            <label className="block text-[11px] text-zinc-400 mb-1">
              API Key（仅写入受保护的 brain.env，更新其它字段时可留空）
            </label>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="sk-..."
              className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-100 font-mono"
            />
          </div>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-xs cursor-pointer"
          >
            <Save className="h-3.5 w-3.5" />
            保存凭证
          </button>
        </form>

        <div className="rounded-2xl border border-zinc-800/80 bg-zinc-900/50 p-4 space-y-2.5">
          <div className="text-sm font-semibold text-zinc-100 flex items-center gap-1.5">
            <KeyRound className="h-4 w-4 text-amber-400" />
            已配置 Provider ({providers.length})
          </div>
          {providers.length === 0 ? (
            <div className="text-xs text-zinc-500 py-6 text-center">
              暂未配置任何模型厂商，请在左侧新增
            </div>
          ) : (
            providers.map((p) => (
              <div
                key={p.id}
                className="rounded-xl bg-zinc-950 border border-zinc-800 p-3 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-mono text-zinc-100 font-semibold">{p.id}</div>
                  <div className="text-[11px] text-zinc-500 truncate">
                    {p.protocol} {p.base_url ? `· ${p.base_url}` : ''}
                  </div>
                </div>
                <div className="text-right font-mono text-[11px] shrink-0">
                  <div className={p.has_key ? 'text-emerald-400' : 'text-red-400'}>
                    {p.masked_api_key || '未配置 Key'}
                  </div>
                  <div className="text-zinc-600">{p.env_key_name}</div>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* 4 Role Routing Slots */}
      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-zinc-200">
          四角色路由槽位 ({routes.length}/4 已配置)
        </h3>
        <div className="grid md:grid-cols-2 gap-3">
          {ROLES.map(({ role, label, desc }) => {
            const d = routeDrafts[role];
            const update = (patch: Partial<typeof d>) =>
              setRouteDrafts((prev) => ({ ...prev, [role]: { ...prev[role], ...patch } }));

            return (
              <div
                key={role}
                className="rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-4 space-y-2.5"
              >
                <div>
                  <div className="text-sm font-mono font-semibold text-emerald-300">{label}</div>
                  <div className="text-[11px] text-zinc-400">{desc}</div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={d.providerId}
                    onChange={(e) => update({ providerId: e.target.value })}
                    className="rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-100"
                  >
                    <option value="">选择主 Provider</option>
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.id}
                      </option>
                    ))}
                  </select>
                  <input
                    value={d.modelId}
                    onChange={(e) => update({ modelId: e.target.value })}
                    placeholder="主 Model ID"
                    className="rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-100 font-mono"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={d.fallbackProviderId}
                    onChange={(e) => update({ fallbackProviderId: e.target.value })}
                    className="rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-400"
                  >
                    <option value="">备用 Fallback (可选)</option>
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.id}
                      </option>
                    ))}
                  </select>
                  <input
                    value={d.fallbackModelId}
                    onChange={(e) => update({ fallbackModelId: e.target.value })}
                    placeholder="Fallback Model ID"
                    className="rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-100 font-mono"
                  />
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={d.promptCache}
                      onChange={(e) => update({ promptCache: e.target.checked })}
                      className="accent-emerald-500"
                    />
                    Prompt Caching
                  </label>
                  <button
                    onClick={() => void handleSaveRoute(role)}
                    className="px-3 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-medium cursor-pointer"
                  >
                    保存槽位
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Passkey / WebAuthn Security Management */}
      <div className="rounded-2xl border border-zinc-800/80 bg-zinc-900/50 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-zinc-100 flex items-center gap-1.5">
              <Fingerprint className="h-4 w-4 text-emerald-400" />
              Passkey 免密生物认证（WebAuthn）
            </div>
            <p className="text-xs text-zinc-400 mt-0.5">
              绑定本机 TouchID / Windows Hello / 安卓指纹，与 Master Token 双轨保护私人控制台
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              value={passkeyLabel}
              onChange={(e) => setPasskeyLabel(e.target.value)}
              placeholder="设备备注名"
              className="rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-100 w-36"
            />
            <button
              disabled={!isPasskeySupported()}
              onClick={() => void handleEnrollPasskey()}
              className="px-3.5 py-1.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 disabled:opacity-40 border border-emerald-500/40 text-emerald-200 text-xs font-semibold cursor-pointer"
            >
              添加 Passkey
            </button>
          </div>
        </div>

        {passkeys.length > 0 && (
          <div className="space-y-2 pt-1">
            {passkeys.map((pk) => (
              <div
                key={pk.credential_id}
                className="rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2 flex items-center justify-between text-xs"
              >
                <div>
                  <span className="font-medium text-zinc-100">{pk.label}</span>
                  <span className="text-[11px] text-zinc-500 ml-2 font-mono">
                    signCount={pk.sign_count} · {new Date(pk.created_at).toLocaleDateString()}
                  </span>
                </div>
                <button
                  onClick={() => void handleDeletePasskey(pk.credential_id)}
                  className="p-1.5 rounded-lg text-zinc-400 hover:text-red-400 hover:bg-red-500/10 cursor-pointer"
                  title="吊销 Passkey"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Active Per-Device Sessions */}
      <div className="rounded-2xl border border-zinc-800/80 bg-zinc-900/50 p-4 space-y-3">
        <div>
          <div className="text-sm font-semibold text-zinc-100 flex items-center gap-1.5">
            <Laptop className="h-4 w-4 text-sky-400" />
            已登录设备会话 ({authSessions.length})
          </div>
          <p className="text-xs text-zinc-400 mt-0.5">
            每台设备签发独立随机 Session Token（SQLite 仅存 SHA-256 哈希），支持随时单点踢出
          </p>
        </div>
        {authSessions.length > 0 && (
          <div className="space-y-2">
            {authSessions.map((s) => (
              <div
                key={s.id}
                className="rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-zinc-100 truncate">{s.label}</span>
                    {s.is_current && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-mono">
                        当前设备
                      </span>
                    )}
                    <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 text-[10px] font-mono">
                      {s.auth_method}
                    </span>
                  </div>
                  <div className="text-[11px] text-zinc-500 font-mono">
                    最近活跃：{new Date(s.last_used_at).toLocaleString()}
                  </div>
                </div>
                <button
                  onClick={() => void handleRevokeSession(s.id)}
                  className="p-1.5 rounded-lg text-zinc-400 hover:text-red-400 hover:bg-red-500/10 cursor-pointer shrink-0"
                  title="单点踢出该设备"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
