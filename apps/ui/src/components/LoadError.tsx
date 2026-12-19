export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] bg-[var(--neutral-bg)] px-4 py-3 text-sm text-[var(--text-secondary)]">
      <span>{message}</span>
      <button type="button" className="btn-secondary h-10 px-4 text-sm cursor-pointer" onClick={onRetry}>
        重试
      </button>
    </div>
  );
}
