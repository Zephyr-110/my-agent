import crypto from 'node:crypto';
import { type ModelMessage, type ToolSet, tool } from 'ai';
import { z } from 'zod';
import { type Attachment, type TaskMode, canonicalJson } from '@my-agent/shared';
import type { HandClientLike } from '../adapters/hand-client.js';
import type { LlmRouter } from '../adapters/llm.js';
import type { NotifyAdapter } from '../adapters/notify.js';
import { computeParamsSha256, hmacSecretFingerprint } from '../approval/hmac.js';
import type { ApprovalService } from '../approval/service.js';
import type { WsHub } from '../gateway/ws-hub.js';
import { crossPetSanitizationGate } from '../boundary/pet-boundary.js';
import type { UploadService } from '../media/uploads.js';
import { maybeCompactSession } from '../memory/compaction.js';
import type { AgentDatabase, TaskRecord } from '../memory/db.js';
import type { VaultManager } from '../memory/vault.js';
import type { PetPersonaService } from '../persona/pet.js';
import { AsyncSemaphore } from '../utils/id.js';
import type { OpsPetBridgeService } from './ops-pet-bridge.js';
import {
  ApprovalPauseSignal,
  type PendingToolApprovalCheckpoint,
  type RegisteredTool,
  ToolRegistry,
} from './tool-registry.js';

const DEFAULT_MAIN_MAX_STEPS = 30;
const DEFAULT_SUBAGENT_MAX_STEPS = 50;
const DEFAULT_CONTINUE_EXTRA_TURNS = 30;
const SAME_ERROR_CIRCUIT_THRESHOLD = 3;
const LOOP_SIG_WINDOW = 12;
const LOOP_HARD_REPEAT_THRESHOLD = 4;
const LOOP_SOFT_WARNING_TEXT =
  '检测到你正在重复或来回振荡调用同一工具，禁止继续以相同参数重试，请立刻更换排查思路或向主人汇报当前进展。';
const CONTINUE_PROMPT_REGEX = /^(继续|继续吧|继续跑|接着查|接着做|续跑|continue|resume)[。！!.\s]*$/i;

export interface RuntimeEngineOptions {
  mainMaxSteps?: number;
  subagentMaxSteps?: number;
  handHmacSecret?: string;
  opsPetBridge?: OpsPetBridgeService;
  uploads?: UploadService;
}

export function computeToolCallSignature(
  toolName: string,
  input: Record<string, unknown>
): string {
  const hash = crypto
    .createHash('sha256')
    .update(canonicalJson(input), 'utf8')
    .digest('hex');
  return `${toolName}:${hash}`;
}

function countTrailingRepeats(sigs: string[]): number {
  if (sigs.length === 0) return 0;
  const last = sigs[sigs.length - 1]!;
  let count = 0;
  for (let i = sigs.length - 1; i >= 0; i -= 1) {
    if (sigs[i] === last) count += 1;
    else break;
  }
  return count;
}

function isPingPongOscillation(sigs: string[]): boolean {
  const n = sigs.length;
  if (n < 4) return false;
  return sigs[n - 4] === sigs[n - 2] && sigs[n - 3] === sigs[n - 1] && sigs[n - 4] !== sigs[n - 3];
}

function attachLoopSoftWarning(output: unknown): unknown {
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    return {
      ...(output as Record<string, unknown>),
      _system_warning: LOOP_SOFT_WARNING_TEXT,
    };
  }
  return {
    result: output,
    _system_warning: LOOP_SOFT_WARNING_TEXT,
  };
}

function isHmacOrTokenFailure(msg: string): boolean {
  return /INVALID_TOKEN|HMAC signature verification failed|Malformed approval token|params_sha256 mismatch/i.test(
    msg
  );
}

function isHandTransportFailure(msg: string): boolean {
  return /ops-hand 未启动|ops-hand 请求超时|ops-hand 连接异常|ops-hand closed connection/i.test(msg);
}

interface RecordedToolCall {
  tool: string;
  input: Record<string, unknown>;
  status: 'completed' | 'error' | 'waiting_approval';
  summary: string;
  approval_id?: string;
}

interface ToolResultPartItem {
  type: 'tool-result';
  toolCallId: string;
  toolName: string;
  output: { type: 'json'; value: unknown };
}

interface QueuedToolCall {
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
}

interface TaskCheckpoint {
  messages: ModelMessage[];
  pendingTool?: PendingToolApprovalCheckpoint;
  completedToolResults?: ToolResultPartItem[];
  remainingToolCalls?: QueuedToolCall[];
  recordedToolCalls?: RecordedToolCall[];
  recentToolSigs?: string[];
  stepLimitReached?: boolean;
}

interface RestoredTurnState {
  completedToolResults: ToolResultPartItem[];
  remainingToolCalls: QueuedToolCall[];
}

export class RuntimeEngine {
  public readonly subagentSemaphore = new AsyncSemaphore(3);
  private readonly runningControllers = new Map<string, AbortController>();
  private readonly toolRegistry = new ToolRegistry();
  private readonly mainMaxSteps: number;
  private readonly subagentMaxSteps: number;
  private readonly handHmacFp: string;
  private readonly opsPetBridge?: OpsPetBridgeService;
  private readonly uploads?: UploadService;

  constructor(
    private readonly db: AgentDatabase,
    private readonly vault: VaultManager,
    private readonly llm: LlmRouter,
    private readonly hand: HandClientLike,
    private readonly approvals: ApprovalService,
    private readonly pet: PetPersonaService,
    private readonly notify: NotifyAdapter,
    private readonly wsHub: WsHub,
    options: RuntimeEngineOptions = {}
  ) {
    this.mainMaxSteps = options.mainMaxSteps ?? DEFAULT_MAIN_MAX_STEPS;
    this.subagentMaxSteps = options.subagentMaxSteps ?? DEFAULT_SUBAGENT_MAX_STEPS;
    this.handHmacFp = options.handHmacSecret
      ? hmacSecretFingerprint(options.handHmacSecret)
      : 'unknown';
    this.opsPetBridge = options.opsPetBridge;
    this.uploads = options.uploads;
    this.approvals.setTaskResumeHandler((input) => this.resumeTaskAfterApproval(input));
    this.registerLegacyInlineTools();
  }

  registerTool(entry: RegisteredTool): void {
    this.toolRegistry.register(entry);
  }

  registerTools(entries: readonly RegisteredTool[]): void {
    this.toolRegistry.registerMany(entries);
  }

  /**
   * Entrypoint for user messages posted to a session.
   * Creates the user message + task immediately and kicks off the async loop.
   * If user sends "继续" after a step-limit pause, automatically resumes from saved checkpoint!
   */
  enqueueUserMessage(input: {
    sessionId: string;
    content: string;
    attachments?: Attachment[];
  }): { messageId: string; taskId: string } {
    const session = this.db.getSession(input.sessionId);
    if (!session) {
      throw new Error(`Session "${input.sessionId}" not found`);
    }

    const prevTask = this.db.getLatestTaskRecord(session.id);
    const attachments = input.attachments ?? [];

    const msg = this.db.addMessage({
      sessionId: session.id,
      role: 'user',
      content: input.content,
      attachments,
    });

    if (
      attachments.length === 0 &&
      prevTask?.checkpoint_json &&
      CONTINUE_PROMPT_REGEX.test(input.content.trim())
    ) {
      try {
        const cp = JSON.parse(prevTask.checkpoint_json) as TaskCheckpoint;
        if (
          (prevTask.status === 'WAITING_CONTINUE' || cp.stepLimitReached) &&
          Array.isArray(cp.messages) &&
          cp.messages.length > 0
        ) {
          const resumed = this.continueTask(prevTask.id, DEFAULT_CONTINUE_EXTRA_TURNS, input.content);
          if (resumed) {
            return { messageId: msg.id, taskId: resumed.id };
          }
        }
      } catch {
        // fallback to normal new task
      }
    }

    const mode: TaskMode = session.kind === 'pet' ? 'pet_social' : 'ops';
    const maxSteps = session.kind === 'subagent' ? this.subagentMaxSteps : this.mainMaxSteps;
    const goalText =
      input.content.trim().length > 0
        ? input.content.slice(0, 500)
        : `[附件消息: ${attachments.map((a) => a.name).join(', ').slice(0, 200)}]`;

    const task = this.db.createTask({
      sessionId: session.id,
      mode,
      goal: goalText,
      maxSteps,
      status: 'PENDING',
    });

    this.broadcastTaskStatus(task, 'Task queued');
    setImmediate(() => {
      void this.executeTask(task.id);
    });

    return { messageId: msg.id, taskId: task.id };
  }

