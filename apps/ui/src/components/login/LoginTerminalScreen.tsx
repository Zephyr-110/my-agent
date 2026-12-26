import { platform } from '../../platform/index.ts';
import { useLayoutEffect, useRef, type FormEvent, type RefObject } from 'react';
import { PERSONA_SCENE_MS } from '../../lib/motionTimings';
import { useSwitchMotion } from '../../lib/useSwitchMotion';
import { Download, Fingerprint, Loader2 } from 'lucide-react';
import { LOGIN_BRAND_URLS, type LoginScenePhase } from '../../lib/loginScene';
import { LoginAccountFields } from './LoginAccountFields';

export type LoginMode = 'owner' | 'user' | 'register';

interface LoginTerminalScreenProps {
  mode: LoginMode;
  sessionNotice?: string;
  onModeChange: (mode: LoginMode) => void;
  phase: LoginScenePhase;
  isStaticMode: boolean;
  token: string;
  onTokenChange: (next: string) => void;
  baseUrl: string;
  onBaseUrlChange: (next: string) => void;
  showAdvanced: boolean;
  onToggleAdvanced: () => void;
  loading: boolean;
  error: string;
  errorSeq: number;
  passkeyEnabled: boolean;
  isLocalDev: boolean;
  tokenInputRef: RefObject<HTMLInputElement | null>;
  nodeUrlInputRef: RefObject<HTMLInputElement | null>;
  onUserActivity?: () => void;
  onSubmit: (e: FormEvent) => void;
  onPasskey: () => void;
}

const BOOT_LINES = [
  '> 桌面终端通道已唤醒',
  '> 身份校验就绪，请输入主口令',
] as const;

/**
 * Fullscreen CRT terminal login form mapped onto the slanted monitor via matrix3d homography
 * during push-in/pull-back, straightening to zero perspective at fullscreen landing:
 * - Inert until ready; choreography buffers physical keystrokes during the approach.
 * - Preserves 100% of existing auth semantics (Master Token, Passkey, --options server URL).
 * - Clicking outside `.login-crt-card` bubbles to the root return handler (Esc / outer click -> room).
 */
