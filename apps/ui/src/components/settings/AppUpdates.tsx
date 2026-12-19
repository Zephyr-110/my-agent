import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { availableUpdate, type AppUpdate } from '../../lib/appUpdate';
import { useBackOverlay } from '../../lib/appBack';
import { dismissMobileKeyboard } from '../../lib/mobileKeyboard';
import { platform } from '../../platform/index.ts';
import type { AppVersion } from '../../platform/types';

const UpdateContext = createContext<{
  version: AppVersion | null;
  checking: boolean;
  message: string;
  check: () => void;
} | null>(null);

// Keep the one-shot timer and dialog above authentication and route changes.
export function AppUpdates({ children }: { children: ReactNode }) {
  const [version, setVersion] = useState<AppVersion | null>(null);
  const [update, setUpdate] = useState<AppUpdate | null>(null);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState('');
  const timer = useRef<number | undefined>(undefined);

  async function check(manual: boolean) {
    // An early manual check takes the place of this launch's scheduled check.
    window.clearTimeout(timer.current);
    setChecking(true);
    setMessage('');
    try {
      const current = await platform.getAppVersion();
      if (!current) throw new Error('Missing installed version');
      setVersion(current);
      const next = availableUpdate(current, await platform.getUpdateManifest());
      if (next) setUpdate(next);
      else if (manual) setMessage('已是最新版本。');
    } catch {
      if (manual) setMessage('暂时无法检查更新，请稍后重试。');
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => {
    timer.current = window.setTimeout(() => void check(false), 4000);
    return () => window.clearTimeout(timer.current);
  }, []);

  return (
    <UpdateContext.Provider value={{ version, checking, message, check: () => void check(true) }}>
      {children}
      {update && <UpdateDialog update={update} dismiss={() => setUpdate(null)} />}
    </UpdateContext.Provider>
  );
}

export function CheckForUpdates() {
  const state = useContext(UpdateContext);
  const [installed, setInstalled] = useState<AppVersion | null>(null);
  const version = state?.version ?? installed;
  useEffect(() => {
    if (!version) void platform.getAppVersion().then(setInstalled).catch(() => {});
  }, [version]);
  if (!state) return null;
  return (
    <div className="muse-card p-[var(--density-card-pad)] flex flex-wrap items-center justify-between gap-3">
      <div className="text-sm">
        当前版本 {version ? `${version.versionName} (${version.versionCode})` : '—'}
        <p role="status" className="text-sm text-[var(--text-secondary)]">{state.message}</p>
      </div>
      <button type="button" className="btn-secondary px-4 py-2 text-sm" disabled={state.checking} onClick={state.check}>
        {state.checking ? '正在检查…' : '检查更新'}
      </button>
    </div>
  );
}

function UpdateDialog({ update, dismiss }: { update: AppUpdate; dismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [error, setError] = useState('');
  useBackOverlay(true, () => { if (!busy) dismiss(); });
  useEffect(() => {
    const element = dialog.current!;
    dismissMobileKeyboard();
    element.showModal();
    return () => element.close();
  }, []);

  async function install() {
    setBusy(true);
    setError('');
    try {
      if (!downloaded) {
        await platform.downloadApk(update);
        setDownloaded(true);
      }
      await platform.installApk();
      dismiss();
    } catch (e) {
      const code = (e as { code?: string } | null)?.code;
      if (code === 'PERMISSION') {
        setError('请在系统设置中允许 Coco 安装未知应用，然后返回继续。');
      } else if (code === 'INVALID_APK') {
        setDownloaded(false);
        setError('安装包校验失败，已停止安装。请重新下载。');
      } else {
        setError(code === 'INSTALL' ? '无法打开系统安装器，请重试。' : '下载失败，请检查网络和可用空间后重试。');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="update-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) dismiss(); }}
      onKeyDown={(event) => event.stopPropagation()}
      className="m-auto w-[min(90vw,24rem)] max-h-[85dvh] overflow-y-auto rounded-[var(--radius-card)] bg-[var(--bg-surface)] text-[var(--text-primary)] p-6 space-y-4 shadow-xl backdrop:bg-[var(--bg-overlay)]">
      <h2 id="update-title" className="font-semibold break-words">发现新版本 {update.versionName}</h2>
      <p className="text-sm whitespace-pre-wrap break-words text-[var(--text-secondary)]">{update.notes}</p>
      <div role="status" className="text-sm text-[var(--text-secondary)]">
        {error || (busy && !downloaded ? '正在下载安装包…' : '如系统提示，请允许 Coco 安装未知应用并返回。')}
      </div>
      <div className="flex justify-end gap-3 text-sm">
        <button type="button" className="btn-secondary px-3 py-2" disabled={busy} onClick={dismiss}>稍后再说</button>
        <button type="button" className="btn-primary px-3 py-2" disabled={busy} onClick={() => void install()}>
          {busy ? '更新中…' : error ? '重试' : '立即更新'}
        </button>
      </div>
    </dialog>
  );
}