  /**
   * Continues a task that paused in `WAITING_CONTINUE` by granting additional turns (default +30)
   * and restoring `messages` + `recordedToolCalls` + `recentToolSigs` from `checkpoint_json`.
   */
  continueTask(
    taskId: string,
    extraTurns = DEFAULT_CONTINUE_EXTRA_TURNS,
    continuationPrompt = '主人已批准追加轮次，请基于刚才的阶段总结继续执行下一步计划。'
  ): TaskRecord | null {
    const task = this.db.getTask(taskId);
    if (!task || !task.checkpoint_json) return null;

    let cp: TaskCheckpoint;
    try {
      cp = JSON.parse(task.checkpoint_json) as TaskCheckpoint;
    } catch {
      return null;
    }
    if (task.status !== 'WAITING_CONTINUE' && !cp.stepLimitReached) return null;
    if (!Array.isArray(cp.messages)) return null;

    const grant = Math.max(1, Math.min(100, Math.floor(extraTurns || DEFAULT_CONTINUE_EXTRA_TURNS)));
    const nextMaxSteps = Math.max(task.max_steps, task.step_count) + grant;
    const resumedMessages: ModelMessage[] = [
      ...cp.messages,
      { role: 'user', content: continuationPrompt },
    ];
    const updated = this.db.updateTask(task.id, {
      status: 'PENDING',
      max_steps: nextMaxSteps,
      checkpoint_json: null,
      result_summary: null,
    })!;
    this.broadcastTaskStatus(updated, `已追加 ${grant} 轮，继续执行（上限 ${nextMaxSteps} 轮）`);
    setImmediate(() => {
      void this.executeTask(
        updated.id,
        resumedMessages,
        cp.recordedToolCalls ?? [],
        undefined,
        cp.recentToolSigs ?? []
      );
    });
    return updated;
  }

  /** Backward-compatible alias for `continueTask`. */
  resumeStepLimitedTask(taskId: string, continuationPrompt?: string): TaskRecord | null {
    return this.continueTask(taskId, DEFAULT_CONTINUE_EXTRA_TURNS, continuationPrompt);
  }

  /**
   * Spawns a background sub-agent with isolated context and configurable step budget.
   */
  spawnSubagentTask(input: {
    parentTaskId: string;
    parentSessionId: string;
    goal: string;
    mode?: TaskMode;
  }): { sessionId: string; taskId: string } {
    const mode: TaskMode = input.mode ?? 'ops';
    const subSession = this.db.createSession({
      kind: 'subagent',
      title: `后台任务: ${input.goal.slice(0, 36)}`,
    });
    this.db.addMessage({
      sessionId: subSession.id,
      role: 'user',
      content: input.goal,
    });
    const task = this.db.createTask({
      sessionId: subSession.id,
      parentTaskId: input.parentTaskId,
      mode,
      goal: input.goal,
      maxSteps: this.subagentMaxSteps,
      status: 'PENDING',
    });

    void this.subagentSemaphore.runExclusive(async () => {
      try {
        await this.executeTask(task.id);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        this.db.updateTask(task.id, {
          status: 'FAILED',
          result_summary: `后台任务异常终止：${errMsg}`,
        });
      }
      const finished = this.db.getTask(task.id);
      if (finished) {
        const body =
          finished.result_summary ||
          (finished.status === 'FAILED' ? '后台任务因工具执行失败而中止。' : '（已完成）');
        this.db.addMessage({
          sessionId: input.parentSessionId,
          role: 'assistant',
          content: `[后台任务 ${task.id} (${finished.status})]\n${body}`,
        });
      }
    });

    return { sessionId: subSession.id, taskId: task.id };
  }

  abortTask(taskId: string): TaskRecord | null {
    const task = this.db.getTask(taskId);
    if (!task) return null;

    const controller = this.runningControllers.get(taskId);
    if (controller) {
      controller.abort();
      this.runningControllers.delete(taskId);
    }

    if (
      task.status === 'PENDING' ||
      task.status === 'RUNNING' ||
      task.status === 'WAITING_APPROVAL' ||
      task.status === 'WAITING_CONTINUE'
    ) {
      const updated = this.db.updateTask(taskId, {
        status: 'ABORTED',
        result_summary: 'Task aborted by user',
      })!;
      this.broadcastTaskStatus(updated, 'Task aborted by user');
      return updated;
    }
    return task;
  }

  /**
   * Resumes a WAITING_APPROVAL task after user approves / edits / rejects.
   */
  async resumeTaskAfterApproval(input: {
    taskId: string;
    approvalId: string;
    approved: boolean;
    approvalToken?: string;
    finalPayload: Record<string, unknown>;
    reason?: string;
  }): Promise<void> {
    const task = this.db.getTask(input.taskId);
    if (!task || task.status !== 'WAITING_APPROVAL') return;

    let checkpoint: TaskCheckpoint = { messages: [] };
    if (task.checkpoint_json) {
      try {
        checkpoint = JSON.parse(task.checkpoint_json) as TaskCheckpoint;
      } catch {
        checkpoint = { messages: [] };
      }
    }

    if (!checkpoint.pendingTool) {
      // Non-shell approval (e.g. social promo approved/rejected)
      const note = input.approved
        ? `审批 ${input.approvalId} 已通过并完成执行。`
        : `审批 ${input.approvalId} 已被拒绝：${input.reason ?? '用户取消'}`;
      const done = this.db.updateTask(task.id, {
        status: 'COMPLETED',
        result_summary: note,
        checkpoint_json: null,
      })!;
      this.db.addMessage({
        sessionId: task.session_id,
        role: 'assistant',
        content: note,
      });
      this.wsHub.broadcast({
        type: 'chat.delta',
        payload: { session_id: task.session_id, task_id: task.id, delta_text: note },
      });
      this.broadcastTaskStatus(done, note);
      return;
    }

    const pending = checkpoint.pendingTool;
    let toolOutput: unknown;

    if (!input.approved) {
      toolOutput = {
        ok: false,
        rejected_by_user: true,
        reason: input.reason ?? 'User rejected L3 operation',
      };
    } else {
      const finalParams =
        (input.finalPayload.params as Record<string, unknown> | undefined) ?? pending.input;
      this.wsHub.broadcast({
        type: 'chat.tool_call',
        payload: {
          session_id: task.session_id,
          task_id: task.id,
          tool: pending.toolName,
          status: 'started',
          summary: `Executing approved ${pending.action}`,
        },
      });

      const resp =
        pending.action === 'backup.etckeeper'
          ? await this.hand.etckeeper(
              finalParams as { op: 'commit' | 'rollback'; commit_hash?: string; message?: string },
              {
                approvalToken: input.approvalToken,
                taskId: task.id,
                approvalId: input.approvalId,
              }
            )
          : await this.hand.execShell(
              finalParams as { command: string; cwd?: string },
              {
                approvalToken: input.approvalToken,
                taskId: task.id,
                approvalId: input.approvalId,
              }
            );

      this.wsHub.broadcast({
        type: 'chat.tool_call',
        payload: {
          session_id: task.session_id,
          task_id: task.id,
          tool: pending.toolName,
          status: resp.ok ? 'completed' : 'error',
          summary: resp.ok ? 'Approved command executed' : resp.error?.message ?? 'Execution failed',
        },
      });
      toolOutput = resp;
    }

    // If this was a direct `/shell` command without an LLM, finish cleanly with output
    if (checkpoint.messages.length === 0) {
      const reply = input.approved
        ? `已通过审批 (${input.approvalId}) 并执行完毕：\n\`\`\`json\n${JSON.stringify(toolOutput, null, 2)}\n\`\`\``
        : `已拒绝 L3 操作 (${input.approvalId})：${input.reason ?? '用户取消'}`;
      const done = this.db.updateTask(task.id, {
        status: 'COMPLETED',
        result_summary: reply.slice(0, 500),
        checkpoint_json: null,
      })!;
      this.db.addMessage({
        sessionId: task.session_id,
        role: 'assistant',
        content: reply,
      });
      this.wsHub.broadcast({
        type: 'chat.delta',
        payload: { session_id: task.session_id, task_id: task.id, delta_text: reply },
      });
      this.broadcastTaskStatus(done, 'Completed after approval');
      return;
    }

    // Combine previously completed tool results from the same turn + this approved/rejected tool result
    const pendingResult: ToolResultPartItem = {
      type: 'tool-result',
      toolCallId: pending.toolCallId,
      toolName: pending.toolName,
      output: { type: 'json', value: toolOutput },
    };
    const combinedResults: ToolResultPartItem[] = [
      ...(checkpoint.completedToolResults ?? []),
      pendingResult,
    ];
    const remainingToolCalls: QueuedToolCall[] = checkpoint.remainingToolCalls ?? [];

    const resumedToolCalls: RecordedToolCall[] = [
      ...(checkpoint.recordedToolCalls ?? []),
      {
        tool: pending.toolName,
        input: pending.input,
        status: input.approved ? 'completed' : 'error',
        summary: input.approved
          ? `Approved (${input.approvalId}) & executed`
          : `Rejected (${input.approvalId}): ${input.reason ?? 'user denied'}`,
        approval_id: input.approvalId,
      },
    ];

    const resumedMessages: ModelMessage[] = [...checkpoint.messages];
    if (remainingToolCalls.length === 0) {
      resumedMessages.push({
        role: 'tool',
        content: combinedResults as never,
      });
    }

    this.db.updateTask(task.id, {
      status: 'RUNNING',
      checkpoint_json: JSON.stringify({
        messages: resumedMessages,
        ...(remainingToolCalls.length > 0
          ? {
              completedToolResults: combinedResults,
              remainingToolCalls,
            }
          : {}),
        recordedToolCalls: resumedToolCalls,
        recentToolSigs: checkpoint.recentToolSigs ?? [],
      }),
    });

    await this.executeTask(
      task.id,
      resumedMessages,
      resumedToolCalls,
      remainingToolCalls.length > 0
        ? { completedToolResults: combinedResults, remainingToolCalls }
        : undefined,
      checkpoint.recentToolSigs ?? []
    );
  }

