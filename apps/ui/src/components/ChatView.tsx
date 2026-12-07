import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Cpu,
  History,
  Play,
  Plus,
  Sparkles,
  Square,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type { ApprovalDto, MessageDto, SessionDto, TaskDto } from '@my-agent/shared';
import { api } from '../lib/api';
import type { WsSubscribeFn } from '../lib/ws';
import { MarkdownBody } from './MarkdownBody';
import { SegmentedTabs } from './PageHeader';
import { PetAvatar } from './PetAvatar';

interface ToolCallItem {
  tool: string;
  status: string;
  summary: string;
  input?: Record<string, unknown>;
  approval_id?: string;
}

interface ChatViewProps {
  subscribeWs: WsSubscribeFn;
  onJumpApprovals: (approvalId?: string) => void;
  onNavigatePath: (path: string) => void;
  onApprovalDecided: () => void;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function CollapsibleToolPill({
  tool,
  status,
  summary,
  detail,
}: {
  tool: string;
  status: string;
  summary: string;
  detail?: string;
}) {
  const [open, setOpen] = useState(false);
  const isShell = tool === 'exec_shell' || tool === 'shell.exec';

  const statusTone =
    status === 'error'
      ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
      : status === 'waiting_approval'
        ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
        : status === 'started'
          ? 'bg-[var(--primary-soft)] text-[var(--primary)]'
          : 'bg-[var(--success-soft)] text-[var(--success)]';

  const statusLabel =
    status === 'started'
      ? '执行中'
      : status === 'completed'
        ? '完成'
        : status === 'waiting_approval'
          ? '待审批'
          : '异常';

  return (
    <div className="rounded-2xl bg-[var(--bg-sidebar)] border border-[var(--border)] overflow-hidden max-w-full">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full h-8 px-3 flex items-center gap-2 text-left text-xs hover:bg-[var(--bg-hover)] transition cursor-pointer"
      >
        {isShell ? (
          <Terminal className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />
        ) : (
          <Wrench className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />
        )}
        <span className="font-mono text-[11px] font-medium text-[var(--text-primary)] shrink-0">
          {tool}
        </span>
        <span
          className={`text-[10.5px] font-medium px-1.5 py-0.2 rounded-full shrink-0 ${statusTone}`}
        >
          {statusLabel}
        </span>
        <span className="text-[11px] text-[var(--text-secondary)] truncate flex-1 font-mono">
          {summary}
        </span>
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
        )}
      </button>

