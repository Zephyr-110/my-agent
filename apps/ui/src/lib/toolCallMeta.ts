export interface ToolCallRecord {
  tool: string;
  status: string;
  summary: string;
  input?: Record<string, unknown>;
  approval_id?: string;
  risk_level?: 'L1' | 'L2' | 'L3';
  duration_ms?: number;
}

export type ToolCardTone = 'running' | 'completed' | 'l2' | 'l3' | 'error';

export interface NormalizedToolStep {
  index: number;
  opName: string;
  isWrite: boolean;
  status: string;
  summary: string;
  detail: string;
  durationMs?: number;
}

export interface ToolCardSummary {
  totalSteps: number;
  readCount: number;
  writeCount: number;
  tone: ToolCardTone;
  statusLabel: string;
  durationLabel: string | null;
}

const WRITE_TOOLS = new Set([
  'write_memory',
  'etckeeper_commit',
  'etckeeper_rollback',
  'record_daily_note',
  'review_pet_draft',
  'draft_pet_daily',
  'draft_pet_promo',
  'create_scheduled_task',
  'update_scheduled_task',
  'disable_scheduled_task',
  'delete_scheduled_task',
  'deliver_file',
  'spawn_task',
]);

const READ_TOOLS = new Set([
  'read_memory',
  'memory_search',
  'search_sessions',
  'read_session',
  'read_file',
  'search_files',
  'list_dir',
  'get_sys_metrics',
  'get_service_status',
  'get_service_logs',
  'etckeeper_log',
  'list_pet_drafts',
  'list_pet_snippets',
  'list_scheduled_tasks',
  'web_search',
  'web_fetch',
]);

const OP_DISPLAY_NAMES: Record<string, string> = {
  exec_shell: '终端命令',
  'shell.exec': '终端命令',
  read_memory: '读记忆',
  memory_search: '搜记忆',
  write_memory: '写记忆',
  search_sessions: '搜会话',
  read_session: '读会话',
  read_file: '读文件',
  search_files: '搜文件',
  list_dir: '列目录',
  get_sys_metrics: '查主机指标',
  get_service_status: '查服务状态',
  get_service_logs: '查服务日志',
  etckeeper_commit: '配置快照',
  etckeeper_rollback: '回滚配置',
  etckeeper_log: '查配置快照',
  record_daily_note: '日常记录',
  list_pet_drafts: '查草稿',
  review_pet_draft: '审草稿',
  list_pet_snippets: '查素材',
  draft_pet_daily: '拟日常',
  draft_pet_promo: '拟广子',
  create_scheduled_task: '建定时',
  list_scheduled_tasks: '查定时',
  update_scheduled_task: '改定时',
  disable_scheduled_task: '停定时',
  delete_scheduled_task: '删定时',
  web_search: '搜网页',
  web_fetch: '抓网页',
  deliver_file: '交付文件',
  spawn_task: '后台分身',
};

const READONLY_SHELL_HEAD_RE =
  /^\s*(?:sudo\s+)?(ls|cat|head|tail|df|du|free|uptime|ps|top|wc|grep|rg|find|stat|file|uname|whoami|id|pwd|date|env|ss|netstat|ip|lsblk|lscpu|journalctl|systemctl\s+(?:status|is-active|list-units)|git\s+(?:status|log|diff|show|branch)|echo)\b/i;

const MUTATING_SHELL_RE =
  /(>>?|<<|\|\s*tee\b|\b(rm|mv|cp|chmod|chown|mkdir|touch|sed\s+-i|apt|apt-get|dpkg|kill|pkill|reboot|shutdown|dd|mkfs|systemctl\s+(?:restart|start|stop|reload|enable|disable))\b)/i;

const L3_TOOL_NAMES = new Set(['exec_shell', 'shell.exec', 'etckeeper_commit']);

function extractShellCommand(item: ToolCallRecord): string {
  const cmd = item.input?.command;
  if (typeof cmd === 'string' && cmd.trim()) return cmd.trim();
  return item.summary.replace(/^\$\s*/, '').trim();
}

export function isWriteToolStep(item: ToolCallRecord): boolean {
  if (WRITE_TOOLS.has(item.tool)) return true;
  if (READ_TOOLS.has(item.tool)) return false;
  if (item.tool === 'exec_shell' || item.tool === 'shell.exec') {
    const cmd = extractShellCommand(item);
    if (!cmd) return true;
    if (MUTATING_SHELL_RE.test(cmd)) return true;
    return !READONLY_SHELL_HEAD_RE.test(cmd);
  }
  return false;
}

function isL3Step(item: ToolCallRecord): boolean {
  if (item.risk_level === 'L3') return true;
  if (item.status === 'error') return true;
  if (item.status === 'waiting_approval') {
    if (item.risk_level === 'L2') return false;
    if (L3_TOOL_NAMES.has(item.tool)) return true;
    if (/\bL3\b|高危/.test(item.summary)) return true;
  }
  return false;
}

export function formatDurationMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)}s`;
}

export function normalizeToolSteps(
  tools: ToolCallRecord[],
  shellOutput?: { command: string; output: string } | null
): { steps: NormalizedToolStep[]; summary: ToolCardSummary } {
  const combined: ToolCallRecord[] = [...tools];
  if (shellOutput) {
    combined.push({
      tool: 'exec_shell',
      status: 'completed',
      summary: `$ ${shellOutput.command}`,
      input: { command: shellOutput.command },
    });
  }

  let readCount = 0;
  let writeCount = 0;
  let hasRunning = false;
  let hasL3 = false;
  let hasL2 = false;
  let hasError = false;
  let durationTotal = 0;
  let hasAnyDuration = false;

  const steps: NormalizedToolStep[] = combined.map((item, idx) => {
    const isWrite = isWriteToolStep(item);
    if (isWrite) writeCount += 1;
    else readCount += 1;

    if (item.status === 'started') hasRunning = true;
    if (item.status === 'error') hasError = true;
    if (item.status === 'waiting_approval') {
      if (isL3Step(item)) hasL3 = true;
      else hasL2 = true;
    }

    if (typeof item.duration_ms === 'number' && Number.isFinite(item.duration_ms) && item.duration_ms >= 0) {
      durationTotal += item.duration_ms;
      hasAnyDuration = true;
    }

    const opName = Object.hasOwn(OP_DISPLAY_NAMES, item.tool) ? OP_DISPLAY_NAMES[item.tool] : undefined;
    const detail =
      shellOutput && idx === combined.length - 1
        ? `${item.summary}\n\n${shellOutput.output}`
        : item.input
          ? `${JSON.stringify(item.input, null, 2)}\n\n→ ${item.summary}`
          : item.summary;

    return {
      index: idx + 1,
      opName: opName ?? '工具操作',
      isWrite,
      status: item.status,
      summary: item.summary,
      detail: opName ? detail : `${item.tool}\n\n${detail}`,
      durationMs: item.duration_ms,
    };
  });

  const tone: ToolCardTone = hasL3
    ? 'l3'
    : hasL2
      ? 'l2'
      : hasError
        ? 'error'
        : hasRunning
          ? 'running'
          : 'completed';

  const statusLabels: Record<ToolCardTone, string> = {
    l3: 'L3 待批',
    l2: 'L2 待确认',
    error: '异常',
    running: '运行中',
    completed: '已完成',
  };

  return {
    steps,
    summary: {
      totalSteps: steps.length,
      readCount,
      writeCount,
      tone,
      statusLabel: statusLabels[tone],
      durationLabel: hasAnyDuration ? formatDurationMs(durationTotal) : null,
    },
  };
}
