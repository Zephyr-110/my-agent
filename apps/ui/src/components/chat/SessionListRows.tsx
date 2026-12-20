import { Trash2 } from 'lucide-react';
import { type CSSProperties, useEffect, useId, useRef, useState } from 'react';
import type { SessionDto } from '@my-agent/shared';
import { api } from '../../lib/api';
import { useBackOverlay } from '../../lib/appBack';
import { sanitizeRawSystemIds } from '../../lib/formatDisplay';
import { isDefaultSession } from '../../lib/sessionIsolation';
import { ApiError } from '../../lib/tenant';

const LONG_PRESS_MS = 500;
const LONG_PRESS_MOVE_PX = 10;

interface SessionListRowsProps {
  sessions: readonly SessionDto[];
  activeId: string;
  stagger: ReadonlyMap<string, number>;
  badgeFor: (session: SessionDto) => string | undefined;
  onSelect: (id: string) => void;
  onDeleted: (session: SessionDto) => void;
}

export function SessionListRows({ sessions, activeId, stagger, badgeFor, onSelect, onDeleted }: SessionListRowsProps) {
  const [deletionTarget, setDeletionTarget] = useState<SessionDto | null>(null);
  return (
    <>
      {sessions.map((session) => (
        <SessionRow
          key={session.id}
          session={session}
          active={session.id === activeId}
          staggerIndex={stagger.get(session.id)}
          badge={badgeFor(session)}
          onSelect={() => onSelect(session.id)}
          onDelete={() => setDeletionTarget(session)}
        />
      ))}
      {deletionTarget && (
        <DeleteSessionDialog
          session={deletionTarget}
          onClose={() => setDeletionTarget(null)}
          onDeleted={onDeleted}
        />
      )}
    </>
  );
}

function SessionRow({ session, active, staggerIndex, badge, onSelect, onDelete }: {
  session: SessionDto;
  active: boolean;
  staggerIndex: number | undefined;
  badge: string | undefined;
  onSelect: () => void;
  onDelete: () => void;
}) {
  const press = useRef<{ x: number; y: number; timer: number } | null>(null);
  const didLongPress = useRef(false);
  const canDelete = !isDefaultSession(session);
  const title = sanitizeRawSystemIds(session.title);

  const cancelPress = () => {
    window.clearTimeout(press.current?.timer);
    press.current = null;
  };
  useEffect(() => () => window.clearTimeout(press.current?.timer), []);

  return (
    <div className="group relative">
      <button
        type="button"
        data-press-surface="row"
        data-session-item-id={session.id}
        data-session-kind={session.kind}
        data-stagger-item={staggerIndex !== undefined ? 'true' : undefined}
        aria-current={active ? 'true' : undefined}
        style={staggerIndex !== undefined ? ({ '--stagger-idx': staggerIndex } as CSSProperties) : undefined}
        onClick={(event) => {
          if (!didLongPress.current || event.detail === 0) onSelect();
          didLongPress.current = false;
        }}
        onPointerDown={(event) => {
          if (!event.isPrimary) return;
          didLongPress.current = false;
          if (!canDelete || event.pointerType !== 'touch') return;
          cancelPress();
          press.current = {
            x: event.clientX,
            y: event.clientY,
            timer: window.setTimeout(() => {
              didLongPress.current = true;
              onDelete();
            }, LONG_PRESS_MS),
          };
        }}
        onPointerMove={(event) => {
          const start = press.current;
          if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > LONG_PRESS_MOVE_PX) {
            cancelPress();
          }
        }}
        onPointerUp={cancelPress}
        onPointerCancel={cancelPress}
        onPointerLeave={cancelPress}
        onContextMenu={(event) => {
          if (press.current || didLongPress.current) event.preventDefault();
        }}
        className={`btn-tactile w-full min-h-[42px] md:min-h-[36px] text-left py-2 pl-3 rounded-[var(--radius-control)] border cursor-pointer ${
          canDelete ? 'pr-12 select-none [-webkit-touch-callout:none]' : 'pr-3'
        } ${staggerIndex !== undefined ? 'list-item-stagger' : ''} ${
          active
            ? 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)] shadow-sm font-medium'
            : 'border-transparent hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)]'
        }`}
      >
        <span className="flex items-center justify-between gap-2">
          <span className="text-sm truncate">{title}</span>
          {badge && (
            <span className="text-xs px-2 py-1 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] shrink-0">
              {badge}
            </span>
          )}
        </span>
      </button>
      {canDelete && (
        <button
          type="button"
          aria-label={`删除会话「${title}」`}
          onClick={onDelete}
          className="btn-icon absolute right-0.5 top-1/2 -translate-y-1/2 h-10 w-10 md:h-8 md:w-8 md:right-1 cursor-pointer text-[var(--text-muted)] hover:text-[var(--danger)] [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100"
        >
          <Trash2 className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function DeleteSessionDialog({ session, onClose, onDeleted }: {
  session: SessionDto;
  onClose: () => void;
  onDeleted: (session: SessionDto) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dismiss = () => {
    if (!pending) onClose();
  };
  useBackOverlay(true, dismiss);
  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  async function confirm() {
    setPending(true);
    setError(null);
    try {
      await api.deleteSession(session.id);
    } catch (cause) {
      const code = cause instanceof ApiError ? cause.code : undefined;
      if (code !== 'NOT_FOUND') {
        const message = code === 'SESSION_BUSY' ? '会话有未结束的任务，请先结束任务再删除。'
          : code === 'DEFAULT_SESSION' ? '默认主会话不能删除。'
            : '删除失败，请稍后重试。';
        setError(message);
        setPending(false);
        return;
      }
    }
    onDeleted(session);
    onClose();
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.stopPropagation();
      }}
      className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-sm rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--bg-surface)] p-5 text-[var(--text-primary)] shadow-xl backdrop:bg-[var(--bg-overlay)]"
    >
      <h2 id={titleId} className="text-base font-semibold">删除会话</h2>
      <p id={descriptionId} className="mt-2 break-words text-sm leading-relaxed text-[var(--text-secondary)]">
        确认删除「{sanitizeRawSystemIds(session.title)}」？该会话的消息和任务将一并删除。
      </p>
      {error && <p role="alert" className="mt-3 text-sm text-[var(--danger)]">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className="btn-secondary min-h-10 px-4 text-sm" disabled={pending} onClick={dismiss}>
          取消
        </button>
        <button type="button" className="btn-danger min-h-10 px-4 text-sm" disabled={pending} onClick={() => void confirm()}>
          {pending ? '正在删除…' : '删除会话'}
        </button>
      </div>
    </dialog>
  );
}
