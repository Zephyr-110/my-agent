import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bot,
  Check,
  ChevronUp,
  Cpu,
  MessageSquarePlus,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type { ApprovalDto, MessageDto, SessionDto, TaskDto } from '@my-agent/shared';
import { api } from '../lib/api';
import type { WsSubscribeFn } from '../lib/ws';

interface LiveToolBadge {
  tool: string;
  status: string;
  summary: string;
  approval_id?: string;
}

interface ChatViewProps {
  subscribeWs: WsSubscribeFn;
  onJumpApprovals: (approvalId?: string) => void;
  onApprovalDecided: () => void;
}

export function ChatView({ subscribeWs, onJumpApprovals, onApprovalDecided }: ChatViewProps) {
  const [sessions, setSessions] = useState<SessionDto[]>([]);
  const [activeId, setActiveId] = useState<string>('');
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [tasks, setTasks] = useState<TaskDto[]>([]);
  const [sessionApprovals, setSessionApprovals] = useState<ApprovalDto[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [streamDraft, setStreamDraft] = useState('');
  const [liveTools, setLiveTools] = useState<LiveToolBadge[]>([]);
  const [liveShell, setLiveShell] = useState<string>('');
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const reloadSessionData = useCallback(async (sid: string) => {
    if (!sid) return;
    const data = await api.getSessionMessages(sid, 30);
    setMessages(data.messages);
    setTasks(data.tasks);
    setSessionApprovals(data.approvals);
    setHasMore(data.messages.length >= 30);
    setStreamDraft('');
    setLiveTools([]);
    setLiveShell('');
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
        setLiveShell('');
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
        setLiveShell((prev) => `${prev}${event.payload.chunk}`.slice(-4000));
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
    setLiveShell('');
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
      kind === 'pet' ? '电子宠物新会话' : '主机管家新会话'
    );
    const list = await api.listSessions();
    setSessions(list);
    setActiveId(created.id);
  };

  const handleAbort = async (taskId: string) => {
    await api.abortTask(taskId);
    await reloadSessionData(activeId);
  };

  const kindBadge = (kind: SessionDto['kind']) => {
    switch (kind) {
      case 'main':
        return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
      case 'pet':
        return 'bg-pink-500/15 text-pink-300 border-pink-500/30';
      case 'subagent':
        return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
      case 'heartbeat':
        return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
    }
  };

  return (
    <div className="flex h-full flex-col md:flex-row overflow-hidden">
      {/* Session List */}
      <div className="w-full md:w-64 shrink-0 border-b md:border-b-0 md:border-r border-zinc-800/80 bg-zinc-900/40 flex flex-col max-h-44 md:max-h-none">
        <div className="p-3 border-b border-zinc-800/80 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            会话列表
          </span>
          <div className="flex gap-1">
            <button
              onClick={() => void handleCreateSession('main')}
              title="新建运维主对话"
              className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-emerald-300 cursor-pointer"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => void handleCreateSession('pet')}
              title="新建电子宠物对话（物理无 Shell 权限）"
              className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-pink-300 cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        <div className="flex md:flex-col overflow-x-auto md:overflow-y-auto p-2 gap-1.5">
          {sessions.map((s) => (
            <button
              key={s.id}
              onClick={() => setActiveId(s.id)}
              className={`text-left px-3 py-2 rounded-xl border transition shrink-0 md:shrink cursor-pointer ${
                s.id === activeId
                  ? 'bg-zinc-800/90 border-zinc-700 text-zinc-100'
                  : 'bg-transparent border-transparent hover:bg-zinc-800/40 text-zinc-400'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium truncate max-w-[140px]">{s.title}</span>
                <span
                  className={`text-[10px] px-1.5 py-0.5 rounded border ${kindBadge(s.kind)}`}
                >
                  {s.kind}
                </span>
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Main Conversation Stream */}
      <div className="flex-1 flex flex-col min-w-0 bg-zinc-950">
        {/* Session Header */}
        <div className="px-4 py-3 border-b border-zinc-800/80 flex items-center justify-between gap-2 bg-zinc-950/80">
          <div className="flex items-center gap-2.5 min-w-0">
            {activeSession?.kind === 'pet' ? (
              <Sparkles className="h-4 w-4 text-pink-400 shrink-0" />
            ) : (
              <Cpu className="h-4 w-4 text-emerald-400 shrink-0" />
            )}
            <div className="truncate">
              <div className="text-sm font-medium text-zinc-100 truncate">
                {activeSession?.title || '选择会话'}
              </div>
              <div className="text-[11px] text-zinc-500">
                {activeSession?.kind === 'pet'
                  ? '电子宠物隔离模式 · 物理禁用 Shell 与 ops/projects 目录'
                  : '冷血内核模式 · 完整 ops-hand Shell + L3 安全安检门'}
              </div>
            </div>
          </div>

          {runningTask && (
            <button
              onClick={() => void handleAbort(runningTask.id)}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 text-xs cursor-pointer"
            >
              <Square className="h-3 w-3 fill-current" />
              中止 ({runningTask.step_count}/{runningTask.max_steps})
            </button>
          )}
        </div>

        {/* Messages */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
          {hasMore && (
            <div className="flex justify-center">
              <button
                onClick={() => void handleLoadOlder()}
                className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-400 cursor-pointer"
              >
                <ChevronUp className="h-3.5 w-3.5" />
                加载更早消息
              </button>
            </div>
          )}

          {messages.length === 0 && !streamDraft && (
            <div className="h-full flex flex-col items-center justify-center text-center text-zinc-500 py-12">
              <Bot className="h-10 w-10 mb-3 text-zinc-700" />
              <p className="text-sm text-zinc-400">发送消息开始指挥你的 2C4G 个人智能体</p>
              <div className="flex flex-wrap justify-center gap-2 mt-4">
                <button
                  onClick={() => void handleSend('/shell echo "Hello from ops-hand"')}
                  className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-300 cursor-pointer"
                >
                  测试 /shell 执行
                </button>
                <button
                  onClick={() => void handleSend('/shell ufw allow 443/tcp')}
                  className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-amber-500/30 text-xs text-amber-300 cursor-pointer"
                >
                  触发 L3 审批拦截演示
                </button>
                <button
                  onClick={() => void handleSend('帮我去发个广子吐槽我一下')}
                  className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-pink-500/30 text-xs text-pink-300 cursor-pointer"
                >
                  触发电子宠物吐槽广子
                </button>
              </div>
            </div>
          )}

          {messages.map((m) => {
            const persistedTools = Array.isArray(m.tool_calls)
              ? (m.tool_calls as LiveToolBadge[])
              : [];
            return (
              <div
                key={m.id}
                className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'} gap-1.5`}
              >
                {persistedTools.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 max-w-[85%]">
                    {persistedTools.map((t, i) => (
                      <span
                        key={`${m.id}-tool-${i}`}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-300"
                      >
                        <Wrench className="h-3 w-3 text-sky-400" />
                        <span className="font-mono text-sky-300">{t.tool}</span>
                        <span className="text-zinc-500">· {t.status}</span>
                      </span>
                    ))}
                  </div>
                )}
                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap leading-relaxed ${
                    m.role === 'user'
                      ? 'bg-emerald-600/20 border border-emerald-500/30 text-emerald-50'
                      : 'bg-zinc-900 border border-zinc-800/90 text-zinc-200'
                  }`}
                >
                  {m.content}
                </div>
              </div>
            );
          })}

          {/* Inline Pending Approval Cards */}
          {pendingInlineApprovals.map((apr) => {
            const preview =
              typeof apr.payload.command === 'string'
                ? apr.payload.command
                : typeof apr.payload.text === 'string'
                  ? apr.payload.text
                  : JSON.stringify(apr.payload);
            const isL3 = apr.risk_level === 'L3';
            return (
              <div
                key={apr.id}
                className={`max-w-[90%] rounded-2xl border p-3.5 space-y-2.5 ${
                  isL3
                    ? 'border-red-500/40 bg-red-950/20'
                    : 'border-amber-500/30 bg-amber-950/15'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                    <ShieldAlert
                      className={`h-4 w-4 ${isL3 ? 'text-red-400' : 'text-amber-400'}`}
                    />
                    <span>
                      [{apr.risk_level}] {apr.title}
                    </span>
                  </div>
                  <button
                    onClick={() => onJumpApprovals(apr.id)}
                    className="text-[11px] text-zinc-400 hover:text-zinc-200 underline cursor-pointer"
                  >
                    在审批箱编辑
                  </button>
                </div>
                <pre className="rounded-lg bg-zinc-950/90 border border-zinc-800 p-2.5 text-xs font-mono text-zinc-200 whitespace-pre-wrap">
                  {preview}
                </pre>
                <div className="flex items-center gap-2">
                  <button
                    disabled={decidingId === apr.id}
                    onClick={() => void handleInlineDecision(apr.id, 'approve')}
                    className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-xs cursor-pointer"
                  >
                    <Check className="h-3.5 w-3.5" />
                    立即放行
                  </button>
                  <button
                    disabled={decidingId === apr.id}
                    onClick={() => void handleInlineDecision(apr.id, 'reject')}
                    className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 text-xs cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                    拒绝
                  </button>
                </div>
              </div>
            );
          })}

          {/* Live Tool Calls & Streaming Shell Output */}
          {liveTools.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {liveTools.map((t, idx) => (
                <div
                  key={`${t.tool}-${idx}`}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-300"
                >
                  <Wrench className="h-3.5 w-3.5 text-sky-400" />
                  <span className="font-mono text-sky-300">{t.tool}</span>
                  <span className="text-zinc-500">· {t.status}</span>
                </div>
              ))}
            </div>
          )}

          {liveShell && (
            <div className="rounded-xl bg-black border border-zinc-800 p-3 font-mono text-xs text-emerald-300 overflow-x-auto">
              <div className="flex items-center gap-1.5 text-zinc-500 mb-1.5">
                <Terminal className="h-3.5 w-3.5" />
                <span>ops.shell_output (streaming)</span>
              </div>
              <pre className="whitespace-pre-wrap">{liveShell}</pre>
            </div>
          )}

          {streamDraft && (
            <div className="flex justify-start">
              <div className="max-w-[85%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap bg-zinc-900 border border-emerald-500/30 text-zinc-100">
                {streamDraft}
                <span className="inline-block w-1.5 h-4 bg-emerald-400 ml-1 animate-pulse align-middle" />
              </div>
            </div>
          )}

          <div ref={bottomRef} />
        </div>

        {/* Input Box */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSend();
          }}
          className="p-3 border-t border-zinc-800/80 bg-zinc-900/40"
        >
          <div className="flex items-end gap-2">
            <textarea
              rows={1}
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
                  ? '和电子宠物聊两句，或让它起草一条吐槽广子...'
                  : '输入指令，或 /shell <命令> 直接调 ops-hand...'
              }
              className="flex-1 resize-none rounded-xl bg-zinc-950 border border-zinc-800 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/60"
            />
            <button
              type="submit"
              disabled={!input.trim() || sending}
              className="h-10 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-zinc-950 font-medium text-sm flex items-center gap-1.5 cursor-pointer"
            >
              <Send className="h-4 w-4" />
              发送
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
