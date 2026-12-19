import { ErrorDetails } from '../ErrorDetails';
import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  FolderOpen,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import type { MemoryProseSnapshotDto } from '@my-agent/shared';
import { api } from '../../lib/api';
import { formatDateTime24 } from '../../lib/formatDisplay';

interface MemoryProseViewProps {
  isActive: boolean;
  onBackHome: () => void;
  onOpenVaultRawFiles?: () => void;
  showRawVaultButton?: boolean;
  showBackButton?: boolean;
  hideBackButtonOnMobile?: boolean;
}

/**
 * Foreground Read-Only Memory Prose Page ("我对你的了解"):
 * - Consumes `GET /api/memory/prose` (generated during nightly dreaming or lazily on first visit)
 * - Strictly read-only: ZERO text inputs, ZERO edit/save UI, ZERO write-back to Vault
 * - Optionally provides a pass-through button ("查看原始记忆") into Console -> Vault raw files
 */
export function MemoryProseView({
  isActive,
  onBackHome,
  onOpenVaultRawFiles,
  showRawVaultButton = true,
  showBackButton = true,
  hideBackButtonOnMobile = false,
}: MemoryProseViewProps) {
  const [snapshot, setSnapshot] = useState<MemoryProseSnapshotDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getMemoryProse();
      setSnapshot(data);
    } catch (err) {
      setError(
        err instanceof Error && err.message.trim()
          ? err.message
          : '暂时无法读取记忆散文快照，请稍后重试'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isActive || snapshot) return;
    let cancelled = false;
    Promise.resolve()
      .then(() => {
        if (!cancelled) {
          setLoading(true);
          setError(null);
        }
        return api.getMemoryProse();
      })
      .then((data) => {
        if (!cancelled) setSnapshot(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error && err.message.trim()
              ? err.message
              : '暂时无法读取记忆散文快照，请稍后重试'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isActive, snapshot]);

  const paragraphs = (snapshot?.content ?? '')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  return (
    <div
      data-memory-prose-view="true"
      className="h-full overflow-y-auto px-4 md:px-8 py-6 md:py-8"
      style={{ paddingBottom: 'max(2rem, env(safe-area-inset-bottom))' }}
    >
      <div
        data-page-stagger-root="true"
        className="max-w-2xl mx-auto space-y-6 min-w-0"
      >
        {/* Quiet Top Action Strip */}
        {(showBackButton || (showRawVaultButton && onOpenVaultRawFiles)) && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {showBackButton ? (
              <button
                type="button"
                data-memory-back="true"
                onClick={onBackHome}
                className={`${hideBackButtonOnMobile ? 'hidden md:inline-flex' : 'inline-flex'} btn-secondary h-9 px-3 text-sm items-center gap-2 cursor-pointer`}
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>返回</span>
              </button>
            ) : (
              <span />
            )}

            {showRawVaultButton && onOpenVaultRawFiles && (
              <button
                type="button"
                data-open-raw-vault="true"
                onClick={onOpenVaultRawFiles}
                className="btn-secondary h-9 px-4 text-sm inline-flex items-center gap-2 cursor-pointer"
              >
                <FolderOpen className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>查看原始记忆</span>
              </button>
            )}
          </div>
        )}

        {/* Read-Only Prose Reading Surface */}
        <article className="muse-card p-6 md:p-8 space-y-6 min-w-0">
          <header className="space-y-2 border-b border-[var(--border)] pb-4">
            <div className="flex items-center gap-2 text-sm font-mono text-[var(--text-muted)]">
              <BookOpen className="h-3.5 w-3.5 text-[var(--primary)] shrink-0" />
              <span>只读散文快照</span>
              {snapshot && (
                <>
                  <span>·</span>
                  <span>
                    {snapshot.source === 'dreaming' ? '夜间记忆整理生成' : '首次访问即时整理'}
                  </span>
                </>
              )}
            </div>

            <h1
              data-prose-title="true"
              className="pet-display-title ops-display-heading text-xl md:text-3xl font-bold text-[var(--text-primary)] leading-snug"
            >
              {snapshot?.title ?? '我对你的了解'}
            </h1>

            {snapshot && (
              <div
                data-prose-updated-at="true"
                className="text-xs font-mono text-[var(--text-muted)] tabular-nums"
              >
                最近更新：{formatDateTime24(snapshot.updated_at)}
              </div>
            )}
          </header>

          {loading && !snapshot ? (
            <div className="space-y-3 py-2" aria-label="正在整理记忆散文">
              <div className="inline-flex items-center gap-2 text-sm text-[var(--text-secondary)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--primary)]" />
                <span>正在整理关于你的记忆散文…</span>
              </div>
              <div className="skeleton h-4 w-full rounded-[var(--radius-control)]" />
              <div className="skeleton h-4 w-11/12 rounded-[var(--radius-control)]" />
              <div className="skeleton h-4 w-4/5 rounded-[var(--radius-control)]" />
              <div className="skeleton h-4 w-full rounded-[var(--radius-control)] mt-4" />
              <div className="skeleton h-4 w-3/4 rounded-[var(--radius-control)]" />
            </div>
          ) : error && !snapshot ? (
            <div className="py-6 text-center space-y-3">
              <ErrorDetails key={error} raw={error} fallback="读取记忆失败，请检查网络后重试。" />
              <button
                type="button"
                onClick={() => void loadSnapshot()}
                className="btn-secondary h-9 px-4 text-sm inline-flex items-center gap-2 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>重新读取</span>
              </button>
            </div>
          ) : (
            <div
              data-prose-body="true"
              className="space-y-4 text-sm md:text-sm leading-[1.85] text-[var(--text-primary)] break-words"
            >
              {paragraphs.map((paragraph, idx) => (
                <p key={idx} className="whitespace-pre-wrap">
                  {paragraph}
                </p>
              ))}
            </div>
          )}

          <footer className="pt-4 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-3 text-sm text-[var(--text-muted)]">
            <span>本页由夜间整理自动生成，仅供阅读，不会反向修改 Vault 原始记忆文件。</span>
            {showRawVaultButton && onOpenVaultRawFiles && (
              <button
                type="button"
                onClick={onOpenVaultRawFiles}
                className="text-sm font-medium text-[var(--primary)] hover:underline cursor-pointer shrink-0"
              >
                前往后台查看原始文件 →
              </button>
            )}
          </footer>
        </article>
      </div>
    </div>
  );
}
