import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  type ToolSet,
  generateText,
  streamText,
} from 'ai';
import type {
  LlmProtocol,
  LlmProviderPublicDto,
  LlmRole,
  LlmRoleRouteDto,
  VisionMode,
} from '@my-agent/shared';
import { type BrainConfig, upsertEnvFileKey } from '../config.js';
import type { AgentDatabase, LlmProviderRow } from '../memory/db.js';
import type { TokenQuota } from '../tenants/quota.js';

export function maskApiKey(key: string | undefined): string | null {
  if (!key || key.trim().length === 0) return null;
  const k = key.trim();
  if (k.length <= 8) return '***';
  const prefix = k.includes('-') ? `${k.slice(0, k.indexOf('-') + 1)}` : k.slice(0, 3);
  return `${prefix}***${k.slice(-4)}`;
}

function defaultEnvKeyName(providerId: string): string {
  const safe = providerId.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  return `LLM_${safe}_API_KEY`;
}

function isRetryableFallbackError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { statusCode?: number; cause?: { statusCode?: number }; message?: string };
  const status = e.statusCode ?? e.cause?.statusCode;
  if (status && (status === 429 || status >= 500)) return true;
  const msg = String(e.message ?? '');
  return /\b(429|500|502|503|504|rate limit|overloaded|timeout)\b/i.test(msg);
}

export function inferModelVisionSupport(modelId: string, protocol?: LlmProtocol): boolean {
  const id = modelId.trim().toLowerCase();
  if (!id) return false;

  // Explicit vision / multimodal families
  if (
    /(^|[-_/])(vl|vision|pixtral|llava|internvl|minicpm-v|qvq|omni)([-_/.]|$)/i.test(id) ||
    /(glm-4\.?\d*v|kimi-vl|qwen.*vl|doubao.*vision|grok-2-vision|grok-3|grok-4)/i.test(id) ||
    /(gpt-4o|gpt-4\.1|gpt-4\.5|gpt-4-turbo|gpt-4-vision|gpt-5|chatgpt-4o|o4-mini)/i.test(id) ||
    /(^|\/)(o1|o3)(?!-mini)([-_.]|$)/i.test(id) ||
    /(claude-3|claude-4|claude-(sonnet|opus|haiku)-4)/i.test(id) ||
    /gemini-/i.test(id) ||
    /llama-3\.2-(11|90)b-vision|llama-4/i.test(id)
  ) {
    return true;
  }

  // Explicit text-only families
  if (
    /(deepseek-chat|deepseek-reasoner|deepseek-r1|deepseek-v[23]|deepseek-coder)/i.test(id) ||
    /(gpt-3\.5|o1-mini|o3-mini|codestral|text-embedding|qwen.*coder|moonshot-v1)/i.test(id)
  ) {
    return false;
  }

  // Protocol defaults when model ID is a custom alias
  if (protocol === 'google' || protocol === 'anthropic') {
    return true;
  }
  return false;
}

export function resolveModelVisionSupport(
  visionMode: VisionMode | undefined,
  modelId: string,
  protocol?: LlmProtocol
): boolean {
  if (visionMode === 'supported') return true;
  if (visionMode === 'unsupported') return false;
  return inferModelVisionSupport(modelId, protocol);
}

