import { useMemo, useState } from 'react';
import { AlertTriangle, ChevronRight, Loader2, ShieldAlert } from 'lucide-react';
import { sanitizeRawSystemIds, truncatePathBySegments } from '../../lib/formatDisplay';
import {
  normalizeToolSteps,
  type NormalizedToolStep,
  type ToolCallRecord,
  type ToolCardTone,
} from '../../lib/toolCallMeta';
import { CopyButton } from '../CopyButton';
import { ErrorDetails } from '../ErrorDetails';

export type { ToolCallRecord };

interface ToolCallCardProps {
  tools: ToolCallRecord[];
  shellOutput?: { command: string; output: string } | null;
  interimNotes?: string[];
  keyPrefix: string;
}

function ToneStatusIcon({ tone }: { tone: ToolCardTone }) {
  if (tone === 'running') {
    return <Loader2 className="h-3.5 w-3.5 text-[var(--text-muted)] animate-spin shrink-0" />;
  }
  if (tone === 'l3') {
    return <ShieldAlert className="h-3.5 w-3.5 text-[var(--danger)] shrink-0" />;
  }
  if (tone === 'error') {
    return <AlertTriangle className="h-3.5 w-3.5 text-[var(--danger)] shrink-0" />;
  }
  if (tone === 'l2') {
    return <AlertTriangle className="h-3.5 w-3.5 text-[var(--warning)] shrink-0" />;
  }
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className="tool-card-done-icon shrink-0"
    >
      <path
        d="M3.2 8.4L6.5 11.6L12.8 4.8"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="tool-check-draw"
      />
    </svg>
  );
}

function getTonePillClass(tone: ToolCardTone): string {
  switch (tone) {
    case 'l3':
      return 'bg-[var(--danger-soft)] text-[var(--danger)]';
    case 'l2':
      return 'bg-[var(--warning-soft)] text-[var(--warning)]';
    case 'error':
      return 'bg-[var(--danger-soft)] text-[var(--danger)]';
    case 'running':
      return 'bg-[var(--neutral-bg)] text-[var(--text-secondary)]';
    default:
      return 'bg-[var(--primary-soft)] text-[var(--primary)]';
  }
}

