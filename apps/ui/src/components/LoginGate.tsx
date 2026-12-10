import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Fingerprint, Loader2, Settings2 } from 'lucide-react';
import { api, getStoredBaseUrl, setStoredBaseUrl } from '../lib/api';
import { isPasskeySupported, loginWithPasskey } from '../lib/webauthn';
import { PetAvatar } from './PetAvatar';

interface LoginGateProps {
  onAuthenticated: () => void;
}

function toHumanLoginError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  if (/UNAUTHORIZED|Invalid Master Token|401/i.test(raw)) {
    return '口令不对，请再试一次';
  }
  if (/Failed to fetch|NetworkError|ECONNREFUSED|Load failed/i.test(raw)) {
    return '无法连接到服务端，请检查网络或「高级选项」中的节点地址';
  }
  if (/502|503|504/.test(raw)) {
    return '服务正在启动或暂不可用，请稍后再试';
  }
  return raw || '登录失败，请稍后重试';
}

export function LoginGate({ onAuthenticated }: LoginGateProps) {
  const [token, setToken] = useState('');
  const [baseUrl, setBaseUrl] = useState(getStoredBaseUrl());
  const [showAdvanced, setShowAdvanced] = useState(Boolean(getStoredBaseUrl()));
  const [loading, setLoading] = useState(false);
  const [passkeyEnabled, setPasskeyEnabled] = useState(false);
  const [error, setError] = useState('');
  const tokenInputRef = useRef<HTMLInputElement>(null);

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
      setError(toHumanLoginError(err));
      window.requestAnimationFrame(() => {
        tokenInputRef.current?.focus();
        tokenInputRef.current?.select();
      });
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
      setError(toHumanLoginError(err));
    } finally {
      setLoading(false);
    }
  };

  const isLocalDev =
    window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

  return (
    <div
      data-theme="pet"
      className="min-h-screen muse-login-bg flex flex-col items-center justify-center px-5 py-10"
    >
      <div className="w-full max-w-[404px] muse-card rounded-3xl px-7 py-8 sm:px-9 sm:py-10 flex flex-col items-center">
        <PetAvatar
          variant="hero"
          size="xl"
          interactive
          state={error ? 'alert' : loading ? 'working' : 'idle'}
        />

        <div className="mt-3 flex items-baseline gap-2">
          <h1 className="text-[24px] font-bold text-[var(--text-primary)]">抠抠</h1>
          <span className="text-sm font-mono font-medium text-[var(--text-muted)]">Coco</span>
        </div>
        <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
          输入主口令进入你的个人控制台
        </p>

        <form onSubmit={handleSubmit} className="w-full mt-6 space-y-3.5">
          <div className="space-y-1.5">
            <label
              htmlFor="coco-master-token"
              className="block text-xs font-medium text-[var(--text-secondary)] px-1"
            >
              主口令
            </label>
            <input
              id="coco-master-token"
              ref={tokenInputRef}
              type="password"
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
                if (error) setError('');
              }}
              placeholder="输入 Master Token"
              autoFocus
              required
              aria-invalid={Boolean(error)}
              className={`w-full h-11 rounded-2xl bg-[var(--bg-soft)] border px-4 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:bg-white transition ${
                error
                  ? 'border-[var(--danger)] ring-2 ring-[var(--danger)]/15 focus:border-[var(--danger)]'
                  : 'border-[var(--border-strong)] focus:border-[var(--primary)]'
              }`}
            />
            {error && (
              <p role="alert" className="text-xs font-medium text-[var(--danger)] px-1">
                {error}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={loading || !token.trim()}
            data-loading={loading ? 'true' : undefined}
            className={
              loading || !token.trim()
                ? 'w-full h-11 rounded-full text-sm font-semibold inline-flex items-center justify-center gap-2 bg-[var(--neutral-bg)] text-[var(--text-muted)] border border-[var(--border-strong)] disabled:opacity-80 disabled:cursor-not-allowed'
                : 'btn-primary w-full h-11 rounded-full text-sm inline-flex items-center justify-center gap-2 shadow-[0_6px_18px_rgba(212,86,74,0.22)] cursor-pointer'
            }
          >
            {loading && <Loader2 className="h-4 w-4 animate-spin" />}
            {loading ? '正在验证口令…' : '唤醒抠抠'}
          </button>

          {passkeyEnabled && (
            <button
              type="button"
              disabled={loading}
              data-loading={loading ? 'true' : undefined}
              onClick={() => void handlePasskey()}
              className={
                loading
                  ? 'w-full h-11 rounded-full text-xs font-medium inline-flex items-center justify-center gap-2 bg-[var(--neutral-bg)] text-[var(--text-muted)] border border-[var(--border-strong)] disabled:opacity-80 disabled:cursor-not-allowed'
                  : 'btn-secondary w-full h-11 rounded-full text-xs inline-flex items-center justify-center gap-2 cursor-pointer'
              }
            >
              {loading ? (
                <Loader2 className="h-4 w-4 animate-spin text-[var(--primary)]" />
              ) : (
                <Fingerprint className="h-4 w-4 text-[var(--primary)]" />
              )}
              使用 Passkey 一键解锁
            </button>
          )}

          {/* Collapsible Advanced Options inside card */}
          <div className="pt-3 mt-1 border-t border-[var(--border)]">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="btn-tactile btn-touch w-full min-h-[40px] flex items-center justify-between py-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <Settings2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                高级选项
              </span>
              {showAdvanced ? (
                <ChevronUp className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              )}
            </button>

            {showAdvanced && (
              <div className="mt-2.5 space-y-1.5 rounded-2xl bg-[var(--bg-soft)] border border-[var(--border)] p-3">
                <label
                  htmlFor="coco-node-url"
                  className="block text-xs font-medium text-[var(--text-secondary)]"
                >
                  自定义节点地址
                </label>
                <input
                  id="coco-node-url"
                  type="text"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://coco.example.com"
                  className="w-full h-9 rounded-xl bg-white border border-[var(--border-strong)] px-3 text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--primary)] transition"
                />
                <p className="text-[11px] text-[var(--text-muted)]">
                  留空即连接本站点（仅跨站访问或安卓端需要填写）
                </p>
              </div>
            )}
          </div>
        </form>
      </div>

      {isLocalDev && (
        <p className="mt-5 text-xs text-[var(--text-secondary)]">
          本地默认口令：
          <code className="font-mono font-medium text-[var(--text-primary)]">dev-master-token</code>
        </p>
      )}
    </div>
  );
}
