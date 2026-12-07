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
  Plus,
  Sparkles,
  Square,
  Star,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type { ApprovalDto, MessageDto, SessionDto, TaskDto } from '@my-agent/shared';
import { api } from '../lib/api';
import type { WsSubscribeFn } from '../lib/ws';
import { MarkdownBody } from './MarkdownBody';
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
        ? 'bg-[var(--gold-soft)] text-[var(--gold-deep)]'
        : status === 'started'
          ? 'bg-[var(--coral-soft)] text-[var(--coral)]'
          : 'bg-[var(--mint-soft)] text-[var(--mint)]';

  const statusLabel =
    status === 'started'
      ? '执行中'
      : status === 'completed'
        ? '完成'
        : status === 'waiting_approval'
          ? '待拍板'
          : '异常';

  return (
    <div className="rounded-2xl bg-[var(--bg-sidebar)]/90 border border-[var(--border)] overflow-hidden max-w-full">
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
          className={`text-[10px] font-medium px-1.5 py-0.2 rounded-full shrink-0 ${statusTone}`}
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

      {/* Deep cocoa mini-terminal revealed only when explicitly clicked */}
      {open && (
        <div className="p-2 pt-0">
          <div className="rounded-xl bg-[var(--terminal-bg)] border border-[var(--terminal-border)] overflow-hidden">
            <div className="px-3 py-1.5 bg-[var(--terminal-header)] border-b border-[var(--terminal-border)] flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-[#EE7E73]/80" />
              <span className="h-2 w-2 rounded-full bg-[#F2B84B]/80" />
              <span className="h-2 w-2 rounded-full bg-[#3EAD7B]/80" />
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

export function ChatView({ subscribeWs, onJumpApprovals, onApprovalDecided }: ChatViewProps) {
  const [sessions, setSessions] = useState<SessionDto[]>([]);
  const [activeId, setActiveId] = useState<string>('');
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
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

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
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;
    api
      .getSessionMessages(activeId, 30)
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
      .catch(() => {});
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
          ['COMPLETED', 'FAILED', 'ABORTED', 'WAITING_APPROVAL'].includes(event.payload.status)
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
  const runningTask = tasks.find((t) => t.status === 'RUNNING' || t.status === 'PENDING');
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
      kind === 'pet' ? '抠抠 · 营业对话' : '抠抠 · 主对话'
    );
    const list = await api.listSessions();
    setSessions(list);
    setActiveId(created.id);
    setShowSessionsDrawer(false);
  };

  const handleSwitchMode = async (kind: 'main' | 'pet') => {
    const target = kind === 'main' ? mainSession : petSession;
    if (target) {
      setActiveId(target.id);
    } else {
      await handleCreateSession(kind);
    }
  };

  const handleAbort = async (taskId: string) => {
    await api.abortTask(taskId);
    await reloadSessionData(activeId);
  };

  const insertShellPrefix = () => {
    setInput((prev) => (prev.startsWith('/shell ') ? prev : `/shell ${prev}`));
    textareaRef.current?.focus();
  };

  return (
    <div className="h-full flex overflow-hidden relative">
      {/* Collapsible Session Drawer */}
      {showSessionsDrawer && (
        <aside className="w-64 shrink-0 border-r border-[var(--border)] bg-[var(--bg-sidebar)]/85 backdrop-blur flex flex-col">
          <div className="h-12 px-3.5 border-b border-[var(--border)] flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-primary)]">全部会话</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void handleCreateSession('main')}
                className="h-6 px-2 rounded-full bg-white hover:bg-[var(--bg-soft)] border border-[var(--border)] text-[11px] text-[var(--text-secondary)] inline-flex items-center gap-0.5 cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                主对话
              </button>
              <button
                type="button"
                onClick={() => void handleCreateSession('pet')}
                className="h-6 px-2 rounded-full bg-[var(--gold-soft)] hover:opacity-90 border border-[var(--gold-border)] text-[11px] text-[var(--gold-deep)] inline-flex items-center gap-0.5 cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                营业台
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
                  className={`w-full text-left px-3 py-2 rounded-2xl border transition cursor-pointer ${
                    active
                      ? 'bg-white border-[var(--border)] text-[var(--text-primary)] shadow-sm font-medium'
                      : 'border-transparent hover:bg-white/60 text-[var(--text-secondary)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs truncate">{s.title}</span>
                    <span className="text-[10px] font-mono text-[var(--text-muted)] shrink-0">
                      {s.kind}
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
        {/* Clean Minimal Sub-header */}
        <div className="h-11 px-4 md:px-6 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setShowSessionsDrawer((v) => !v)}
              className={`h-7 px-3 rounded-full text-xs inline-flex items-center gap-1.5 border transition cursor-pointer ${
                showSessionsDrawer
                  ? 'bg-white border-[var(--border-strong)] text-[var(--text-primary)] shadow-sm'
                  : 'bg-[var(--bg-sidebar)]/80 border-[var(--border)] text-[var(--text-secondary)] hover:bg-white'
              }`}
            >
              <History className="h-3.5 w-3.5 text-[var(--coral)]" />
              <span className="truncate max-w-[170px] font-medium">
                {activeSession?.title || '抠抠 · 对话'}
              </span>
            </button>

            {activeSession?.kind === 'pet' && (
              <span className="inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full bg-[var(--gold-soft)] border border-[var(--gold-border)] text-[var(--gold-deep)] font-medium">
                <Star className="h-3 w-3 fill-current" />
                抠抠营业隔离层
              </span>
            )}
          </div>

          {runningTask && (
            <button
              type="button"
              onClick={() => void handleAbort(runningTask.id)}
              className="h-7 px-3 rounded-full bg-[var(--danger-soft)] border border-[var(--danger-border)] text-[var(--danger)] text-[11px] font-mono inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
              中止 {runningTask.step_count}/{runningTask.max_steps}
            </button>
          )}
        </div>

        {/* Message Stream */}
        <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4">
          <div className="max-w-3xl mx-auto space-y-5">
            {hasMore && (
              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={() => void handleLoadOlder()}
                  className="inline-flex items-center gap-1 px-3.5 py-1 rounded-full bg-white hover:bg-[var(--bg-soft)] border border-[var(--border)] text-xs text-[var(--text-secondary)] shadow-sm cursor-pointer"
                >
                  <ChevronUp className="h-3.5 w-3.5" />
                  查看更早消息
                </button>
              </div>
            )}

            {messages.length === 0 && !streamDraft && (
              <div className="py-12 flex flex-col items-center text-center">
                <PetAvatar state="idle" size="lg" />
                <h2 className="mt-5 text-lg font-bold text-[var(--text-primary)]">
                  {activeSession?.kind === 'pet'
                    ? '抱紧星星金币！今天想发点什么动态？'
                    : '抠抠在线，2C4G 内存我帮你省着花'}
                </h2>
                <p className="mt-1 text-xs text-[var(--text-secondary)]">
                  {activeSession?.kind === 'pet'
                    ? '我在独立营业层，绝不碰你的服务器配置和密钥'
                    : '点我可以触发彩蛋，或直接聊天、排障、试一试快捷指令'}
                </p>
                <div className="flex flex-wrap justify-center gap-2 mt-5">
                  <button
                    type="button"
                    onClick={() => void handleSend('/shell echo ok')}
                    className="px-4 py-2 rounded-full bg-white hover:bg-[var(--bg-soft)] border border-[var(--border)] shadow-sm text-xs text-[var(--text-primary)] font-medium transition cursor-pointer"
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
                    className="px-4 py-2 rounded-full bg-[var(--gold-soft)] hover:opacity-90 border border-[var(--gold-border)] text-xs text-[var(--gold-deep)] font-medium transition cursor-pointer"
                  >
                    触发 L3 审批卡片
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSend('帮我去发个广子吐槽我一下')}
                    className="px-4 py-2 rounded-full bg-[var(--coral-soft)] hover:opacity-90 border border-[var(--coral-border)] text-xs text-[var(--coral)] font-medium transition cursor-pointer"
                  >
                    让抠抠写条吐槽广子
                  </button>
                </div>
              </div>
            )}

            {messages.map((m) => {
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
                    <PetAvatar
                      state="idle"
                      size="xs"
                      showBadge={false}
                      animated={false}
                      interactive={false}
                      className="mt-1"
                    />
                    <div className="flex-1 max-w-[85%] muse-card-soft rounded-2xl border-l-4 border-l-[var(--gold)] px-4 py-3 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--gold-deep)]">
                          <Star className="h-3.5 w-3.5 fill-[var(--gold)] text-[var(--gold)]" />
                          抠抠分身回报
                          <code className="font-mono text-[var(--text-muted)] font-normal">
                            {taskId}
                          </code>
                        </span>
                        <span className="font-mono text-[var(--text-muted)]">
                          {status} · {formatTime(m.created_at)}
                        </span>
                      </div>
                      <MarkdownBody content={body ?? ''} className="text-[13.5px]" />
                    </div>
                  </div>
                );
              }

              if (isUser) {
                return (
                  <div key={m.id} className="flex flex-col items-end gap-1">
                    <div className="max-w-[82%] rounded-3xl rounded-br-lg bg-[#FFEFE9] border border-[#F7D6CC] px-4 py-2.5 text-[14px] leading-[1.65] text-[var(--text-primary)] whitespace-pre-wrap shadow-[0_3px_12px_rgba(238,126,115,0.08)]">
                      {m.content}
                    </div>
                    <span className="text-[10px] font-mono text-[var(--text-muted)] px-1.5">
                      {formatTime(m.created_at)}
                    </span>
                  </div>
                );
              }

              return (
                <div key={m.id} className="flex items-start gap-2.5">
                  <PetAvatar
                    state="idle"
                    size="xs"
                    showBadge={false}
                    animated={false}
                    bubblePlacement="right"
                    className="mt-1"
                  />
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
                      <div className="flex items-center gap-1.5 mb-1.5 text-[11px]">
                        {activeSession?.kind === 'pet' ? (
                          <span className="inline-flex items-center gap-1 text-[var(--gold-deep)] font-medium">
                            <Sparkles className="h-3 w-3 text-[var(--gold)]" />
                            抠抠 · Coco
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[var(--text-muted)] font-medium">
                            <Cpu className="h-3 w-3 text-[var(--coral)]" />
                            抠抠 · Coco
                          </span>
                        )}
                      </div>
                      <MarkdownBody content={m.content} />
                    </div>

                    <span className="text-[10px] font-mono text-[var(--text-muted)] px-1.5">
                      {formatTime(m.created_at)}
                    </span>
                  </div>
                </div>
              );
            })}

            {/* Inline Pending Approval Cards */}
            {pendingInlineApprovals.map((apr) => {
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
                  className="ml-9 max-w-[88%] muse-card rounded-[22px] overflow-hidden"
                >
                  <div
                    className={`h-1 w-full ${
                      isL3 ? 'bg-[var(--danger)]' : 'bg-[var(--gold)]'
                    }`}
                  />
                  <div className="p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                        <AlertTriangle
                          className={`h-4 w-4 ${
                            isL3 ? 'text-[var(--danger)]' : 'text-[var(--gold-deep)]'
                          }`}
                        />
                        <span>{apr.title}</span>
                        <span
                          className={`text-[10px] font-mono px-2 py-0.5 rounded-full ${
                            isL3
                              ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                              : 'bg-[var(--gold-soft)] text-[var(--gold-deep)]'
                          }`}
                        >
                          {apr.risk_level}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => onJumpApprovals(apr.id)}
                        className="text-[11px] text-[var(--text-muted)] hover:text-[var(--coral)] transition cursor-pointer"
                      >
                        去审批箱编辑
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
                        className="h-8 px-4 rounded-full bg-[var(--coral)] hover:bg-[var(--coral-hover)] text-white text-xs font-semibold inline-flex items-center gap-1 transition cursor-pointer"
                      >
                        <Check className="h-3.5 w-3.5" />
                        批准执行
                      </button>
                      <button
                        type="button"
                        disabled={decidingId === apr.id}
                        onClick={() => void handleInlineDecision(apr.id, 'reject')}
                        className="h-8 px-3.5 rounded-full bg-[var(--bg-soft)] hover:bg-[var(--bg-hover)] border border-[var(--border)] text-[var(--text-secondary)] text-xs inline-flex items-center gap-1 transition cursor-pointer"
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

            {/* Live Streaming Reply with Markdown */}
            {streamDraft && (
              <div className="flex items-start gap-2.5">
                <PetAvatar
                  state="working"
                  size="xs"
                  showBadge={false}
                  interactive={false}
                  className="mt-1"
                />
                <div className="max-w-[88%] muse-card-soft rounded-3xl rounded-tl-lg px-4 py-3 border-[var(--coral-border)]">
                  <MarkdownBody content={streamDraft} />
                  <span className="inline-block w-1.5 h-3.5 bg-[var(--coral)] mt-1 animate-pulse rounded-full" />
                </div>
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        </div>

        {/* Floating White Rounded Composer */}
        <div className="px-4 md:px-6 pb-4 pt-2">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSend();
            }}
            className="max-w-3xl mx-auto muse-card rounded-[24px] focus-within:border-[var(--coral-border)] transition"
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
                activeSession?.kind === 'pet'
                  ? '和抠抠聊两句，或让它起草一条赚电费的吐槽广子…'
                  : '和抠抠说点什么吧，或输入 /shell 直接指挥主机…'
              }
              className="w-full resize-none bg-transparent px-5 pt-4 pb-1 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none leading-relaxed"
            />

            <div className="px-3.5 pb-3 pt-1 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <div className="inline-flex rounded-full bg-[var(--bg-sidebar)] border border-[var(--border)] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => void handleSwitchMode('main')}
                    className={`px-2.5 py-1 rounded-full inline-flex items-center gap-1 transition cursor-pointer ${
                      activeSession?.kind !== 'pet'
                        ? 'bg-white text-[var(--text-primary)] font-semibold shadow-sm'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Cpu className="h-3 w-3 text-[var(--coral)]" />
                    抠抠 · 运维
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSwitchMode('pet')}
                    className={`px-2.5 py-1 rounded-full inline-flex items-center gap-1 transition cursor-pointer ${
                      activeSession?.kind === 'pet'
                        ? 'bg-white text-[var(--gold-deep)] font-semibold shadow-sm'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Sparkles className="h-3 w-3 text-[var(--gold)]" />
                    抠抠 · 营业
                  </button>
                </div>

                {activeSession?.kind !== 'pet' && (
                  <button
                    type="button"
                    onClick={insertShellPrefix}
                    className="px-2.5 py-1 rounded-full text-[11px] font-mono text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-sidebar)] transition cursor-pointer"
                  >
                    /shell
                  </button>
                )}
              </div>

              <button
                type="submit"
                disabled={!input.trim() || sending}
                aria-label="发送"
                className="h-9 w-9 rounded-full bg-[var(--coral)] hover:bg-[var(--coral-hover)] disabled:opacity-35 text-white flex items-center justify-center shadow-[0_4px_14px_rgba(238,126,115,0.32)] transition cursor-pointer"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
