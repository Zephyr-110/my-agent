import type { ReactNode } from 'react';

interface PageHeaderProps {
  title: string;
  description: string;
  actions?: ReactNode;
  tabs?: ReactNode;
}

/**
 * Unified PageHeader used across all Coco console views:
 * Title + 1-line human description on the left, primary actions on the right,
 * and optional segmented tabs placed directly below the title (never floating across 1920px).
 */
export function PageHeader({ title, description, actions, tabs }: PageHeaderProps) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2
            data-ops-display-spot="page-title"
            className="pet-display-title ops-display-heading text-[20px] font-bold text-[var(--text-primary)] leading-tight"
          >
            {title}
          </h2>
          <p className="text-[13px] text-[var(--text-secondary)] mt-1 leading-snug">
            {description}
          </p>
        </div>
        {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
      </div>
      {tabs && <div>{tabs}</div>}
    </div>
  );
}

export interface SegmentedTabItem<K extends string> {
  key: K;
  label: string;
  badge?: string | number | null;
  icon?: ReactNode;
}

/**
 * Unified high-contrast SegmentedTabs driven purely by theme variables:
 * Pet theme -> warm dark cocoa pill; Ops theme -> sharp square cyan HUD tab.
 */
export function SegmentedTabs<K extends string>({
  items,
  activeKey,
  onChange,
  size = 'md',
}: {
  items: Array<SegmentedTabItem<K>>;
  activeKey: K;
  onChange: (key: K) => void;
  size?: 'sm' | 'md';
}) {
  return (
    <div className="inline-flex flex-wrap items-center rounded-[var(--radius-pill)] bg-[var(--bg-sidebar)] border border-[var(--border)] p-1 gap-0.5 max-w-full">
      {items.map((item) => {
        const active = item.key === activeKey;
        return (
          <button
            key={item.key}
            type="button"
            data-active-tab={active ? 'true' : undefined}
            onClick={() => onChange(item.key)}
            className={`btn-tactile btn-touch rounded-[var(--radius-pill)] inline-flex items-center justify-center gap-1.5 cursor-pointer ${
              size === 'sm'
                ? 'min-h-[40px] md:min-h-[30px] px-3 py-1 text-xs'
                : 'min-h-[40px] md:min-h-[34px] px-3.5 py-1.5 text-[13px]'
            } ${
              active
                ? 'bg-[var(--bg-active-pill)] text-[var(--text-active-pill)] font-semibold shadow-sm'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
            }`}
          >
            {item.icon}
            <span>{item.label}</span>
            {item.badge !== undefined && item.badge !== null && (
              <span
                className={`font-mono text-[11px] tabular-nums px-1.5 py-0.2 rounded-[var(--radius-pill)] ${
                  active
                    ? 'bg-[var(--bg-active-pill-badge)] text-[var(--text-active-pill)]'
                    : 'bg-[var(--bg-inactive-pill-badge)] text-[var(--text-secondary)]'
                }`}
              >
                {item.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