  /**
   * Core resumable state-machine execution loop.
   */
  async executeTask(
    taskId: string,
    restoredMessages?: ModelMessage[],
    restoredToolCalls?: RecordedToolCall[],
    restoredTurnState?: RestoredTurnState,
    restoredRecentSigs?: string[]
  ): Promise<void> {
    let task = this.db.getTask(taskId);
    if (!task) return;
    if (task.status === 'ABORTED' || task.status === 'COMPLETED') return;

    const controller = new AbortController();
    this.runningControllers.set(taskId, controller);

    task = this.db.updateTask(taskId, { status: 'RUNNING' })!;
    this.broadcastTaskStatus(task, 'Running');

    try {
      const session = this.db.getSession(task.session_id);
      if (!session) throw new Error('Session disappeared');

      // 1. Direct `/shell <cmd>` shortcut for ops sessions (allows zero-LLM testing & instant ops!)
      if (!restoredMessages && task.mode !== 'pet_social' && task.goal.trim().startsWith('/shell ')) {
        await this.handleDirectShellCommand(task, task.goal.trim().slice('/shell '.length).trim());
        return;
      }

      // 2. Explicit dialogue-triggered promo intent ("帮我去发个广子" / "宣传一下")
      if (!restoredMessages && this.pet.isPromoIntent(task.goal)) {
        const { post, approval } = await this.pet.draftPromoRoast({
          userInstruction: task.goal,
          taskId: task.id,
        });
        const reply = `已切入电子宠物吐槽广子管线，读取了 \`profile/freelance-card.md\` 与近期日记，生成 **${post.platform.toUpperCase()}** 软广草稿并送入审批箱（\`${approval.id}\`）：\n\n> ${post.content}\n\n请前往审批箱确认、修改或拒绝。`;
        this.db.addMessage({
          sessionId: task.session_id,
          role: 'assistant',
          content: reply,
        });
        this.wsHub.broadcast({
          type: 'chat.delta',
          payload: { session_id: task.session_id, task_id: task.id, delta_text: reply },
        });
        const done = this.db.updateTask(task.id, {
          status: 'COMPLETED',
          result_summary: `Generated promo draft (${approval.id})`,
        })!;
        this.broadcastTaskStatus(done, 'Promo draft queued for approval');
        return;
      }

      const role =
        task.mode === 'pet_social'
          ? 'pet_social'
          : task.mode === 'dream'
            ? 'memory_dream'
            : session.kind === 'subagent' || session.kind === 'heartbeat'
              ? 'fast_worker'
              : 'main_ops';

      // Graceful guidance distinguishing "no providers" vs "provider saved, main_ops route unbound"
      if (!this.llm.hasConfiguredRole(role)) {
        const diag = this.llm.diagnoseRoleReadiness(role);
        const headline = this.llm.formatRoleNotReadyMessage(role);
        const guidance =
          diag.ready === false && diag.reason === 'route_unbound'
            ? `${headline}\n\n只差最后一步绑定模型就能和抠抠开聊啦！在此之前你也可以：\n1. 直接输入 \`/shell echo ok\` 测试本机 \`ops-hand\` 终端；\n2. 输入「帮我去发个广子」试试抠抠的吐槽软广审批流。`
            : `${headline}\n\n你也可以先体验免模型功能：\n1. 直接输入 \`/shell echo ok\` 测试 Rust \`ops-hand\` 全权 Shell 与 L3 审批拦截；\n2. 输入「帮我去发个广子」体验抠抠吐槽软广草稿与审批流程。`;
        this.db.addMessage({
          sessionId: task.session_id,
          role: 'assistant',
          content: guidance,
        });
        this.wsHub.broadcast({
          type: 'chat.delta',
          payload: { session_id: task.session_id, task_id: task.id, delta_text: guidance },
        });
        const done = this.db.updateTask(task.id, {
          status: 'COMPLETED',
          result_summary: 'Returned model configuration guidance',
        })!;
        this.broadcastTaskStatus(done, 'Awaiting LLM configuration');
        return;
      }

      const isPetMode = task.mode === 'pet_social';
      const systemPrompt = isPetMode
        ? this.pet.buildPetSystemPrompt()
        : this.buildOpsSystemPrompt(session.summary);

      const loadedContext = restoredMessages
        ? {
            multimodalMessages: [...restoredMessages],
            textOnlyMessages: [...restoredMessages],
            currentTurnImageCount: 0,
            hasCurrentText: true,
            hasCurrentAttachments: false,
          }
        : this.loadSessionModelMessages(task.session_id);

      const resolvedTargets = this.llm.resolveRoleTargets(role);
      const primaryTarget = resolvedTargets[0];
      let visionNoticePrefix = '';
      let activeMessages: ModelMessage[] = loadedContext.multimodalMessages;
      let currentTurnHasLiveImages = loadedContext.currentTurnImageCount > 0;

      if (currentTurnHasLiveImages && primaryTarget && !primaryTarget.supportsVision) {
        const ignoreNotice = `当前模型（${primaryTarget.modelId}）看不了图片，本次图片已忽略。`;
        if (!loadedContext.hasCurrentText) {
          // Pure image message on a text-only model: explain clearly without sending empty prompt
          const reply = `${ignoreNotice}\n\n你可以在「设置 → 角色路由」切换支持视觉的模型，或为当前自定义模型手动开启「视觉能力：支持」后再发送图片。`;
          this.db.addMessage({
            sessionId: task.session_id,
            role: 'assistant',
            content: reply,
          });
          this.wsHub.broadcast({
            type: 'chat.delta',
            payload: { session_id: task.session_id, task_id: task.id, delta_text: reply },
          });
          const done = this.db.updateTask(task.id, {
            status: 'COMPLETED',
            result_summary: ignoreNotice,
          })!;
          this.broadcastTaskStatus(done, ignoreNotice);
          return;
        }
        // Image + text on a text-only model: notify clearly and still answer the text!
        visionNoticePrefix = `> ${ignoreNotice}\n\n`;
        this.wsHub.broadcast({
          type: 'chat.delta',
          payload: {
            session_id: task.session_id,
            task_id: task.id,
            delta_text: visionNoticePrefix,
          },
        });
        activeMessages = loadedContext.textOnlyMessages;
        currentTurnHasLiveImages = false;
      }

      const messages: ModelMessage[] = activeMessages;
      const { tools, executors } = this.buildToolsForTask(task, isPetMode);
      const recordedToolCalls: RecordedToolCall[] = restoredToolCalls ? [...restoredToolCalls] : [];
      const recentToolSigs: string[] = restoredRecentSigs
        ? restoredRecentSigs.slice(-LOOP_SIG_WINDOW)
        : [];
      let finalText = '';
      let isFirstModelTurn = true;

      // If resuming mid-turn with remaining tool calls queued after the approved tool,
      // finish executing them first so the `role: 'tool'` message has ALL tool_call_ids!
      if (restoredTurnState && restoredTurnState.remainingToolCalls.length > 0) {
        const resumeOutcome = await this.executeTurnToolCalls({
          task,
          messages,
          toolCalls: restoredTurnState.remainingToolCalls,
          initialResults: restoredTurnState.completedToolResults,
          executors,
          recordedToolCalls,
          recentToolSigs,
          abortSignal: controller.signal,
        });
        if (resumeOutcome.stopped) {
          return;
        }
      }

      while (true) {
        if (controller.signal.aborted) {
          throw new Error('TASK_ABORTED');
        }

        const currentTask = this.db.getTask(task.id)!;
        if (currentTask.step_count >= currentTask.max_steps) {
          // Strip tools (`tools: {}`) and force a final phase summary, then suspend in WAITING_CONTINUE
          const summaryText = await this.summarizeAtStepLimit({
            task,
            role,
            systemPrompt,
            messages: this.stripBinaryImagesFromMessages(messages),
            recordedToolCalls,
            maxSteps: currentTask.max_steps,
            abortSignal: controller.signal,
          });
          const stepCp: TaskCheckpoint = {
            messages: [
              ...this.stripBinaryImagesFromMessages(messages),
              { role: 'assistant', content: summaryText },
            ],
            recordedToolCalls,
            recentToolSigs: recentToolSigs.slice(-LOOP_SIG_WINDOW),
            stepLimitReached: true,
          };
          this.db.addMessage({
            sessionId: task.session_id,
            role: 'assistant',
            content: `${visionNoticePrefix}${summaryText}`,
            toolCalls: recordedToolCalls.length > 0 ? recordedToolCalls : null,
          });
          const waitingContinue = this.db.updateTask(task.id, {
            status: 'WAITING_CONTINUE',
            checkpoint_json: JSON.stringify(stepCp),
            result_summary: summaryText.slice(0, 500),
          })!;
          this.broadcastTaskStatus(
            waitingContinue,
            `已达本阶段 ${currentTask.max_steps} 轮上限，等待点击继续`
          );
          return;
        }

        if (currentTask.step_count > 0) {
          this.broadcastTaskStatus(currentTask, 'Thinking');
        }

        const stepResult = await this.llm.streamSingleStep(role, {
          system: systemPrompt,
          messages,
          ...(currentTurnHasLiveImages && isFirstModelTurn
            ? {
                textOnlyMessages: loadedContext.textOnlyMessages,
                hasCurrentImages: true,
              }
            : {}),
          tools,
          abortSignal: controller.signal,
          onTextDelta: (delta) => {
            this.wsHub.broadcast({
              type: 'chat.delta',
              payload: {
                session_id: task.session_id,
                task_id: task.id,
                delta_text: delta,
              },
            });
          },
        });
        isFirstModelTurn = false;

        if (stepResult.visionRejectedByModel && !visionNoticePrefix) {
          const runtimeIgnore = `当前模型（${stepResult.visionRejectedByModel}）看不了图片，本次图片已忽略。`;
          visionNoticePrefix = `> ${runtimeIgnore}\n\n`;
          // Strip image buffers from subsequent turns in the same task loop
          const stripped = this.stripBinaryImagesFromMessages(messages);
          messages.splice(0, messages.length, ...stripped);
          currentTurnHasLiveImages = false;
        }

        // Count strictly by LLM Turn (1 model round-trip = +1, regardless of parallel tool count)
        const nextTurn = this.db.getTask(task.id)!.step_count + 1;
        const updatedTurnTask = this.db.updateTask(task.id, { step_count: nextTurn })!;
        this.broadcastTaskStatus(
          updatedTurnTask,
          stepResult.toolCalls.length > 0
            ? `Turn ${nextTurn}/${updatedTurnTask.max_steps}: ${stepResult.toolCalls.map((t) => t.toolName).join(', ')}`
            : `Turn ${nextTurn}/${updatedTurnTask.max_steps}: Completed`
        );

        finalText = stepResult.text;

        if (stepResult.toolCalls.length === 0) {
          const allToolsFailed =
            recordedToolCalls.length > 0 &&
            recordedToolCalls.every((t) => t.status === 'error');
          const hadFatalHandErr = recordedToolCalls.some(
            (t) =>
              t.status === 'error' &&
              (isHmacOrTokenFailure(t.summary) || isHandTransportFailure(t.summary))
          );
          const finalStatus =
            hadFatalHandErr || (allToolsFailed && session.kind === 'subagent')
              ? 'FAILED'
              : 'COMPLETED';

          const persistedBody =
            `${visionNoticePrefix}${finalText}` ||
            (finalStatus === 'FAILED' ? '工具执行全部失败，任务中止。' : '（已完成）');

          // Final assistant response
          this.db.addMessage({
            sessionId: task.session_id,
            role: 'assistant',
            content: persistedBody,
            toolCalls: recordedToolCalls.length > 0 ? recordedToolCalls : null,
          });
          const finished = this.db.updateTask(task.id, {
            status: finalStatus,
            result_summary: persistedBody.slice(0, 500),
            checkpoint_json: null,
          })!;
          this.broadcastTaskStatus(
            finished,
            finalStatus === 'FAILED' ? 'Failed due to tool errors' : 'Completed'
          );

          // Feed sanitized work snippet to electronic pet pool via Sanitization Gate (NEVER raw copy!)
          // REDLINE: NEVER feed any turn with user-uploaded attachments/images into pet_snippets!
          if (
            finalStatus === 'COMPLETED' &&
            !isPetMode &&
            !loadedContext.hasCurrentAttachments &&
            finalText.length > 20
          ) {
            const boundaryDoc = this.vault.readPublicBoundaryDoc().content;
            const gate = await crossPetSanitizationGate({
              rawText: `${task.goal} -> ${finalText.slice(0, 140)}`,
              sensitivity: 'auto',
              publicBoundaryDoc: boundaryDoc,
              llm: this.llm,
            });
            if (gate.snippet) {
              this.db.addPetSnippet({ sourceRef: `task:${task.id}`, content: gate.snippet });
            }
          }
          void maybeCompactSession({
            sessionId: task.session_id,
            db: this.db,
            vault: this.vault,
            llm: this.llm,
          });
          return;
        }

        // Record assistant turn with tool-call parts
        const assistantParts: Array<
          | { type: 'text'; text: string }
          | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
        > = [];
        if (stepResult.text) {
          assistantParts.push({ type: 'text', text: stepResult.text });
        }
        for (const tc of stepResult.toolCalls) {
          assistantParts.push({
            type: 'tool-call',
            toolCallId: tc.toolCallId,
            toolName: tc.toolName,
            input: tc.input,
          });
        }
        messages.push({ role: 'assistant', content: assistantParts as never });

        const turnOutcome = await this.executeTurnToolCalls({
          task,
          messages,
          toolCalls: stepResult.toolCalls,
          initialResults: [],
          executors,
          recordedToolCalls,
          recentToolSigs,
          abortSignal: controller.signal,
        });
        if (turnOutcome.stopped) {
          return;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'TASK_ABORTED' || controller.signal.aborted) {
        const aborted = this.db.updateTask(task.id, {
          status: 'ABORTED',
          result_summary: 'Task aborted',
        });
        if (aborted) this.broadcastTaskStatus(aborted, 'Aborted');
        return;
      }

      const failed = this.db.updateTask(task.id, {
        status: 'FAILED',
        result_summary: msg.slice(0, 500),
      })!;
      this.db.addMessage({
        sessionId: task.session_id,
        role: 'assistant',
        content: `任务执行出错：${msg}`,
      });
      this.wsHub.broadcast({
        type: 'chat.delta',
        payload: {
          session_id: task.session_id,
          task_id: task.id,
          delta_text: `任务执行出错：${msg}`,
        },
      });
      this.broadcastTaskStatus(failed, msg);
    } finally {
      this.runningControllers.delete(taskId);
    }
  }

  /**
   * Executes a turn's tool calls sequentially with:
   * - Two-stage dead-loop detection (canonical call fingerprint + A->B->A->B ping-pong oscillation)
   * - Checkpoint preservation (`completedToolResults`, `remainingToolCalls`, `recentToolSigs`) on L3 approval pause
   * Note: `step_count` is NOT incremented here — turns are counted once per `streamSingleStep`.
   */
  private async executeTurnToolCalls(params: {
    task: TaskRecord;
    messages: ModelMessage[];
    toolCalls: QueuedToolCall[];
    initialResults: ToolResultPartItem[];
    executors: Record<
      string,
      (input: Record<string, unknown>, toolCallId: string) => Promise<unknown>
    >;
    recordedToolCalls: RecordedToolCall[];
    recentToolSigs: string[];
    abortSignal: AbortSignal;
  }): Promise<{ stopped: boolean }> {
    const {
      task,
      messages,
      toolCalls,
      executors,
      recordedToolCalls,
      recentToolSigs,
      abortSignal,
    } = params;
    const toolResultParts: ToolResultPartItem[] = [...params.initialResults];

    for (let i = 0; i < toolCalls.length; i += 1) {
      if (abortSignal.aborted) {
        throw new Error('TASK_ABORTED');
      }
      const tc = toolCalls[i]!;

      // Track recent 12 canonical tool-call fingerprints (`toolName:sha256(canonicalJson(input))`)
      const callSig = computeToolCallSignature(tc.toolName, tc.input);
      recentToolSigs.push(callSig);
      if (recentToolSigs.length > LOOP_SIG_WINDOW) {
        recentToolSigs.splice(0, recentToolSigs.length - LOOP_SIG_WINDOW);
      }

      const consecutiveSame = countTrailingRepeats(recentToolSigs);
      const pingPong = isPingPongOscillation(recentToolSigs);

      // Stage 2: Hard Circuit Breaker on 4 consecutive identical fingerprints
      if (consecutiveSame >= LOOP_HARD_REPEAT_THRESHOLD) {
        const breakerMsg = `触发死循环硬熔断：连续 ${consecutiveSame} 次以相同参数重复调用 \`${tc.toolName}\`，已中止任务并发送告警。`;
        recordedToolCalls.push({
          tool: tc.toolName,
          input: tc.input,
          status: 'error',
          summary: breakerMsg,
        });
        this.db.addMessage({
          sessionId: task.session_id,
          role: 'assistant',
          content: breakerMsg,
          toolCalls: recordedToolCalls.length > 0 ? recordedToolCalls : null,
        });
        this.wsHub.broadcast({
          type: 'chat.delta',
          payload: { session_id: task.session_id, task_id: task.id, delta_text: breakerMsg },
        });
        const failed = this.db.updateTask(task.id, {
          status: 'FAILED',
          result_summary: breakerMsg,
        })!;
        this.broadcastTaskStatus(failed, breakerMsg);
        void this.notify.send({
          title: '[死循环熔断] 连续重复调用已中止',
          message: breakerMsg,
          priority: 4,
          tags: ['rotating_light'],
          clickPath: '/chat',
        });
        return { stopped: true };
      }

      // Stage 1: Soft warning on 2+ consecutive repeats or A->B->A->B ping-pong oscillation
      const injectSoftWarning = consecutiveSame >= 2 || pingPong;

      this.wsHub.broadcast({
        type: 'chat.tool_call',
        payload: {
          session_id: task.session_id,
          task_id: task.id,
          tool: tc.toolName,
          status: 'started',
          summary: JSON.stringify(tc.input).slice(0, 160),
        },
      });

      const executor = executors[tc.toolName];
      if (!executor) {
        const missingOut = { error: `Unknown or forbidden tool: ${tc.toolName}` };
        toolResultParts.push({
          type: 'tool-result',
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          output: {
            type: 'json',
            value: injectSoftWarning ? attachLoopSoftWarning(missingOut) : missingOut,
          },
        });
        continue;
      }

      try {
        const output = await executor(tc.input, tc.toolCallId);
        this.db.updateTask(task.id, { last_error_sig: null, same_error_count: 0 });
        const summaryStr = JSON.stringify(output).slice(0, 160);
        recordedToolCalls.push({
          tool: tc.toolName,
          input: tc.input,
          status: 'completed',
          summary: summaryStr,
        });
        this.wsHub.broadcast({
          type: 'chat.tool_call',
          payload: {
            session_id: task.session_id,
            task_id: task.id,
            tool: tc.toolName,
            status: 'completed',
            summary: summaryStr,
          },
        });
        toolResultParts.push({
          type: 'tool-result',
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          output: {
            type: 'json',
            value: injectSoftWarning ? attachLoopSoftWarning(output) : output,
          },
        });
      } catch (err) {
        if (err instanceof ApprovalPauseSignal) {
          recordedToolCalls.push({
            tool: tc.toolName,
            input: tc.input,
            status: 'waiting_approval',
            summary: `L3 approval required (${err.rule}): ${err.approvalId}`,
            approval_id: err.approvalId,
          });
          const cp: TaskCheckpoint = {
            messages: this.stripBinaryImagesFromMessages(messages),
            pendingTool: err.pendingTool,
            completedToolResults: toolResultParts,
            remainingToolCalls: toolCalls.slice(i + 1),
            recordedToolCalls,
            recentToolSigs: recentToolSigs.slice(-LOOP_SIG_WINDOW),
          };
          const waitingTask = this.db.updateTask(task.id, {
            status: 'WAITING_APPROVAL',
            checkpoint_json: JSON.stringify(cp),
            result_summary: `Waiting for approval ${err.approvalId} (${err.rule})`,
          })!;
          this.wsHub.broadcast({
            type: 'chat.tool_call',
            payload: {
              session_id: task.session_id,
              task_id: task.id,
              tool: tc.toolName,
              status: 'waiting_approval',
              summary: `L3 approval required (${err.rule}): ${err.approvalId}`,
            },
          });
          this.broadcastTaskStatus(waitingTask, `Suspended awaiting approval ${err.approvalId}`);
          return { stopped: true };
        }

        // Repeated-error & fatal ops-hand infrastructure circuit breaker
        const rawErrMsg = err instanceof Error ? err.message : String(err);
        const errMsg = isHmacOrTokenFailure(rawErrMsg)
          ? `${rawErrMsg} [brain secret_fp=${this.handHmacFp}]`
          : rawErrMsg;

        recordedToolCalls.push({
          tool: tc.toolName,
          input: tc.input,
          status: 'error',
          summary: errMsg.slice(0, 220),
        });
        const sig = `${tc.toolName}:${errMsg.slice(0, 120)}`;
        const snap = this.db.getTask(task.id)!;
        const count = snap.last_error_sig === sig ? snap.same_error_count + 1 : 1;
        this.db.updateTask(task.id, { last_error_sig: sig, same_error_count: count });

        this.wsHub.broadcast({
          type: 'chat.tool_call',
          payload: {
            session_id: task.session_id,
            task_id: task.id,
            tool: tc.toolName,
            status: 'error',
            summary: errMsg.slice(0, 220),
          },
        });

        const fatalHmac = isHmacOrTokenFailure(rawErrMsg);
        const fatalHandOffline = isHandTransportFailure(rawErrMsg);
        const shouldTripBreaker =
          fatalHmac ||
          (fatalHandOffline && count >= 2) ||
          count >= SAME_ERROR_CIRCUIT_THRESHOLD;

        if (shouldTripBreaker) {
          const breakerMsg = fatalHmac
            ? `\`ops-hand\` HMAC 鉴权失败，已立即中止任务避免空转：${errMsg}`
            : fatalHandOffline
              ? `\`ops-hand\` 连续不可达，已中止任务避免空转：${errMsg}`
              : `触发重复报错熔断（连续 ${count} 次相同错误 \`${sig}\`），已中止任务并告警。`;
          this.db.addMessage({
            sessionId: task.session_id,
            role: 'assistant',
            content: breakerMsg,
            toolCalls: recordedToolCalls.length > 0 ? recordedToolCalls : null,
          });
          this.wsHub.broadcast({
            type: 'chat.delta',
            payload: { session_id: task.session_id, task_id: task.id, delta_text: breakerMsg },
          });
          const failed = this.db.updateTask(task.id, {
            status: 'FAILED',
            result_summary: breakerMsg,
          })!;
          this.broadcastTaskStatus(failed, breakerMsg);
          void this.notify.send({
            title: fatalHmac ? '[鉴权失败] ops-hand HMAC 异常' : '[熔断告警] 任务重复报错中止',
            message: breakerMsg,
            priority: 4,
            tags: ['rotating_light'],
            clickPath: '/chat',
          });
          return { stopped: true };
        }

        const errPayload = { error: errMsg };
        toolResultParts.push({
          type: 'tool-result',
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          output: {
            type: 'json',
            value: injectSoftWarning ? attachLoopSoftWarning(errPayload) : errPayload,
          },
        });
      }
    }

    messages.push({ role: 'tool', content: toolResultParts as never });
    return { stopped: false };
  }

  private async handleDirectShellCommand(task: TaskRecord, command: string): Promise<void> {
    if (!command) {
      this.db.updateTask(task.id, { status: 'FAILED', result_summary: 'Empty /shell command' });
      return;
    }

    this.wsHub.broadcast({
      type: 'chat.tool_call',
      payload: {
        session_id: task.session_id,
        task_id: task.id,
        tool: 'exec_shell',
        status: 'started',
        summary: command.slice(0, 160),
      },
    });

    const params = { command };
    const resp = await this.hand.execShell(params, { taskId: task.id });

    if (resp.requires_approval) {
      const rule = resp.error?.rule ?? 'l3_guard';
      const detail = resp.error?.message ?? 'L3 high-risk shell command intercepted';
      const approval = await this.approvals.createPending({
        taskId: task.id,
        category: 'ops_shell',
        riskLevel: 'L3',
        title: `L3 高危命令拦截 (${rule})`,
        payload: {
          action: 'shell.exec',
          command,
          params,
          rule,
          reason: detail,
        },
        paramsSha256: computeParamsSha256(params),
      });

      const cp: TaskCheckpoint = {
        messages: [],
        pendingTool: {
          toolCallId: `direct_${task.id}`,
          toolName: 'exec_shell',
          action: 'shell.exec',
          input: params,
        },
      };
      const waiting = this.db.updateTask(task.id, {
        status: 'WAITING_APPROVAL',
        step_count: 1,
        checkpoint_json: JSON.stringify(cp),
        result_summary: `Intercepted by L3 rule (${rule}), approval ${approval.id}`,
      })!;

      const notice = `⚠️ 命令命中 L3 高危安全规则 \`${rule}\`，已挂起任务并生成审批单 \`${approval.id}\`：\n\`\`\`bash\n${command}\n\`\`\`\n请在审批箱确认放行或拒绝。`;
      this.db.addMessage({ sessionId: task.session_id, role: 'assistant', content: notice });
      this.wsHub.broadcast({
        type: 'chat.delta',
        payload: { session_id: task.session_id, task_id: task.id, delta_text: notice },
      });
      this.broadcastTaskStatus(waiting, `Waiting approval ${approval.id}`);
      return;
    }

    const data = resp.data as
      | { exit_code: number; stdout: string; stderr: string; duration_ms: number; truncated: boolean }
      | undefined;

    const reply = resp.ok && data
      ? `命令退出码 \`${data.exit_code}\`（耗时 ${data.duration_ms}ms${data.truncated ? '，已截断' : ''}）：\n\`\`\`\n${data.stdout || '(empty stdout)'}${data.stderr ? `\n--- stderr ---\n${data.stderr}` : ''}\n\`\`\``
      : `执行失败：${resp.error?.message ?? 'unknown error'}`;

    this.db.addMessage({ sessionId: task.session_id, role: 'assistant', content: reply });
    this.wsHub.broadcast({
      type: 'chat.delta',
      payload: { session_id: task.session_id, task_id: task.id, delta_text: reply },
    });
    const done = this.db.updateTask(task.id, {
      status: resp.ok ? 'COMPLETED' : 'FAILED',
      step_count: 1,
      result_summary: reply.slice(0, 500),
    })!;
    this.broadcastTaskStatus(done, resp.ok ? 'Shell command completed' : 'Shell command failed');
  }

  private buildOpsSystemPrompt(sessionSummary: string | null): string {
    const memoryPrompt = this.vault.assembleMemoryPrompt({ petMode: false });
    const summaryBlock = sessionSummary
      ? `\n\n---\n\n## L2 Compacted Session Summary\n${sessionSummary}`
      : '';
    return `${memoryPrompt}${summaryBlock}`;
  }

  private stripBinaryImagesFromMessages(messages: ModelMessage[]): ModelMessage[] {
    return messages.map((m) => {
      if (m.role !== 'user' || !Array.isArray(m.content)) return m;
      const texts: string[] = [];
      for (const part of m.content) {
        if (part.type === 'text') {
          texts.push(part.text);
        } else if (part.type === 'image') {
          texts.push('[历史附件: 图片]');
        }
      }
      return { role: 'user', content: texts.join('\n') };
    });
  }

  private loadSessionModelMessages(sessionId: string): {
    multimodalMessages: ModelMessage[];
    textOnlyMessages: ModelMessage[];
    currentTurnImageCount: number;
    hasCurrentText: boolean;
    hasCurrentAttachments: boolean;
  } {
    const uncompacted = this.db
      .getUncompactedMessages(sessionId)
      .slice(-20)
      .filter((m) => m.role === 'user' || m.role === 'assistant');

    // Only the latest user message in the conversation is treated as the current turn
    let lastUserIdx = -1;
    for (let i = uncompacted.length - 1; i >= 0; i -= 1) {
      if (uncompacted[i]!.role === 'user') {
        lastUserIdx = i;
        break;
      }
    }

    const multimodalMessages: ModelMessage[] = [];
    const textOnlyMessages: ModelMessage[] = [];
    let currentTurnImageCount = 0;
    let hasCurrentText = true;
    let hasCurrentAttachments = false;

    for (let i = 0; i < uncompacted.length; i += 1) {
      const m = uncompacted[i]!;
      const atts = Array.isArray(m.attachments) ? m.attachments : [];
      const isCurrentUser = i === lastUserIdx && m.role === 'user';

      if (!isCurrentUser) {
        // Historical turns: degrade ALL attachments to [历史附件: 文件名] text placeholders
        const histMarkers = atts.map((a) => `[历史附件: ${a.name}]`).join('\n');
        const combined = [m.content.trim(), histMarkers].filter(Boolean).join('\n');
        const msg: ModelMessage = {
          role: m.role as 'user' | 'assistant',
          content: combined || m.content,
        };
        multimodalMessages.push(msg);
        textOnlyMessages.push(msg);
        continue;
      }

      hasCurrentText = m.content.trim().length > 0;
      hasCurrentAttachments = atts.length > 0;

      if (atts.length === 0) {
        const msg: ModelMessage = { role: 'user', content: m.content };
        multimodalMessages.push(msg);
        textOnlyMessages.push(msg);
        continue;
      }

      const imageParts: Array<{ type: 'image'; image: Uint8Array; mediaType: string }> = [];
      const nonImageLines: string[] = [];
      const textOnlyLines: string[] = [];

      for (const att of atts) {
        if (att.kind === 'image') {
          const loaded = this.uploads?.readImageBufferForModel(att.id);
          if (loaded) {
            imageParts.push({
              type: 'image',
              image: loaded.buffer,
              mediaType: loaded.mimeType,
            });
            currentTurnImageCount += 1;
          } else {
            nonImageLines.push(`[历史附件: ${att.name}]`);
          }
          textOnlyLines.push(`[已忽略的图片附件: ${att.name}]`);
        } else {
          const sizeLabel =
            att.size_bytes >= 1024 * 1024
              ? `${(att.size_bytes / (1024 * 1024)).toFixed(1)}MB`
              : `${Math.max(1, Math.round(att.size_bytes / 1024))}KB`;
          const desc = `[附件(${att.kind === 'video' ? '视频' : '文件'}): ${att.name}, ${att.mime_type}, ${sizeLabel}]`;
          nonImageLines.push(desc);
          textOnlyLines.push(desc);
        }
      }

      const textOnlyBody = [m.content.trim(), ...textOnlyLines].filter(Boolean).join('\n');
      textOnlyMessages.push({ role: 'user', content: textOnlyBody || '请查看以上内容' });

      if (imageParts.length > 0) {
        const promptText = [m.content.trim(), ...nonImageLines].filter(Boolean).join('\n');
        const parts: Array<
          { type: 'text'; text: string } | { type: 'image'; image: Uint8Array; mediaType: string }
        > = [];
        parts.push({
          type: 'text',
          text: promptText || '请查看用户发送的图片并结合上下文回复。',
        });
        parts.push(...imageParts);
        multimodalMessages.push({ role: 'user', content: parts });
      } else {
        multimodalMessages.push({
          role: 'user',
          content: [m.content.trim(), ...nonImageLines].filter(Boolean).join('\n') || m.content,
        });
      }
    }

    return {
      multimodalMessages,
      textOnlyMessages,
      currentTurnImageCount,
      hasCurrentText,
      hasCurrentAttachments,
    };
  }

  /**
   * Builds task-scoped tool definitions and executors from `ToolRegistry`.
   * CRITICAL SECURITY BOUNDARY:
   * When `isPetMode === true`, all `scope: 'ops'` tools (`exec_shell`, `etckeeper_commit`,
   * `search_sessions`, `read_session`, `spawn_task`, etc.) are PHYSICALLY OMITTED!
   */
  private buildToolsForTask(
    task: TaskRecord,
    isPetMode: boolean
  ): {
    tools: ToolSet;
    executors: Record<string, (input: Record<string, unknown>, toolCallId: string) => Promise<unknown>>;
  } {
    return this.toolRegistry.buildForTask({ task, isPetMode }, (input) =>
      this.spawnSubagentTask(input)
    );
  }

  /**
   * Sub-commit (a) transitional registration: existing tools registered verbatim in place
   * before moving them to domain modules in sub-commit (b).
   */
  private registerLegacyInlineTools(): void {
    this.toolRegistry.registerMany([
      {
        name: 'read_memory',
        scope: 'both',
        buildDefinition: ({ isPetMode }) =>
          tool({
            description: isPetMode
              ? 'Read a public-layer markdown file from memories/ ONLY (PET_SOUL.md, public-memory.md, persona/, profile/). Raw ops/projects/daily/USER memory is physically forbidden.'
              : 'Read a markdown file from memories/ (e.g., ops/server-baseline.md, projects/my-agent.md, profile/freelance-card.md).',
            inputSchema: z.object({
              path: z
                .string()
                .describe(
                  'Relative path under memories/, e.g. public-memory.md or persona/voice-notes.md'
                ),
            }),
          }),
        execute: async (input, { isPetMode }) => {
          const content = this.vault.readMemory(String(input.path), { petMode: isPetMode });
          return { path: input.path, content };
        },
      },
      {
        name: 'list_pet_snippets',
        scope: 'pet',
        buildDefinition: () =>
          tool({
            description:
              'Read sanitized daily life/work snippets from pet_snippets (the ONLY permitted feed from Ops).',
            inputSchema: z.object({
              unused_only: z.boolean().optional(),
              limit: z.number().int().min(1).max(20).optional(),
            }),
          }),
        execute: async (input) => {
          const usedFilter = input.unused_only === true ? false : undefined;
          return this.db.listPetSnippets(usedFilter, Number(input.limit ?? 10));
        },
      },
      {
        name: 'draft_pet_daily',
        scope: 'pet',
        buildDefinition: () =>
          tool({
            description:
              'Draft an electronic pet daily slice post for X or Douyin from sanitized pet_snippets and submit to Ops review + owner approval (no auto-publish).',
            inputSchema: z.object({
              platform: z.enum(['x', 'douyin']).default('x'),
              hint: z.string().optional(),
            }),
          }),
        execute: async (input) => {
          const res = await this.pet.draftDailyPost({
            platform: (input.platform as 'x' | 'douyin') ?? 'x',
            autoPublish: false,
            hint: typeof input.hint === 'string' ? input.hint : undefined,
          });
          return {
            post_id: res.post.id,
            review_id: res.review.id,
            review_status: res.review.review_status,
            approval_id: res.approval?.id,
            snippet_id: res.snippet_id,
            content: res.post.content,
          };
        },
      },
      {
        name: 'exec_shell',
        scope: 'ops',
        buildDefinition: () =>
          tool({
            description:
              'Execute a shell command on the Linux VPS via Rust ops-hand. High-risk L3 commands automatically pause for owner approval.',
            inputSchema: z.object({
              command: z.string().describe('Shell command to execute'),
              cwd: z.string().optional().describe('Optional working directory'),
            }),
          }),
        execute: async (input, { task, toolCallId }) => {
          const cleanCwd =
            typeof input.cwd === 'string' && input.cwd.trim().length > 0
              ? input.cwd.trim()
              : undefined;
          const params: Record<string, unknown> = {
            command: String(input.command),
            ...(cleanCwd ? { cwd: cleanCwd } : {}),
          };
          const resp = await this.hand.execShell(
            params as { command: string; cwd?: string },
            { taskId: task.id }
          );
          if (resp.requires_approval) {
            const rule = resp.error?.rule ?? 'l3_guard';
            const detail = resp.error?.message ?? 'Matched L3 high-risk rule';
            const approval = await this.approvals.createPending({
              taskId: task.id,
              category: 'ops_shell',
              riskLevel: 'L3',
              title: `L3 高危运维命令 (${rule})`,
              payload: {
                action: 'shell.exec',
                command: params.command,
                params,
                rule,
                reason: detail,
              },
              paramsSha256: computeParamsSha256(params),
            });
            throw new ApprovalPauseSignal(approval.id, rule, detail, {
              toolCallId,
              toolName: 'exec_shell',
              action: 'shell.exec',
              input: params,
            });
          }
          if (!resp.ok) {
            const codePrefix = resp.error?.code ? `${resp.error.code}: ` : '';
            throw new Error(`${codePrefix}${resp.error?.message ?? 'shell.exec failed'}`);
          }
          return resp.data;
        },
      },
      {
        name: 'etckeeper_commit',
        scope: 'ops',
        buildDefinition: () =>
          tool({
            description: 'Commit a snapshot of /etc configuration changes via etckeeper.',
            inputSchema: z.object({
              message: z.string().describe('Commit message describing the /etc change'),
            }),
          }),
        execute: async (input, { task }) => {
          const resp = await this.hand.etckeeper(
            { op: 'commit', message: String(input.message) },
            { taskId: task.id }
          );
          if (!resp.ok) throw new Error(resp.error?.message ?? 'etckeeper commit failed');
          return resp.data;
        },
      },
      {
        name: 'write_memory',
        scope: 'ops',
        buildDefinition: () =>
          tool({
            description: 'Write or append durable knowledge to a markdown file under memories/.',
            inputSchema: z.object({
              path: z.string().describe('Relative path under memories/, e.g. ops/caddy-notes.md'),
              content: z.string(),
            }),
          }),
        execute: async (input) => {
          const relPath = String(input.path);
          const content = String(input.content);
          this.vault.writeMemory(relPath, content, { petMode: false });

          const cleanRel = relPath.replace(/^memories\//, '').replace(/\\/g, '/');
          if (cleanRel.startsWith('daily/') && this.opsPetBridge) {
            const lastBullet = content
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter((l) => l.startsWith('- '))
              .pop();
            if (lastBullet) {
              const cleanLine = lastBullet.replace(/^-\s*(\[[^\]]+\]\s*)?/, '').trim();
              const boundaryDoc = this.vault.readPublicBoundaryDoc().content;
              const gate = await crossPetSanitizationGate({
                rawText: cleanLine,
                sensitivity: 'auto',
                publicBoundaryDoc: boundaryDoc,
                llm: this.llm,
              });
              if (gate.snippet) {
                this.db.addPetSnippet({ sourceRef: `ops_daily:${cleanRel}`, content: gate.snippet });
              }
            }
          }
          return { ok: true, path: relPath };
        },
      },
      {
        name: 'record_daily_note',
        scope: 'ops',
        isAvailable: () => Boolean(this.opsPetBridge),
        buildDefinition: () =>
          tool({
            description:
              'Record a user daily event in Ops memory (memories/daily/YYYY-MM-DD.md) and pass it through the public-memory.md Sanitization Gate so Pet can use the sanitized version in its next diary (private notes are blocked/abstracted and never copied verbatim).',
            inputSchema: z.object({
              content: z.string().min(1).describe('The daily event or note to record'),
              sensitivity: z.enum(['auto', 'public_ok', 'private']).default('auto'),
              share_to_pet: z.boolean().default(true),
            }),
          }),
        execute: async (input, { task }) =>
          this.opsPetBridge!.recordOpsDailyNote({
            content: String(input.content),
            sensitivity: (input.sensitivity as 'auto' | 'public_ok' | 'private') ?? 'auto',
            shareToPet: input.share_to_pet !== false,
            sourceTag: `ops_tool:${task.id}`,
          }),
      },
      {
        name: 'list_pet_drafts',
        scope: 'ops',
        isAvailable: () => Boolean(this.opsPetBridge),
        buildDefinition: () =>
          tool({
            description:
              'List Pet social drafts awaiting Ops calm-persona review (includes objective boundary probe flags).',
            inputSchema: z.object({
              status: z
                .enum(['PENDING_OPS_REVIEW', 'OPS_APPROVED', 'OPS_NEEDS_REVISION', 'OPS_REJECTED'])
                .optional(),
              limit: z.number().int().min(1).max(30).optional(),
            }),
          }),
        execute: async (input) =>
          this.opsPetBridge!.listPetDraftsForOps(
            input.status as
              | 'PENDING_OPS_REVIEW'
              | 'OPS_APPROVED'
              | 'OPS_NEEDS_REVISION'
              | 'OPS_REJECTED'
              | undefined,
            Number(input.limit ?? 20)
          ),
      },
      {
        name: 'review_pet_draft',
        scope: 'ops',
        isAvailable: () => Boolean(this.opsPetBridge),
        buildDefinition: () =>
          tool({
            description:
              'Submit an Ops review verdict and critique comment on a Pet draft (governed by public-memory.md; NEVER auto-publishes—owner still gives final publishing approval).',
            inputSchema: z.object({
              post_id: z.string().describe('The social_posts ID of the Pet draft'),
              status: z.enum(['OPS_APPROVED', 'OPS_NEEDS_REVISION', 'OPS_REJECTED']),
              comment: z.string().min(1).describe('Calm-persona review critique and boundary notes'),
            }),
          }),
        execute: async (input) => {
          const updated = this.opsPetBridge!.reviewPetDraft({
            postId: String(input.post_id),
            status: input.status as 'OPS_APPROVED' | 'OPS_NEEDS_REVISION' | 'OPS_REJECTED',
            comment: String(input.comment),
            reviewer: 'ops_agent',
          });
          if (!updated) throw new Error(`Pet draft "${String(input.post_id)}" not found`);
          return updated;
        },
      },
      {
        name: 'search_sessions',
        scope: 'ops',
        buildDefinition: () =>
          tool({
            description:
              'Cross-session read-only full-text search (SQLite FTS5). Only call when the user asks to recall past conversations or background tasks.',
            inputSchema: z.object({
              query: z.string(),
              limit: z.number().int().min(1).max(20).optional(),
            }),
          }),
        execute: async (input) =>
          this.db.searchSessionsFts(String(input.query), Number(input.limit ?? 8)),
      },
      {
        name: 'read_session',
        scope: 'ops',
        buildDefinition: () =>
          tool({
            description: 'Read recent messages from another session by session_id.',
            inputSchema: z.object({
              session_id: z.string(),
              limit: z.number().int().min(1).max(50).optional(),
            }),
          }),
        execute: async (input) =>
          this.db.listMessages(String(input.session_id), Number(input.limit ?? 15)),
      },
      {
        name: 'spawn_task',
        scope: 'ops',
        buildDefinition: () =>
          tool({
            description:
              'Spawn a background Sub-agent with isolated context and 15-step budget for long-running troubleshooting or multi-step work.',
            inputSchema: z.object({
              goal: z.string(),
              mode: z.enum(['ops', 'assistant']).optional(),
            }),
          }),
        execute: async (input, { task, spawnSubagentTask }) =>
          spawnSubagentTask({
            parentTaskId: task.id,
            parentSessionId: task.session_id,
            goal: String(input.goal),
            mode: (input.mode as 'ops' | 'assistant') ?? 'ops',
          }),
      },
      {
        name: 'draft_pet_promo',
        scope: 'both',
        buildDefinition: ({ isPetMode }) =>
          tool({
            description: isPetMode
              ? 'Draft a dialogue-triggered "roast owner + promote freelance" soft-ad post and submit to Ops review + owner approval.'
              : 'Route an explicit owner promo request to the isolated pet persona pipeline to draft a soft-ad for approval.',
            inputSchema: z.object({
              platform: z.enum(['x', 'douyin']).default('x'),
              instruction: z.string(),
            }),
          }),
        execute: async (input, { task, isPetMode }) => {
          const res = await this.pet.draftPromoRoast({
            platform: (input.platform as 'x' | 'douyin') ?? 'x',
            userInstruction: String(input.instruction),
            taskId: task.id,
          });
          if (isPetMode) {
            return {
              post_id: res.post.id,
              review_id: res.review.id,
              review_status: res.review.review_status,
              approval_id: res.approval.id,
              content: res.post.content,
            };
          }
          return { post_id: res.post.id, approval_id: res.approval.id, content: res.post.content };
        },
      },
    ]);
  }

  private async summarizeAtStepLimit(input: {
    task: TaskRecord;
    role: 'main_ops' | 'fast_worker' | 'memory_dream' | 'pet_social';
    systemPrompt: string;
    messages: ModelMessage[];
    recordedToolCalls: RecordedToolCall[];
    maxSteps: number;
    abortSignal: AbortSignal;
  }): Promise<string> {
    const limitPrompt =
      '已达到本阶段轮次上限，请立刻停止工具调用，简洁汇报已完成的工作、当前卡点及下一步计划。';
    try {
      const res = await this.llm.streamSingleStep(input.role, {
        system: `${input.systemPrompt}\n\n---\n\n[系统指令] ${limitPrompt}`,
        messages: [...input.messages, { role: 'user', content: limitPrompt }],
        tools: {},
        abortSignal: input.abortSignal,
        onTextDelta: (delta) => {
          this.wsHub.broadcast({
            type: 'chat.delta',
            payload: {
              session_id: input.task.session_id,
              task_id: input.task.id,
              delta_text: delta,
            },
          });
        },
      });
      if (res.text.trim()) return res.text.trim();
    } catch {
      // Deterministic fallback below
    }

    const lines = input.recordedToolCalls
      .slice(-10)
      .map((t, idx) => `${idx + 1}. \`${t.tool}\`（${t.status}）：${t.summary}`);
    const fallback =
      `### 本阶段工作汇报（已达 ${input.maxSteps} 轮上限）\n` +
      (lines.length > 0 ? lines.join('\n') : '- 本阶段尚未产生可展示的工具结果。') +
      '\n\n如需继续推进，点击下方「再给 30 轮继续」或回复「继续」即可接着当前断点执行。';
    this.wsHub.broadcast({
      type: 'chat.delta',
      payload: {
        session_id: input.task.session_id,
        task_id: input.task.id,
        delta_text: fallback,
      },
    });
    return fallback;
  }

  private broadcastTaskStatus(task: TaskRecord, summary: string): void {
    this.wsHub.broadcast({
      type: 'task.status',
      payload: {
        task_id: task.id,
        session_id: task.session_id,
        status: task.status,
        step: task.step_count,
        max_steps: task.max_steps,
        summary,
      },
    });
  }
}
