import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Fingerprint, Sparkles } from 'lucide-react';
import { api, getStoredBaseUrl, setStoredBaseUrl } from '../lib/api';
import { isPasskeySupported, loginWithPasskey } from '../lib/webauthn';
import { PetAvatar } from './PetAvatar';

interface LoginGateProps {
  onAuthenticated: () => void;
}

export function LoginGate({ onAuthenticated }: LoginGateProps) {
  const [token, setToken] = useState('');
  const [baseUrl, setBaseUrl] = useState(getStoredBaseUrl());
  const [showNodeInput, setShowNodeInput] = useState(false);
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
    if (!token.trim() || loading) return;
    setError('');
    setLoading(true);
    try {
      setStoredBaseUrl(baseUrl);
      await api.login(token.trim());
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : '口令不对，抠抠不给开门哦');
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
    <div className="min-h-screen muse-login-bg flex flex-col items-center justify-center px-5 py-10">
      <div className="w-full max-w-[392px] muse-card rounded-3xl px-7 py-9 sm:px-9 sm:py-10 flex flex-col items-center">
        <PetAvatar state={error ? 'alert' : loading ? 'working' : 'idle'} size="lg" />

        <div className="mt-4 flex items-center gap-2">
          <h1 className="text-2xl font-bold text-[var(--text-primary)]">抠抠</h1>
          <span className="px-2 py-0.5 rounded-full bg-[var(--gold-soft)] border border-[var(--gold-border)] text-[11px] font-mono font-semibold text-[var(--gold-deep)]">
            Coco
          </span>
        </div>
        <p className="mt-1.5 text-xs text-[var(--text-secondary)]">
          输入口令唤醒抱紧星星金币的抠抠
        </p>

        <form onSubmit={handleSubmit} className="w-full mt-7 space-y-3">
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="输入 Master Token"
            autoFocus
            required
            className="w-full h-12 rounded-full bg-[var(--bg-soft)] border border-[var(--border)] px-5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:bg-white focus:border-[var(--coral)] transition"
          />

          <button
            type="submit"
            disabled={loading || !token.trim()}
            className="w-full h-12 rounded-full bg-[var(--coral)] hover:bg-[var(--coral-hover)] disabled:opacity-45 text-white font-semibold text-sm inline-flex items-center justify-center gap-2 shadow-[0_6px_20px_rgba(238,126,115,0.28)] transition cursor-pointer"
          >
            <Sparkles className="h-4 w-4" />
            {loading ? '正在唤醒抠抠…' : '唤醒抠抠'}
          </button>

          {passkeyEnabled && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void handlePasskey()}
              className="w-full h-11 rounded-full bg-white hover:bg-[var(--bg-soft)] border border-[var(--border)] text-[var(--text-primary)] font-medium text-xs inline-flex items-center justify-center gap-2 transition cursor-pointer"
            >
              <Fingerprint className="h-4 w-4 text-[var(--coral)]" />
              使用 Passkey 一键解锁
            </button>
          )}

          {error && (
            <div className="rounded-2xl bg-[var(--danger-soft)] border border-[var(--danger-border)] px-4 py-2 text-xs text-[var(--danger)] text-center">
              {error}
            </div>
          )}

          <div className="pt-2 flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={() => setShowNodeInput((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-secondary)] transition cursor-pointer"
            >
              <span>自定义节点地址</span>
              {showNodeInput ? (
                <ChevronUp className="h-3 w-3" />
              ) : (
                <ChevronDown className="h-3 w-3" />
              )}
            </button>

            {showNodeInput && (
              <input
                type="text"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://agent.yourdomain.com（本地留空）"
                className="w-full h-9 rounded-full bg-[var(--bg-soft)] border border-[var(--border)] px-4 text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:bg-white focus:border-[var(--coral)] transition"
              />
            )}
          </div>
        </form>
      </div>

      {(window.location.hostname === 'localhost' ||
        window.location.hostname === '127.0.0.1') && (
        <p className="mt-6 text-[11px] text-[var(--text-muted)]">
          本地默认口令 <code className="font-mono text-[var(--text-secondary)]">dev-master-token</code>
        </p>
      )}
    </div>
  );
}