export function LoginTerminalScreen({
  mode,
  sessionNotice,
  onModeChange,
  phase,
  isStaticMode,
  token,
  onTokenChange,
  baseUrl,
  onBaseUrlChange,
  showAdvanced,
  onToggleAdvanced,
  loading,
  error,
  errorSeq,
  passkeyEnabled,
  isLocalDev,
  tokenInputRef,
  nodeUrlInputRef,
  onUserActivity,
  onSubmit,
  onPasskey,
}: LoginTerminalScreenProps) {
  const interactive = phase === 'boot' || phase === 'ready' || phase === 'success';
  const isSuccess = phase === 'success';
  const ownerMode = mode === 'owner';
  const form = useRef<HTMLFormElement>(null);
  useSwitchMotion(form, mode, ['owner', 'user', 'register'].indexOf(mode), phase === 'ready');
  const card = useRef<HTMLDivElement>(null);
  const lastHeight = useRef(0);
  useLayoutEffect(() => {
    const el = card.current;
    if (!el || phase !== 'ready') return;
    const from = lastHeight.current;
    const to = el.offsetHeight;
    lastHeight.current = to;
    if (!from || from === to || isStaticMode || to > (el.parentElement?.clientHeight ?? 0)) return;
    const animation = el.animate(
      [{ height: from + 'px', overflow: 'clip' }, { height: to + 'px', overflow: 'clip' }],
      { duration: PERSONA_SCENE_MS, easing: 'ease-out' }
    );
    return () => animation.cancel();
  }, [mode, showAdvanced, phase, isStaticMode]);

  const title = ownerMode ? 'OPS · 身份验证' : mode === 'register' ? '邀请码注册' : '用户登录';

  return (
    <div
      data-login-crt="true"
      data-screen-visible={interactive ? 'true' : 'false'}
      data-static-mode={isStaticMode ? 'true' : undefined}
      className="login-crt-slot"
      style={{
        pointerEvents: interactive ? 'auto' : 'none',
      }}
    >
      <div aria-hidden="true" className="login-crt-scanlines" />

      <div
        key={errorSeq > 0 ? `shake-${errorSeq}` : 'steady'}
        ref={card}
        data-login-terminal-card="true"
        className={`login-crt-card ${errorSeq > 0 && error ? 'login-crt-shake' : ''}`}
        onClick={(e) => {
          if (interactive) {
            e.stopPropagation();
            onUserActivity?.();
          }
        }}
      >
        <div>
          <div className="login-terminal-header">
            <div className="login-terminal-brand">
              <img
                src={LOGIN_BRAND_URLS.lockup}
                alt="Coco"
                className="login-terminal-logo"
              />
              <span aria-hidden="true" className="login-terminal-sep">
                /
              </span>
              <span className="login-terminal-title">{title}</span>
            </div>
            <span aria-hidden="true" className="login-terminal-dot" />
          </div>

          {ownerMode && <div className="space-y-1">
            {BOOT_LINES.map((line) => (
              <div key={line} className="login-terminal-muted">
                {line}
              </div>
            ))}
          </div>}

          <form ref={form} onSubmit={onSubmit} className="login-prompt-wrap">
            {sessionNotice && !isSuccess && <p role="alert" className="login-error-line mb-3">{sessionNotice}</p>}
            {ownerMode ? <><label htmlFor="coco-master-token" className="sr-only">
              主口令
            </label>
            <div className="login-prompt-row" data-invalid={error ? 'true' : undefined}>
              <span aria-hidden="true" className="login-prompt-caret">
                &gt;
              </span>
              <input
                id="coco-master-token"
                ref={tokenInputRef}
                type="password"
                autoComplete="current-password"
                value={token}
                onChange={(e) => onTokenChange(e.target.value)}
                placeholder="输入 Master Token"
                required
                aria-invalid={Boolean(error)}
                disabled={isSuccess}
                className="login-prompt-input"
              />
              {!loading && !isSuccess && (
                <span aria-hidden="true" className="login-cursor-block" />
              )}
              <button
                type="submit"
                disabled={loading || isSuccess || !token.trim()}
                data-loading={loading ? 'true' : undefined}
                className="login-submit-btn"
              >
                {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{loading ? '校验中' : '进入'}</span>
              </button>
            </div></> : (
              <LoginAccountFields key={mode} registering={mode === 'register'} loading={loading} succeeded={isSuccess} />
            )}

            {error && (
              <p role="alert" data-login-error="true" className="login-error-line">
                ! {error}
              </p>
            )}

            <div className="login-action-row">
              <button
                type="button"
                data-login-options-toggle="true"
                aria-expanded={showAdvanced}
                disabled={isSuccess}
                onClick={onToggleAdvanced}
                className="login-flag-btn"
              >
                <span>--options</span>
                <span className="login-terminal-dim">{showAdvanced ? '[收起]' : '[节点]'}</span>
              </button>

              {ownerMode && passkeyEnabled && (
                <button
                  type="button"
                  data-login-passkey="true"
                  disabled={loading || isSuccess}
                  onClick={onPasskey}
                  className="login-flag-btn"
                >
                  <Fingerprint className="h-3.5 w-3.5" />
                  <span>--passkey 一键解锁</span>
                </button>
              )}
            </div>

            {!platform.allowsPasskeys && <p className="login-terminal-dim">请使用账号密码或主口令登录。</p>}
            <nav aria-label="登录方式" className="login-action-row justify-start gap-x-4">
              {!ownerMode && <button type="button" className="login-flag-btn" disabled={loading || isSuccess} onClick={() => onModeChange('owner')}>主口令登录</button>}
              {mode !== 'user' && <button type="button" className="login-flag-btn" disabled={loading || isSuccess} onClick={() => onModeChange('user')}>用户登录</button>}
              {mode !== 'register' && <button type="button" className="login-flag-btn" disabled={loading || isSuccess} onClick={() => onModeChange('register')}>邀请码注册</button>}
            </nav>

            {showAdvanced && (
              <div data-login-options-panel="true" className="login-options-panel">
                <label htmlFor="coco-node-url" className="login-terminal-muted">
                  自定义节点地址
                </label>
                <input
                  id="coco-node-url"
                  ref={nodeUrlInputRef}
                  type="text"
                  value={baseUrl}
                  onChange={(e) => onBaseUrlChange(e.target.value)}
                  placeholder={platform.defaultBaseUrl() || 'https://coco.example.com'}
                  className="login-options-input"
                />
                <span className="login-terminal-dim">
                  留空即使用默认节点
                </span>
              </div>
            )}
          </form>
        </div>

        <div className="login-footer-hint">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {isLocalDev && ownerMode && (
              <span>
                本地默认口令：<code>dev-master-token</code>
              </span>
            )}
            {!platform.isNative && (
              <a
                href="/downloads/coco.apk"
                download="coco.apk"
                data-login-terminal-apk-download="true"
                onClick={(e) => e.stopPropagation()}
                className="login-flag-btn"
              >
                <Download aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                <span>安卓版下载</span>
              </a>
            )}
          </div>
          {isSuccess && (
            <p role="status" data-login-success="true" className="login-success-line">
              ✓ 身份已确认，正在展开控制台…
            </p>
          )}
          {!isStaticMode && !isSuccess && (
            <span className="login-terminal-dim">Esc / 点击外侧返回房间</span>
          )}
        </div>
      </div>
    </div>
  );
}
