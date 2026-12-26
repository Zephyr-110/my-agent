import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { platform } from '../platform/index.ts';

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
            className="pet-display-title ops-display-heading text-xl font-bold text-[var(--text-primary)] leading-tight"
          >
            {title}
          </h2>
          <p className="text-sm text-[var(--text-secondary)] mt-1">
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
  badgeAlert?: boolean;
  icon?: ReactNode;
}

export function PageSelect<K extends string>({ label, activeKey, items, onChange }: {
  label: string;
  activeKey: K;
  items: ReadonlyArray<Pick<SegmentedTabItem<K>, 'key' | 'label' | 'badge'>>;
  onChange: (key: K) => void;
}) {
  return (
    <select
      aria-label={label}
      value={activeKey}
      onChange={(event) => {
        const choice = items.find((item) => item.key === event.currentTarget.value);
        if (choice) onChange(choice.key);
      }}
      className="h-10 md:h-9 max-w-full rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)]"
    >
      {items.map(({ key, label: title, badge }) => (
        <option key={key} value={key}>{title}{badge == null ? '' : `（${badge}）`}</option>
      ))}
    </select>
  );
}

interface SliderRect {
  x: number;
  y: number;
  w: number;
  h: number;
  ready: boolean;
}

/**
 * Unified high-contrast SegmentedTabs with a true GPU-composited sliding indicator
 * (`transform: translate3d(x, y, 0)`, signature easing; zero width/height animation).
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
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [slider, setSlider] = useState<SliderRect>({ x: 0, y: 0, w: 0, h: 0, ready: false });

  const syncSlider = useCallback(() => {
    const activeBtn = buttonRefs.current[activeKey];
    if (!activeBtn) return;
    const x = activeBtn.offsetLeft;
    const y = activeBtn.offsetTop;
    const w = activeBtn.offsetWidth;
    const h = activeBtn.offsetHeight;
    if (w <= 0 || h <= 0) return;
    setSlider((prev) => {
      if (prev.ready && prev.x === x && prev.y === y && prev.w === w && prev.h === h) {
        return prev;
      }
      return { x, y, w, h, ready: true };
    });
  }, [activeKey]);

  useLayoutEffect(() => {
    syncSlider();
    const container = containerRef.current;
    if (!container) return;
    const ro = new ResizeObserver(syncSlider);
    ro.observe(container);
    const activeBtn = buttonRefs.current[activeKey];
    if (activeBtn) ro.observe(activeBtn);
    return () => ro.disconnect();
  }, [activeKey, items.length, syncSlider]);

  return (
    <div
      ref={containerRef}
      className="relative inline-flex flex-wrap items-center rounded-[var(--radius-pill)] bg-[var(--bg-sidebar)] p-1 gap-1 max-w-full"
    >
      {slider.ready && (
        <span
          aria-hidden="true"
          data-tab-slider="true"
          data-slider-ready="true"
          className="segmented-tab-slider pointer-events-none absolute top-0 left-0 z-0 rounded-[var(--radius-pill)] bg-[var(--bg-active-pill)]"
          style={{
            width: `${slider.w}px`,
            height: `${slider.h}px`,
            transform: `translate3d(${slider.x}px, ${slider.y}px, 0)`,
          }}
        />
      )}
      {items.map((item) => {
        const active = item.key === activeKey;
        return (
          <button
            key={item.key}
            ref={(el) => {
              buttonRefs.current[item.key] = el;
            }}
            type="button"
            data-segmented-tab="true"
            data-active-tab={active ? 'true' : undefined}
            onClick={() => {
              if (!active) platform.selectionFeedback?.();
              onChange(item.key);
            }}
            className={`btn-tactile btn-touch relative z-10 rounded-[var(--radius-pill)] inline-flex items-center justify-center gap-2 cursor-pointer ${
              size === 'sm'
                ? 'min-h-[40px] md:min-h-[30px] px-3 py-1 text-sm'
                : 'min-h-[40px] md:min-h-[34px] px-4 py-1 text-sm'
            } ${
              active
                ? `${slider.ready ? 'bg-transparent' : 'bg-[var(--bg-active-pill)]'} text-[var(--text-active-pill)] font-medium`
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
            }`}
          >
            {item.icon}
            <span>{item.label}</span>
            {item.badge !== undefined && item.badge !== null && (
              <span
                className={`font-mono text-xs tabular-nums px-2 rounded-[var(--radius-pill)] ${
                  item.badgeAlert
                    ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                    : active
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
