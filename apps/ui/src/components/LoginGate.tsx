import { useEffect, useState } from 'react';
import { Fingerprint, KeyRound, Server, ShieldCheck } from 'lucide-react';
import { api, getStoredBaseUrl, setStoredBaseUrl } from '../lib/api';
import { isPasskeySupported, loginWithPasskey } from '../lib/webauthn';

interface LoginGateProps {
  onAuthenticated: () => void;
}

export function LoginGate({ onAuthenticated }: LoginGateProps) {
  const [token, setToken] = useState('');
  const [baseUrl, setBaseUrl] = useState(getStoredBaseUrl());
  const [loading, setLoading] = useState(false);
  const [passkeyEnabled, setPasskeyEnabled] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    if (!isPasskeySupported()) return;
    api
      .passkeyStatus()
      .then((res) => {
        if (!cancelled) setPasskeyEnabled(res.enabled);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      setStoredBaseUrl(baseUrl);
      await api.login(token.trim());
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setLoading(false);
    }
  };

  const handlePasskey = async () => {
    setError('');
    setLoading(true);
    try {
      setStoredBaseUrl(baseUrl);
      await loginWithPasskey();
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Passkey 验证失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-zinc-950 flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl border border-zinc-800/80 bg-zinc-900/70 backdrop-blur-xl p-7 shadow-2xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="h-11 w-11 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-zinc-100 tracking-tight">
              My Agent 控制台
            </h1>
            <p className="text-xs text-zinc-400">
              2C4G 自托管服务器管家 · 个人助手 · 电子宠物
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-zinc-400 mb-1.5">
              Master Token
            </label>
            <div className="relative">
              <KeyRound className="h-4 w-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="输入 /etc/my-agent/brain.env 中的 MASTER_TOKEN"
                required
                className="w-full rounded-xl bg-zinc-950 border border-zinc-800 pl-9 pr-3 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-emerald-500/60"
              />
            </div>
            <p className="text-[11px] text-zinc-500 mt-1">
              本地开发默认口令：<code className="text-zinc-400">dev-master-token</code>
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-400 mb-1.5">
              服务端地址（Web 同域留空，安卓 APK 填域名）
            </label>
            <div className="relative">
              <Server className="h-4 w-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="例如 https://agent.yourdomain.com（默认同源）"
                className="w-full rounded-xl bg-zinc-950 border border-zinc-800 pl-9 pr-3 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-emerald-500/60"
              />
            </div>
          </div>

          {error && (
            <div className="rounded-lg bg-red-500/10 border border-red-500/30 px-3 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading || !token.trim()}
            className="w-full rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-zinc-950 font-semibold text-sm py-2.5 transition cursor-pointer"
          >
            {loading ? '正在验证...' : '解锁控制台'}
          </button>

          {passkeyEnabled && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void handlePasskey()}
              className="w-full rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-100 font-medium text-sm py-2.5 flex items-center justify-center gap-2 transition cursor-pointer"
            >
              <Fingerprint className="h-4 w-4 text-emerald-400" />
              使用 Passkey（指纹 / 面容）登录
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