export function isVisionRejectionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as {
    statusCode?: number;
    cause?: { statusCode?: number; message?: string };
    responseBody?: string;
    message?: string;
  };
  const status = e.statusCode ?? e.cause?.statusCode;
  const combined = `${e.message ?? ''} ${e.cause?.message ?? ''} ${e.responseBody ?? ''}`;
  if (status && status >= 500) return false;
  return (
    /(image_url|unknown variant `image|does not support (image|vision|multimodal)|not a vision model|cannot (read|process|accept) images?|multimodal.*not supported|invalid content type.*image|only supports? text|vision.*not (supported|enabled)|unsupported media type|unsupported image)/i.test(
      combined
    ) ||
    (status === 400 && /\b(image|vision|multimodal)\b/i.test(combined))
  );
}

export interface StepTokenUsage {
  promptTokens: number;
  completionTokens: number;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
}

function toNonNegInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : undefined;
}

export function extractStepTokenUsage(usage: unknown): StepTokenUsage | undefined {
  if (!usage || typeof usage !== 'object') return undefined;
  const u = usage as Record<string, unknown>;
  const raw = (u.raw && typeof u.raw === 'object' ? u.raw : undefined) as
    | Record<string, unknown>
    | undefined;
  const inputDetails = (u.inputTokenDetails && typeof u.inputTokenDetails === 'object'
    ? u.inputTokenDetails
    : undefined) as Record<string, unknown> | undefined;
  const rawPromptDetails = (raw?.prompt_tokens_details && typeof raw.prompt_tokens_details === 'object'
    ? raw.prompt_tokens_details
    : undefined) as Record<string, unknown> | undefined;

  const prompt =
    toNonNegInt(u.inputTokens) ??
    toNonNegInt(u.promptTokens) ??
    toNonNegInt(raw?.prompt_tokens) ??
    toNonNegInt(raw?.input_tokens) ??
    toNonNegInt(raw?.promptTokenCount) ??
    toNonNegInt(raw?.promptTokens);
  const completion =
    toNonNegInt(u.outputTokens) ??
    toNonNegInt(u.completionTokens) ??
    toNonNegInt(raw?.completion_tokens) ??
    toNonNegInt(raw?.output_tokens) ??
    toNonNegInt(raw?.candidatesTokenCount) ??
    toNonNegInt(raw?.completionTokens);
  const cacheRead =
    toNonNegInt(inputDetails?.cacheReadTokens) ??
    toNonNegInt(u.cacheReadTokens) ??
    toNonNegInt(u.cachedInputTokens) ??
    toNonNegInt(raw?.cache_read_input_tokens) ??
    toNonNegInt(rawPromptDetails?.cached_tokens) ??
    toNonNegInt(raw?.prompt_cache_hit_tokens) ??
    toNonNegInt(raw?.cachedContentTokenCount) ??
    toNonNegInt(raw?.cache_read_tokens);
  const cacheWrite =
    toNonNegInt(inputDetails?.cacheWriteTokens) ??
    toNonNegInt(u.cacheWriteTokens) ??
    toNonNegInt(raw?.cache_creation_input_tokens) ??
    toNonNegInt(raw?.cache_write_tokens);

  if (
    prompt === undefined &&
    completion === undefined &&
    cacheRead === undefined &&
    cacheWrite === undefined
  ) {
    return undefined;
  }
  return {
    promptTokens: prompt ?? 0,
    completionTokens: completion ?? 0,
    ...(cacheRead !== undefined ? { cacheReadTokens: cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cacheWriteTokens: cacheWrite } : {}),
  };
}

export interface ResolvedModelTarget {
  model: LanguageModel;
  providerId: string;
  modelId: string;
  protocol: LlmProtocol;
  supportsVision: boolean;
  visionMode: VisionMode;
  temperature?: number;
  maxOutputTokens?: number;
  providerOptions?: Record<string, Record<string, unknown>>;
}

export type RoleReadiness =
  | { ready: true }
  | { ready: false; reason: 'no_providers' }
  | { ready: false; reason: 'route_unbound'; role: LlmRole }
  | {
      ready: false;
      reason: 'missing_api_key';
      role: LlmRole;
      providerId: string;
      envKeyName: string;
    };

export class LlmRouter {
  constructor(
    private readonly db: AgentDatabase,
    private readonly config: BrainConfig,
    private readonly quota?: TokenQuota,
    private readonly allowOpsFallback = true,
  ) {}

  private withUsage<T>(call: (record: (usage: LanguageModelUsage) => void) => Promise<T>): Promise<T> {
    return this.quota ? this.quota.run(call) : call(() => {});
  }

  listPublicProviders(): LlmProviderPublicDto[] {
    return this.db.listProviders().map((row) => {
      const secret = process.env[row.env_key_name];
      return {
        id: row.id,
        protocol: row.protocol,
        base_url: row.base_url,
        env_key_name: row.env_key_name,
        masked_api_key: maskApiKey(secret),
        has_key: Boolean(secret && secret.trim().length > 0),
        updated_at: row.updated_at,
      };
    });
  }

  listRoleRoutes(): LlmRoleRouteDto[] {
    return this.db.listRoleRoutes();
  }

  upsertProvider(input: {
    id: string;
    protocol: LlmProtocol;
    baseURL?: string;
    apiKey?: string;
    envKeyName?: string;
  }): LlmProviderPublicDto {
    const existing = this.db.getProvider(input.id);
    const envKeyName =
      input.envKeyName || existing?.env_key_name || defaultEnvKeyName(input.id);

    if (input.apiKey && input.apiKey.trim().length > 0) {
      upsertEnvFileKey(this.config.brainEnvPath, envKeyName, input.apiKey.trim());
    }

    const row = this.db.upsertProvider({
      id: input.id,
      protocol: input.protocol,
      baseUrl: input.baseURL ? input.baseURL.trim() : null,
      envKeyName,
    });

    const secret = process.env[row.env_key_name];
    return {
      id: row.id,
      protocol: row.protocol,
      base_url: row.base_url,
      env_key_name: row.env_key_name,
      masked_api_key: maskApiKey(secret),
      has_key: Boolean(secret && secret.trim().length > 0),
      updated_at: row.updated_at,
    };
  }

  upsertRoleRoute(input: {
    role: LlmRole;
    providerId: string;
    modelId: string;
    fallbackProviderId?: string | null;
    fallbackModelId?: string | null;
    temperature?: number | null;
    maxTokens?: number | null;
    providerOptions?: Record<string, unknown> | null;
    visionMode?: VisionMode;
  }): LlmRoleRouteDto {
    if (!this.db.getProvider(input.providerId)) {
      throw new Error(`Provider "${input.providerId}" does not exist`);
    }
    if (input.fallbackProviderId && !this.db.getProvider(input.fallbackProviderId)) {
      throw new Error(`Fallback provider "${input.fallbackProviderId}" does not exist`);
    }
    return this.db.upsertRoleRoute({
      role: input.role,
      providerId: input.providerId,
      modelId: input.modelId,
      fallbackProvId: input.fallbackProviderId ?? null,
      fallbackModel: input.fallbackModelId ?? null,
      temperature: input.temperature ?? null,
      maxTokens: input.maxTokens ?? null,
      providerOpts: input.providerOptions ?? null,
      visionMode: input.visionMode,
    });
  }

  hasConfiguredRole(role: LlmRole): boolean {
    const targets = this.resolveRoleTargets(role);
    return targets.length > 0;
  }

  diagnoseRoleReadiness(role: LlmRole): RoleReadiness {
    if (this.resolveRoleTargets(role).length > 0) {
      return { ready: true };
    }
    const providers = this.db.listProviders();
    if (providers.length === 0) {
      return { ready: false, reason: 'no_providers' };
    }
    const route = this.db.getRoleRoute(role) ?? this.db.getRoleRoute('main_ops');
    if (!route) {
      return { ready: false, reason: 'route_unbound', role };
    }
    const provider = this.db.getProvider(route.provider_id);
    if (!provider) {
      return { ready: false, reason: 'route_unbound', role };
    }
    return {
      ready: false,
      reason: 'missing_api_key',
      role,
      providerId: provider.id,
      envKeyName: provider.env_key_name,
    };
  }

  formatRoleNotReadyMessage(role: LlmRole): string {
    const diag = this.diagnoseRoleReadiness(role);
    if (diag.ready) return '';
    if (diag.reason === 'route_unbound') {
      return role === 'main_ops'
        ? '已保存模型凭证，请 [去设置 → 角色路由](/settings?section=routes) 为 `main_ops` 绑定模型。'
        : `已保存模型凭证，请 [去设置 → 角色路由](/settings?section=routes) 为 \`main_ops\`（或 \`${role}\`）绑定模型。`;
    }
    if (diag.reason === 'missing_api_key') {
      return `角色 \`${role}\` 已绑定服务商 \`${diag.providerId}\`，但还没填写有效密钥，请 [去设置 → 模型凭证](/settings?section=providers) 补填 API 密钥。`;
    }
    return '还没有配置大模型凭证，请先 [去设置 → 模型凭证](/settings?section=providers) 填好密钥，再到角色路由绑定模型。';
  }

  async testProviderConnection(input: {
    providerId?: string;
    protocol: LlmProtocol;
    baseURL?: string;
    apiKey?: string;
  }): Promise<{
    reachable: boolean;
    latency_ms: number;
    status?: number;
    models_sample?: string[];
    message: string;
  }> {
    let key = input.apiKey?.trim() || '';
    let base = input.baseURL?.trim() || '';

    if (input.providerId) {
      const existing = this.db.getProvider(input.providerId);
      if (existing) {
        if (!key) key = (process.env[existing.env_key_name] || '').trim();
        if (!base && existing.base_url) base = existing.base_url;
      }
    }

    if (!key) {
      return {
        reachable: false,
        latency_ms: 0,
        message: '请先填写 API 密钥再测试连接',
      };
    }

    const trimSlash = (u: string) => u.replace(/\/+$/, '');
    let url = '';
    const headers: Record<string, string> = {};

    switch (input.protocol) {
      case 'anthropic': {
        const root = trimSlash(base || 'https://api.anthropic.com');
        url = root.endsWith('/v1') ? `${root}/models` : `${root}/v1/models`;
        headers['x-api-key'] = key;
        headers['anthropic-version'] = '2023-06-01';
        break;
      }
      case 'google': {
        const root = trimSlash(base || 'https://generativelanguage.googleapis.com/v1beta');
        const modelsBase = root.includes('/v1') ? `${root}/models` : `${root}/v1beta/models`;
        url = `${modelsBase}?key=${encodeURIComponent(key)}`;
        break;
      }
      case 'openai':
      case 'openai-compatible': {
        const root = trimSlash(base || 'https://api.openai.com/v1');
        url = `${root}/models`;
        headers.Authorization = `Bearer ${key}`;
        break;
      }
    }

    const t0 = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    try {
      const resp = await fetch(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      const latencyMs = Date.now() - t0;

      if (resp.status === 401 || resp.status === 403) {
        return {
          reachable: false,
          latency_ms: latencyMs,
          status: resp.status,
          message: `认证未通过（HTTP ${resp.status}），请检查 API 密钥是否正确`,
        };
      }

      if (!resp.ok) {
        return {
          reachable: false,
          latency_ms: latencyMs,
          status: resp.status,
          message: `接口返回异常（HTTP ${resp.status}），请核对接口地址与协议是否匹配`,
        };
      }

      const json = (await resp.json().catch(() => null)) as {
        data?: Array<{ id?: string }>;
        models?: Array<{ name?: string }>;
      } | null;

      const sample: string[] = [];
      if (Array.isArray(json?.data)) {
        for (const item of json.data.slice(0, 5)) {
          if (typeof item.id === 'string') sample.push(item.id);
        }
      } else if (Array.isArray(json?.models)) {
        for (const item of json.models.slice(0, 5)) {
          if (typeof item.name === 'string') sample.push(item.name.replace(/^models\//, ''));
        }
      }

      return {
        reachable: true,
        latency_ms: latencyMs,
        status: resp.status,
        ...(sample.length > 0 ? { models_sample: sample } : {}),
        message:
          sample.length > 0
            ? `连接成功（${latencyMs}ms），检测到可用模型如 ${sample.slice(0, 3).join('、')}`
            : `连接成功（${latencyMs}ms），密钥与接口地址有效`,
      };
    } catch (err) {
      const latencyMs = Date.now() - t0;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return {
        reachable: false,
        latency_ms: latencyMs,
        message: isAbort
          ? '连接超时（超过 8 秒），请检查接口地址是否可从服务器直连'
          : `无法连接到接口地址：${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  resolveRoleTargets(role: LlmRole): ResolvedModelTarget[] {
    if (!this.allowOpsFallback && role !== 'pet_social' && role !== 'memory_dream') return [];
    const route = this.db.getRoleRoute(role) ??
      (this.allowOpsFallback ? this.db.getRoleRoute('main_ops') : undefined);
    if (!route) return [];

    const targets: ResolvedModelTarget[] = [];
    const primary = this.buildTarget(route.provider_id, route.model_id, route, route.vision_mode);
    if (primary) targets.push(primary);

    if (route.fallback_prov_id && route.fallback_model) {
      // Fallback model uses built-in auto detection unless primary was explicitly forced unsupported
      const fbVisionMode: VisionMode = route.vision_mode === 'unsupported' ? 'unsupported' : 'auto';
      const fb = this.buildTarget(route.fallback_prov_id, route.fallback_model, route, fbVisionMode);
      if (fb) targets.push(fb);
    }
    return targets;
  }

  private buildTarget(
    providerId: string,
    modelId: string,
    route: LlmRoleRouteDto,
    visionMode: VisionMode
  ): ResolvedModelTarget | null {
    const provider = this.db.getProvider(providerId);
    if (!provider) return null;
    const apiKey = process.env[provider.env_key_name];
    if (!apiKey || !apiKey.trim()) return null;

    const model = this.createLanguageModel(provider, modelId, apiKey.trim());
    return {
      model,
      providerId,
      modelId,
      protocol: provider.protocol,
      supportsVision: resolveModelVisionSupport(visionMode, modelId, provider.protocol),
      visionMode,
      temperature: route.temperature ?? undefined,
      maxOutputTokens: route.max_tokens ?? undefined,
      providerOptions: (route.provider_opts ?? undefined) as
        | Record<string, Record<string, unknown>>
        | undefined,
    };
  }

  private createLanguageModel(
    provider: LlmProviderRow,
    modelId: string,
    apiKey: string
  ): LanguageModel {
    switch (provider.protocol) {
      case 'anthropic': {
        const instance = createAnthropic({
          apiKey,
          ...(provider.base_url ? { baseURL: provider.base_url } : {}),
        });
        return instance(modelId);
      }
      case 'google': {
        const instance = createGoogleGenerativeAI({
          apiKey,
          ...(provider.base_url ? { baseURL: provider.base_url } : {}),
        });
        return instance(modelId);
      }
      case 'openai': {
        const instance = createOpenAI({
          apiKey,
          ...(provider.base_url ? { baseURL: provider.base_url } : {}),
        });
        return instance(modelId);
      }
      case 'openai-compatible': {
        const instance = createOpenAICompatible({
          name: provider.id,
          apiKey,
          baseURL: provider.base_url || 'https://api.openai.com/v1',
          includeUsage: true,
        });
        return instance(modelId);
      }
    }
  }

  async generateTextForRole(
    role: LlmRole,
    input: {
      system?: string;
      prompt?: string;
      messages?: ModelMessage[];
      tools?: ToolSet;
      abortSignal?: AbortSignal;
    }
  ): Promise<{ text: string; usage?: StepTokenUsage; providerId: string; modelId: string }> {
    const targets = this.resolveRoleTargets(role);
    if (targets.length === 0) {
      throw new Error(this.formatRoleNotReadyMessage(role));
    }

    let lastErr: unknown;
    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i]!;
      try {
        const result = await this.withUsage(async (record) => {
          const reported: LanguageModelUsage[] = [];
          try {
            return await generateText({
              model: target.model,
              ...(input.system ? { system: input.system } : {}),
              ...(input.messages ? { messages: input.messages } : { prompt: input.prompt ?? '' }),
              ...(input.tools ? { tools: input.tools } : {}),
              ...(target.temperature !== undefined ? { temperature: target.temperature } : {}),
              ...(target.maxOutputTokens !== undefined
                ? { maxOutputTokens: target.maxOutputTokens }
                : {}),
              ...(target.providerOptions ? { providerOptions: target.providerOptions as never } : {}),
              ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
              onStepEnd: ({ usage }) => { reported.push(usage); },
            });
          } finally {
            for (const usage of reported) record(usage);
          }
        });
        const usage = extractStepTokenUsage(result.usage);
        return {
          text: result.text,
          ...(usage ? { usage } : {}),
          providerId: target.providerId,
          modelId: target.modelId,
        };
      } catch (err) {
        lastErr = err;
        if (i < targets.length - 1 && isRetryableFallbackError(err)) {
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  }

  /**
   * Executes a single streaming turn (one LLM generation step, returning text + requested tool calls)
   * with automatic primary -> fallback failover on 429/5xx.
   */
  async streamSingleStep(
    role: LlmRole,
    input: {
      system: string;
      messages: ModelMessage[];
      textOnlyMessages?: ModelMessage[];
      hasCurrentImages?: boolean;
      tools: ToolSet;
      abortSignal?: AbortSignal;
      onTextDelta?: (delta: string) => void;
    }
  ): Promise<{
    text: string;
    toolCalls: Array<{ toolCallId: string; toolName: string; input: Record<string, unknown> }>;
    usage?: StepTokenUsage;
    providerId: string;
    modelId: string;
    visionRejectedByModel?: string;
  }> {
    const targets = this.resolveRoleTargets(role);
    if (targets.length === 0) {
      throw new Error(this.formatRoleNotReadyMessage(role));
    }

    let lastErr: unknown;
    const timeoutMs = this.config.llmStepTimeoutMs ?? 45_000;

    const invokeTarget = async (
      target: ResolvedModelTarget,
      msgs: ModelMessage[],
      stepSignal: AbortSignal
    ) => this.withUsage(async (record) => {
      stepSignal.throwIfAborted();
      const result = streamText({
        model: target.model,
        system: input.system,
        messages: msgs,
        tools: input.tools,
        ...(target.temperature !== undefined ? { temperature: target.temperature } : {}),
        ...(target.maxOutputTokens !== undefined
          ? { maxOutputTokens: target.maxOutputTokens }
          : {}),
        ...(target.providerOptions ? { providerOptions: target.providerOptions as never } : {}),
        abortSignal: stepSignal,
      });

      let text = '';
      let streamError: unknown;
      let hasStreamError = false;
      let stepPromptTokens = 0;
      let stepCompletionTokens = 0;
      let stepCacheReadTokens: number | undefined;
      let stepCacheWriteTokens: number | undefined;
      let hasStepUsage = false;
      const toolCalls: Array<{
        toolCallId: string;
        toolName: string;
        input: Record<string, unknown>;
      }> = [];

      for await (const part of result.fullStream) {
        if (part.type === 'text-delta') {
          text += part.text;
          input.onTextDelta?.(part.text);
        } else if (part.type === 'tool-call') {
          toolCalls.push({
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            input: (part.input ?? {}) as Record<string, unknown>,
          });
        } else if (part.type === 'finish-step') {
          record(part.usage);
          const extracted = extractStepTokenUsage(part.usage);
          if (extracted) {
            stepPromptTokens += extracted.promptTokens;
            stepCompletionTokens += extracted.completionTokens;
            if (typeof extracted.cacheReadTokens === 'number') {
              stepCacheReadTokens = (stepCacheReadTokens ?? 0) + extracted.cacheReadTokens;
            }
            if (typeof extracted.cacheWriteTokens === 'number') {
              stepCacheWriteTokens = (stepCacheWriteTokens ?? 0) + extracted.cacheWriteTokens;
            }
            hasStepUsage = true;
          }
        } else if (part.type === 'error' && !hasStreamError) {
          streamError = part.error;
          hasStreamError = true;
        }
      }

      if (hasStreamError) throw streamError;
      const usage: StepTokenUsage | undefined = hasStepUsage
        ? {
            promptTokens: stepPromptTokens,
            completionTokens: stepCompletionTokens,
            ...(stepCacheReadTokens !== undefined ? { cacheReadTokens: stepCacheReadTokens } : {}),
            ...(stepCacheWriteTokens !== undefined ? { cacheWriteTokens: stepCacheWriteTokens } : {}),
          }
        : undefined;
      return { text, toolCalls, usage };
    });

    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i]!;
      const stepController = new AbortController();
      let timedOut = false;

      const onParentAbort = () => {
        stepController.abort(input.abortSignal?.reason);
      };
      if (input.abortSignal) {
        if (input.abortSignal.aborted) {
          stepController.abort(input.abortSignal.reason);
        } else {
          input.abortSignal.addEventListener('abort', onParentAbort, { once: true });
        }
      }

      const stepTimer = setTimeout(() => {
        timedOut = true;
        stepController.abort(new Error(`LLM step timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      const useTextFallbackForTarget = Boolean(
        input.hasCurrentImages && !target.supportsVision && input.textOnlyMessages
      );

      try {
        const msgsToSend = useTextFallbackForTarget ? input.textOnlyMessages! : input.messages;
        const { text, toolCalls, usage } = await invokeTarget(target, msgsToSend, stepController.signal);
        return {
          text,
          toolCalls,
          ...(usage ? { usage } : {}),
          providerId: target.providerId,
          modelId: target.modelId,
          ...(useTextFallbackForTarget ? { visionRejectedByModel: target.modelId } : {}),
        };
      } catch (err) {
        if (input.abortSignal?.aborted) {
          throw err;
        }
        // Layer 3 runtime catch: upstream rejected image parts even though static detection allowed them
        if (
          input.hasCurrentImages &&
          !useTextFallbackForTarget &&
          input.textOnlyMessages &&
          isVisionRejectionError(err)
        ) {
          const { text, toolCalls, usage } = await invokeTarget(
            target,
            input.textOnlyMessages,
            stepController.signal
          );
          return {
            text,
            toolCalls,
            ...(usage ? { usage } : {}),
            providerId: target.providerId,
            modelId: target.modelId,
            visionRejectedByModel: target.modelId,
          };
        }
        const normalizedErr = timedOut
          ? new Error(`单轮模型响应超时（超过 ${timeoutMs}ms），请检查模型接口或中转站状态 (timeout)`)
          : err;
        lastErr = normalizedErr;
        if (i < targets.length - 1 && isRetryableFallbackError(normalizedErr)) {
          continue;
        }
        throw normalizedErr;
      } finally {
        clearTimeout(stepTimer);
        if (input.abortSignal) {
          input.abortSignal.removeEventListener('abort', onParentAbort);
        }
      }
    }
    throw lastErr;
  }
}
