export function ChatHistorySkeleton() {
  return (
    <div data-history-placeholder="" className="space-y-4 py-4" aria-hidden="true">
      <div className="flex justify-end">
        <div className="skeleton h-10 w-56 max-w-full rounded-[var(--radius-bubble)] rounded-br-[var(--radius-bubble-tail)]" />
      </div>
      <div className="max-w-md">
        <div className="skeleton h-20 w-full rounded-[var(--radius-bubble)] rounded-tl-[var(--radius-bubble-tail)]" />
      </div>
      <div className="flex justify-end">
        <div className="skeleton h-9 w-40 max-w-full rounded-[var(--radius-bubble)] rounded-br-[var(--radius-bubble-tail)]" />
      </div>
    </div>
  );
}