function ToolStepRow({ step }: { step: NormalizedToolStep }) {
  const [expanded, setDetailOpen] = useState<boolean | null>(null);
  const detailOpen = expanded ?? step.status === 'error';

  return (
    <div className="border-t border-[var(--border)]/60 first:border-t-0">
      <button
        type="button"
        data-press-surface="row"
        onClick={() => setDetailOpen(!detailOpen)}
        aria-expanded={detailOpen}
        data-tool-step-row={step.index}
        data-tool-write={step.isWrite ? 'true' : 'false'}
        className="w-full min-h-[34px] px-3 py-2 flex items-center gap-2 text-left hover:bg-[var(--bg-hover)]/70 cursor-pointer"
      >
        <span className="font-mono text-xs text-[var(--text-muted)] tabular-nums shrink-0 w-5">
          {String(step.index).padStart(2, '0')}
        </span>

        <span className="text-xs font-medium text-[var(--text-primary)] shrink-0 inline-flex items-center gap-1">
          {step.isWrite && (
            <span
              title="写操作"
              aria-label="写操作"
              className="text-sm text-[var(--text-secondary)] leading-none"
            >
              ✎
            </span>
          )}
          <span>{step.opName}</span>
        </span>

        <span
          title={step.targetPath}
          className="font-mono text-sm text-[var(--text-muted)] truncate flex-1 min-w-0"
        >
          {truncatePathBySegments(step.targetPath)}
        </span>

        {step.status === 'started' && (
          <Loader2 className="h-3 w-3 text-[var(--text-muted)] animate-spin shrink-0" />
        )}
        {step.status === 'error' && (
          <span className="text-xs font-medium text-[var(--danger)] shrink-0">失败</span>
        )}
        {step.status === 'waiting_approval' && (
          <span className="text-xs text-[var(--warning)] shrink-0">待批</span>
        )}

        <ChevronRight
          data-open={detailOpen ? 'true' : 'false'}
          className="tool-card-chevron h-3 w-3 text-[var(--text-muted)] shrink-0"
        />
      </button>

      {detailOpen && (
        <div className="px-3 pb-2">
          {step.status === 'error' ? (
            <div className="rounded-[var(--radius-control)] bg-[var(--danger-soft)] border border-[var(--danger-border)] px-3 py-2 text-sm text-[var(--text-primary)] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--danger)]">
                  {step.opName}调用失败
                </span>
                <CopyButton
                  text={step.detail}
                  label="复制详情"
                  copiedLabel="已复制"
                  ariaLabel={`复制 ${step.opName} 错误详情`}
                />
              </div>
              <ErrorDetails
                key={step.detail}
                raw={`${step.tool} ${step.detail}`}
                fallback="工具执行失败，请展开查看原始信息。"
              />
            </div>
          ) : (
            <div className="rounded-[var(--radius-control)] bg-[var(--terminal-bg)] border border-[var(--terminal-border)] overflow-hidden">
              <div className="pl-3 pr-1 py-1 bg-[var(--terminal-header)] border-b border-[var(--terminal-border)] flex items-center justify-between gap-2">
                <span className="text-xs font-mono text-[var(--terminal-muted)] truncate">
                  {step.opName} · 输入与输出
                </span>
                <CopyButton
                  text={step.detail}
                  label="复制详情"
                  copiedLabel="已复制"
                  variant="terminal"
                  ariaLabel={`复制 ${step.opName} 工具详情`}
                />
              </div>
              <pre className="px-3 py-2 text-sm font-mono text-[var(--terminal-text)] whitespace-pre-wrap overflow-x-auto max-h-52 overflow-y-auto leading-relaxed">
                {step.detail}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Upgraded semantic ToolCallCard (extracted from ChatView):
 * - Left 2px semantic strip (running=neutral gray+sweep, done=cyan+check draw, L2=yellow+breathe, L3=red+pulse; zero orange)
 * - Header summary: total steps + read/write counts (optional duration only when present on real data)
 * - Default collapsed; smooth 240ms Veritas panel transition on expand/collapse
 * - One compact row per step: index, op name, truncated path, and `✎` write marker
 */
export function ToolCallCard({
  tools,
  shellOutput,
  interimNotes,
  keyPrefix,
}: ToolCallCardProps) {
  const [expanded, setOpen] = useState<boolean | null>(null);

  const { steps, summary } = useMemo(
    () => normalizeToolSteps(tools, shellOutput),
    [shellOutput, tools]
  );
  const open = expanded ?? summary.tone === 'error';

  const activeRunningStep = useMemo(() => {
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      if (steps[i]!.status === 'started') return steps[i]!;
    }
    return null;
  }, [steps]);

  if (summary.totalSteps === 0 && (!interimNotes || interimNotes.length === 0)) {
    return null;
  }

  return (
    <div
      data-tool-card="true"
      data-tool-tone={summary.tone}
      data-tool-open={open ? 'true' : 'false'}
      className="relative w-full max-w-[98%] md:max-w-[95%] rounded-[var(--radius-card)] bg-[var(--bg-soft)]/92 overflow-hidden"
    >
      {/* Left 2px semantic status accent strip */}
      <span aria-hidden="true" data-tool-tone={summary.tone} className="tool-card-bar" />

      {/* Card Header (default collapsed) */}
      <button
        type="button"
        data-press-surface="row"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        data-tool-card-toggle="true"
        className="w-full min-h-[40px] md:min-h-[38px] pl-4 pr-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-hover)]/65 cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <ToneStatusIcon tone={summary.tone} />
          <span className="text-xs font-medium text-[var(--text-primary)] shrink-0">
            {activeRunningStep ? `正在执行 · ${activeRunningStep.opName}` : '执行过程'}
          </span>
          {activeRunningStep ? (
            <span
              title={activeRunningStep.targetPath}
              className="font-mono text-sm text-[var(--text-secondary)] truncate max-w-[260px]"
            >
              {truncatePathBySegments(activeRunningStep.targetPath, 34)}
            </span>
          ) : (
            summary.totalSteps > 0 && (
              <span className="font-mono text-xs text-[var(--text-secondary)] tabular-nums truncate">
                共 {summary.totalSteps} 步 · 读 {summary.readCount} / 写 {summary.writeCount}
                {summary.durationLabel ? ` · ${summary.durationLabel}` : ''}
              </span>
            )
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span
            className={`px-2 py-1 rounded-[var(--radius-pill)] text-xs font-medium ${getTonePillClass(summary.tone)}`}
          >
            {summary.statusLabel}
          </span>
          <ChevronRight
            data-open={open ? 'true' : 'false'}
            className="tool-card-chevron h-3.5 w-3.5 text-[var(--text-muted)] shrink-0"
          />
        </div>
      </button>

      {/* Panel-motion collapsible body */}
      <div className="tool-card-collapse" data-open={open ? 'true' : 'false'}>
        <div className="overflow-hidden">
          <div className="pl-4 pr-3 pb-3 pt-1 space-y-2 border-t border-[var(--border)]/70">
            {interimNotes && interimNotes.length > 0 && (
              <div className="space-y-1">
                {interimNotes.map((note, idx) => (
                  <p
                    key={`${keyPrefix}-note-${idx}`}
                    className="text-sm text-[var(--text-secondary)] leading-relaxed px-3 py-2 rounded-[var(--radius-control)] bg-[var(--bg-surface)]/60 whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
                  >
                    {sanitizeRawSystemIds(note)}
                  </p>
                ))}
              </div>
            )}

            {steps.length > 0 && (
              <div className="rounded-[var(--radius-control)] bg-[var(--bg-surface)]/70 overflow-hidden">
                {steps.map((step) => (
                  <ToolStepRow key={`${keyPrefix}-step-${step.index}`} step={step} />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