      {open && (
        <div className="p-2 pt-0">
          <div className="rounded-xl bg-[var(--terminal-bg)] border border-[var(--terminal-border)] overflow-hidden">
            <div className="px-3 py-1.5 bg-[var(--terminal-header)] border-b border-[var(--terminal-border)] flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-[#D4564A]/80" />
              <span className="h-2 w-2 rounded-full bg-[#E5A93B]/80" />
              <span className="h-2 w-2 rounded-full bg-[#2A8556]/80" />
              <span className="ml-1.5 text-[10px] font-mono text-[var(--terminal-muted)]">
                {tool}
              </span>
            </div>
            <pre className="px-3.5 py-2.5 text-[11.5px] font-mono text-[var(--terminal-text)] whitespace-pre-wrap overflow-x-auto max-h-56 overflow-y-auto leading-relaxed">
              {detail || summary}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

function ChatHistorySkeleton() {
  return (
    <div className="space-y-4 py-4" aria-label="正在加载对话历史">
      <div className="flex justify-end">
        <div className="skeleton h-10 w-56 rounded-3xl rounded-br-lg" />
      </div>
      <div className="flex items-start gap-2.5">
        <div className="skeleton h-7 w-7 rounded-full shrink-0 mt-1" />
        <div className="space-y-2 flex-1 max-w-md">
          <div className="skeleton h-20 w-full rounded-3xl rounded-tl-lg" />
        </div>
      </div>
      <div className="flex justify-end">
        <div className="skeleton h-9 w-40 rounded-3xl rounded-br-lg" />
      </div>
    </div>
  );
}

export function ChatView({
  subscribeWs,
  onJumpApprovals,
  onNavigatePath,
  onApprovalDecided,
}: ChatViewProps) {
  const [sessions, setSessions] = useState<SessionDto[]>([]);
  const [activeId, setActiveId] = useState<string>('');
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(true);
  const [showSessionsDrawer, setShowSessionsDrawer] = useState(false);
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [tasks, setTasks] = useState<TaskDto[]>([]);
  const [sessionApprovals, setSessionApprovals] = useState<ApprovalDto[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [streamDraft, setStreamDraft] = useState('');
  const [liveTools, setLiveTools] = useState<ToolCallItem[]>([]);
  const [liveShell, setLiveShell] = useState<{ command: string; output: string } | null>(null);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [continuingId, setContinuingId] = useState<string | null>(null);
  const [modeToast, setModeToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showToast = (msg: string) => {
    setModeToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setModeToast(null), 2400);
  };

  const reloadSessionData = useCallback(async (sid: string) => {
    if (!sid) return;
    const data = await api.getSessionMessages(sid, 30);
    setMessages(data.messages);
    setTasks(data.tasks);
    setSessionApprovals(data.approvals);
    setHasMore(data.messages.length >= 30);
    setStreamDraft('');
    setLiveTools([]);
    setLiveShell(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .listSessions()
      .then((list) => {
        if (cancelled) return;
        setSessions(list);
        if (list.length > 0) {
          setActiveId((prev) => prev || list[0]!.id);
        } else {
          setLoadingMessages(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoadingMessages(false);
      })
      .finally(() => {
        if (!cancelled) setLoadingInitial(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;
    Promise.resolve()
      .then(() => {
        if (!cancelled) setLoadingMessages(true);
        return api.getSessionMessages(activeId, 30);
      })
      .then((data) => {
        if (cancelled) return;
        setMessages(data.messages);
        setTasks(data.tasks);
        setSessionApprovals(data.approvals);
        setHasMore(data.messages.length >= 30);
        setStreamDraft('');
        setLiveTools([]);
        setLiveShell(null);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingMessages(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeId]);

  useEffect(() => {
    return subscribeWs((event) => {
      if (event.type === 'chat.delta' && event.payload.session_id === activeId) {
        setStreamDraft((prev) => prev + event.payload.delta_text);
      } else if (event.type === 'chat.tool_call' && event.payload.session_id === activeId) {
        setLiveTools((prev) => [
          ...prev.slice(-6),
          {
            tool: event.payload.tool,
            status: event.payload.status,
            summary: event.payload.summary,
          },
        ]);
      } else if (event.type === 'ops.shell_output') {
        setLiveShell((prev) => ({
          command: event.payload.command,
          output: `${prev?.output ?? ''}${event.payload.chunk}`.slice(-6000),
        }));
      } else if (event.type === 'approval.created') {
        if (activeId) void reloadSessionData(activeId);
      } else if (event.type === 'task.status' && event.payload.session_id === activeId) {
        if (
          [
            'COMPLETED',
            'FAILED',
            'ABORTED',
            'WAITING_APPROVAL',
            'WAITING_CONTINUE',
          ].includes(event.payload.status)
        ) {
          void reloadSessionData(activeId);
        } else {
          setTasks((prev) => {
            const idx = prev.findIndex((t) => t.id === event.payload.task_id);
            if (idx === -1) return prev;
            const copy = [...prev];
            copy[idx] = {
              ...copy[idx]!,
              status: event.payload.status,
              step_count: event.payload.step,
            };
            return copy;
          });
        }
      }
    });
  }, [activeId, reloadSessionData, subscribeWs]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamDraft, liveTools, sessionApprovals]);

  const activeSession = sessions.find((s) => s.id === activeId);
  const currentMode: 'main' | 'pet' = activeSession?.kind === 'pet' ? 'pet' : 'main';
  const runningTask = tasks.find((t) => t.status === 'RUNNING' || t.status === 'PENDING');
  const waitingContinueTask = tasks[0]?.status === 'WAITING_CONTINUE' ? tasks[0] : null;
  const pendingInlineApprovals = sessionApprovals.filter((a) => a.status === 'PENDING');

  const mainSession = sessions.find((s) => s.kind === 'main');
  const petSession = sessions.find((s) => s.kind === 'pet');

  const handleLoadOlder = async () => {
    if (!activeId || messages.length === 0) return;
    const oldest = messages[0]!;
    const data = await api.getSessionMessages(activeId, 30, oldest.id);
    setHasMore(data.messages.length >= 30);
    if (data.messages.length > 0) {
      setMessages((prev) => [...data.messages, ...prev]);
    }
  };

  const handleSend = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || !activeId || sending) return;
    setSending(true);
    setInput('');
    setStreamDraft('');
    setLiveTools([]);
    setLiveShell(null);
    try {
      await api.sendMessage(activeId, text);
      await reloadSessionData(activeId);
    } finally {
      setSending(false);
    }
  };

  const handleInlineDecision = async (approvalId: string, decision: 'approve' | 'reject') => {
    setDecidingId(approvalId);
    try {
      await api.decideApproval(approvalId, { decision });
      onApprovalDecided();
      await reloadSessionData(activeId);
    } finally {
      setDecidingId(null);
    }
  };

  const handleCreateSession = async (kind: 'main' | 'pet') => {
    const created = await api.createSession(
      kind,
      kind === 'pet' ? '抠抠 · 营业对话' : '抠抠 · 运维对话'
    );
    const list = await api.listSessions();
    setSessions(list);
    setActiveId(created.id);
    setShowSessionsDrawer(false);
  };

  const handleSwitchMode = async (kind: 'main' | 'pet') => {
    if (kind === currentMode) return;
    const target = kind === 'main' ? mainSession : petSession;
    if (target) {
      setActiveId(target.id);
    } else {
      await handleCreateSession(kind);
    }
    showToast(
      kind === 'pet'
        ? '已切换至营业模式：写文案、回评论（隔离主机权限）'
        : '已切换至运维模式：管主机、查日志、跑命令'
    );
  };

  const handleAbort = async (taskId: string) => {
    await api.abortTask(taskId);
    await reloadSessionData(activeId);
  };

  const handleContinueTask = async (taskId: string) => {
    setContinuingId(taskId);
    setStreamDraft('');
    setLiveTools([]);
    setLiveShell(null);
    try {
      await api.continueTask(taskId, 30);
      await reloadSessionData(activeId);
    } finally {
      setContinuingId(null);
    }
  };

  const insertShellPrefix = () => {
    setInput((prev) => (prev.startsWith('/shell ') ? prev : `/shell ${prev}`));
    textareaRef.current?.focus();
  };

  const isLoading = loadingInitial || loadingMessages;

  return (
    <div className="h-full flex overflow-hidden relative">
      {/* Mode Switch Toast */}
      {modeToast && (
        <div
          role="status"
          className="fixed top-16 left-1/2 -translate-x-1/2 z-40 rounded-full bg-[var(--text-primary)] text-white px-4 py-1.5 text-xs font-medium shadow-lg"
        >
          {modeToast}
        </div>
      )}

      {/* Collapsible Session List Drawer */}
      {showSessionsDrawer && (
        <aside className="w-64 shrink-0 border-r border-[var(--border)] bg-[var(--bg-sidebar)] flex flex-col">
          <div className="h-12 px-3.5 border-b border-[var(--border)] flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-primary)]">全部会话</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void handleCreateSession('main')}
                className="btn-secondary h-7 px-2.5 rounded-full text-[11px] inline-flex items-center gap-0.5 cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                运维
              </button>
              <button
                type="button"
                onClick={() => void handleCreateSession('pet')}
                className="btn-secondary h-7 px-2.5 rounded-full text-[11px] inline-flex items-center gap-0.5 cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                营业
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
            {sessions.map((s) => {
              const active = s.id === activeId;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    setActiveId(s.id);
                    setShowSessionsDrawer(false);
                  }}
                  className={`w-full text-left px-3 py-2 rounded-xl border transition cursor-pointer ${
                    active
                      ? 'bg-white border-[var(--border-strong)] text-[var(--text-primary)] shadow-sm font-semibold'
                      : 'border-transparent hover:bg-white/60 text-[var(--text-secondary)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs truncate">{s.title}</span>
                    <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-[var(--neutral-bg)] text-[var(--neutral-text)] shrink-0">
                      {s.kind === 'pet' ? '营业' : s.kind === 'subagent' ? '后台' : '运维'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>
      )}

      {/* Main Chat Column */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Mode Bar + All Sessions Trigger */}
        <div className="px-4 md:px-6 py-2.5 border-b border-[var(--border)]/80 bg-white/55 backdrop-blur-sm flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setShowSessionsDrawer((v) => !v)}
              className={`h-8 px-3 rounded-full text-xs font-medium inline-flex items-center gap-1.5 border transition cursor-pointer ${
                showSessionsDrawer
                  ? 'bg-[var(--text-primary)] border-[var(--text-primary)] text-white'
                  : 'bg-white border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-soft)]'
              }`}
            >
              <History className="h-3.5 w-3.5" />
              <span>全部会话</span>
              <span
                className={`font-mono text-[10.5px] tabular-nums ${
                  showSessionsDrawer ? 'text-white/80' : 'text-[var(--text-muted)]'
                }`}
              >
                {loadingInitial ? '…' : sessions.length}
              </span>
            </button>

            <SegmentedTabs
              size="sm"
              activeKey={currentMode}
              onChange={(key) => void handleSwitchMode(key)}
              items={[
                {
                  key: 'main',
                  label: '运维模式',
                  icon: <Cpu className="h-3.5 w-3.5" />,
                },
                {
                  key: 'pet',
                  label: '营业模式',
                  icon: <Sparkles className="h-3.5 w-3.5" />,
                },
              ]}
            />

            <span className="hidden lg:inline text-xs text-[var(--text-secondary)] truncate">
              {currentMode === 'pet'
                ? '营业：写社媒文案、回外网评论（物理隔离主机权限）'
                : '运维：管主机、查日志、跑命令（高危操作自动送审）'}
            </span>
          </div>

          {runningTask && (
            <button
              type="button"
              onClick={() => void handleAbort(runningTask.id)}
              className="btn-danger-outline h-8 px-3 rounded-full text-xs font-mono inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
              中止任务 ({runningTask.step_count}/{runningTask.max_steps})
            </button>
          )}
        </div>

        {/* Message Stream — anchored cleanly right above the composer (no giant empty middle void!) */}
        <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4 flex flex-col">
          <div className="w-full max-w-3xl mx-auto flex-1 flex flex-col justify-end space-y-4">
            {hasMore && !isLoading && (
              <div className="flex justify-center pb-1">
                <button
                  type="button"
                  onClick={() => void handleLoadOlder()}
                  className="btn-secondary inline-flex items-center gap-1 px-3.5 py-1.5 rounded-full text-xs cursor-pointer"
                >
                  <ChevronUp className="h-3.5 w-3.5" />
                  查看更早消息
                </button>
              </div>
            )}

            {isLoading && <ChatHistorySkeleton />}

            {!isLoading && messages.length === 0 && !streamDraft && (
              <div className="my-auto py-8 flex flex-col items-center text-center">
                <PetAvatar variant="hero" size="lg" interactive state="idle" />
                <h2 className="mt-4 text-[18px] font-bold text-[var(--text-primary)]">
                  {currentMode === 'pet'
                    ? '营业模式已就绪，今天想写什么动态？'
                    : '抠抠已就绪，随时听你差遣'}
                </h2>
                <p className="mt-1.5 text-[13px] text-[var(--text-secondary)] max-w-md">
                  {currentMode === 'pet'
                    ? '当前处于隔离营业模式，只读人设与接单名片，绝不碰主机配置。'
                    : '可以直接聊天排障，或点击下面快捷示例快速体验。'}
                </p>
                <div className="flex flex-wrap justify-center gap-2 mt-5">
                  <button
                    type="button"
                    onClick={() => void handleSend('/shell echo ok')}
                    className="btn-secondary px-4 py-2 rounded-full text-xs cursor-pointer"
                  >
                    试试本机终端
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleSend(
                        '/shell echo "/etc/ssh/sshd_config" | Out-Null; echo "L3_APPROVED"'
                      )
                    }
                    className="btn-secondary px-4 py-2 rounded-full text-xs cursor-pointer"
                  >
                    触发 L3 审批卡片
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSend('帮我去发个广子吐槽我一下')}
                    className="btn-secondary px-4 py-2 rounded-full text-xs cursor-pointer"
                  >
                    写一条吐槽软广
                  </button>
                </div>
              </div>
            )}

            {!isLoading &&
              messages.map((m) => {
                const isUser = m.role === 'user';
                const subagentMatch =
                  !isUser && m.content.match(/^\[后台任务\s+([^\s]+)\s+\(([^)]+)\)\]\s*([\s\S]*)$/);
                const persistedTools = Array.isArray(m.tool_calls)
                  ? (m.tool_calls as ToolCallItem[])
                  : [];

                if (subagentMatch) {
                  const [, taskId, status, body] = subagentMatch;
                  return (
                    <div key={m.id} className="flex items-start gap-2.5">
                      <PetAvatar variant="badge" size="xs" className="mt-1" />
                      <div className="flex-1 max-w-[85%] muse-card-soft rounded-2xl border-l-4 border-l-[var(--primary)] px-4 py-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-[var(--text-primary)]">
                            后台分身回报
                          </span>
                          <span className="font-mono text-[11px] text-[var(--text-muted)]">
                            {status} · {taskId} · {formatTime(m.created_at)}
                          </span>
                        </div>
                        <MarkdownBody
                          content={body ?? ''}
                          onNavigate={onNavigatePath}
                          className="text-[13.5px]"
                        />
                      </div>
                    </div>
                  );
                }

                if (isUser) {
                  return (
                    <div key={m.id} className="flex flex-col items-end gap-1">
                      <div className="max-w-[82%] rounded-3xl rounded-br-lg bg-[#FBEAE7] border border-[#F1CCC6] px-4 py-2.5 text-[14px] leading-[1.65] text-[var(--text-primary)] whitespace-pre-wrap">
                        {m.content}
                      </div>
                      <span className="text-[11px] font-mono text-[var(--text-muted)] px-1.5">
                        {formatTime(m.created_at)}
                      </span>
                    </div>
                  );
                }

                return (
                  <div key={m.id} className="flex items-start gap-2.5">
                    <PetAvatar variant="badge" size="xs" className="mt-1" />
                    <div className="flex-1 min-w-0 flex flex-col items-start gap-1.5">
                      {persistedTools.length > 0 && (
                        <div className="w-full max-w-[88%] space-y-1.5">
                          {persistedTools.map((t, idx) => (
                            <CollapsibleToolPill
                              key={`${m.id}-tool-${idx}`}
                              tool={t.tool}
                              status={t.status}
                              summary={t.summary}
                              detail={
                                t.input
                                  ? `${JSON.stringify(t.input, null, 2)}\n\n→ ${t.summary}`
                                  : t.summary
                              }
                            />
                          ))}
                        </div>
                      )}

                      <div className="max-w-[88%] muse-card-soft rounded-3xl rounded-tl-lg px-4 py-3">
                        <div className="flex items-center gap-2 mb-1 text-[11.5px] text-[var(--text-muted)]">
                          <span className="font-semibold text-[var(--text-secondary)]">抠抠</span>
                          <span>·</span>
                          <span>{currentMode === 'pet' ? '营业模式' : '运维模式'}</span>
                        </div>
                        <MarkdownBody content={m.content} onNavigate={onNavigatePath} />
                      </div>

                      <span className="text-[11px] font-mono text-[var(--text-muted)] px-1.5">
                        {formatTime(m.created_at)}
                      </span>
                    </div>
                  </div>
                );
              })}

            {/* Inline Pending Approval Cards */}
            {!isLoading &&
              pendingInlineApprovals.map((apr) => {
                const isL3 = apr.risk_level === 'L3';
                const preview =
                  typeof apr.payload.command === 'string'
                    ? apr.payload.command
                    : typeof apr.payload.text === 'string'
                      ? apr.payload.text
                      : JSON.stringify(apr.payload, null, 2);

                return (
                  <div
                    key={apr.id}
                    className="ml-9 max-w-[88%] muse-card rounded-2xl overflow-hidden"
                  >
                    <div
                      className={`h-1 w-full ${
                        isL3 ? 'bg-[var(--danger)]' : 'bg-[var(--warning)]'
                      }`}
                    />
                    <div className="p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                          <AlertTriangle
                            className={`h-4 w-4 ${
                              isL3 ? 'text-[var(--danger)]' : 'text-[var(--warning)]'
                            }`}
                          />
                          <span>{apr.title}</span>
                          <span
                            className={`text-[11px] font-mono px-2 py-0.5 rounded-full ${
                              isL3
                                ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                                : 'bg-[var(--warning-soft)] text-[var(--warning)]'
                            }`}
                          >
                            {isL3 ? 'L3 高危' : 'L2 外发'}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => onJumpApprovals(apr.id)}
                          className="text-xs font-medium text-[var(--primary)] hover:underline cursor-pointer"
                        >
                          去审批页编辑
                        </button>
                      </div>

                      {isL3 ? (
                        <div className="rounded-xl bg-[var(--terminal-bg)] border border-[var(--terminal-border)] px-3.5 py-2.5 font-mono text-xs text-[var(--terminal-text)] whitespace-pre-wrap overflow-x-auto">
                          $ {preview}
                        </div>
                      ) : (
                        <div className="rounded-xl bg-[var(--bg-soft)] border border-[var(--border)] px-3.5 py-2.5 text-xs text-[var(--text-primary)] whitespace-pre-wrap leading-relaxed">
                          {preview}
                        </div>
                      )}

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={decidingId === apr.id}
                          onClick={() => void handleInlineDecision(apr.id, 'approve')}
                          className="btn-approve h-9 px-4 rounded-full text-xs inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Check className="h-3.5 w-3.5" />
                          通过
                        </button>
                        <button
                          type="button"
                          disabled={decidingId === apr.id}
                          onClick={() => void handleInlineDecision(apr.id, 'reject')}
                          className="btn-danger h-9 px-4 rounded-full text-xs inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                          拒绝
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}

            {/* Live Collapsible Tool Pills & Streaming Shell */}
            {(liveTools.length > 0 || liveShell) && (
              <div className="ml-9 max-w-[88%] space-y-1.5">
                {liveTools.map((t, idx) => (
                  <CollapsibleToolPill
                    key={`live-tool-${idx}`}
                    tool={t.tool}
                    status={t.status}
                    summary={t.summary}
                  />
                ))}
                {liveShell && (
                  <CollapsibleToolPill
                    tool="exec_shell"
                    status="completed"
                    summary={`$ ${liveShell.command}`}
                    detail={liveShell.output}
                  />
                )}
              </div>
            )}

            {/* Live Streaming Reply */}
            {streamDraft && (
              <div className="flex items-start gap-2.5">
                <PetAvatar variant="badge" state="working" size="xs" className="mt-1" />
                <div className="max-w-[88%] muse-card-soft rounded-3xl rounded-tl-lg px-4 py-3 border-[var(--primary-border)]">
                  <MarkdownBody content={streamDraft} onNavigate={onNavigatePath} />
                  <span className="inline-block w-1.5 h-3.5 bg-[var(--primary)] mt-1 animate-pulse rounded-full" />
                </div>
              </div>
            )}

            {/* Lightweight "Continue +30 turns" pill when latest task paused in WAITING_CONTINUE */}
            {!isLoading && waitingContinueTask && !runningTask && (
              <div className="ml-9 flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={continuingId === waitingContinueTask.id}
                  onClick={() => void handleContinueTask(waitingContinueTask.id)}
                  className="btn-primary h-9 px-4 rounded-full text-xs inline-flex items-center gap-1.5 shadow-[0_4px_12px_rgba(212,86,74,0.22)] cursor-pointer"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  {continuingId === waitingContinueTask.id ? '正在续跑…' : '再给 30 轮继续'}
                </button>
                <span className="text-xs text-[var(--text-secondary)]">
                  已完成本阶段 {waitingContinueTask.step_count} / {waitingContinueTask.max_steps} 轮，点击或回复「继续」即可续跑
                </span>
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        </div>

        {/* Docked Rounded Composer */}
        <div className="px-4 md:px-6 pb-4 pt-2 shrink-0">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSend();
            }}
            className="max-w-3xl mx-auto muse-card rounded-[22px] focus-within:border-[var(--primary)] transition"
          >
            <textarea
              ref={textareaRef}
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder={
                currentMode === 'pet'
                  ? '问抠抠点什么：写社媒文案、吐槽软广或回复评论都行'
                  : '问抠抠点什么：查主机、写文案、回评论都行'
              }
              className="w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none leading-relaxed"
            />

            <div className="px-3.5 pb-3 pt-1 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {currentMode === 'main' && (
                  <button
                    type="button"
                    onClick={insertShellPrefix}
                    className="btn-secondary h-7 px-2.5 rounded-full text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Terminal className="h-3 w-3 text-[var(--text-muted)]" />
                    /shell 命令
                  </button>
                )}
                <span className="text-[11px] text-[var(--text-muted)] hidden sm:inline">
                  Enter 发送 · Shift+Enter 换行
                </span>
              </div>

              {/* Solid Primary Send Button — always unmistakable */}
              <button
                type="submit"
                disabled={!input.trim() || sending}
                aria-label="发送"
                className="btn-primary h-9 px-4 rounded-full text-xs inline-flex items-center gap-1.5 shadow-[0_4px_12px_rgba(212,86,74,0.25)] cursor-pointer"
              >
                <span>发送</span>
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
