import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  type LanguageModel,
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
} from '@my-agent/shared';
import { type BrainConfig, upsertEnvFileKey } from '../config.js';
import type { AgentDatabase, LlmProviderRow } from '../memory/db.js';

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

export interface ResolvedModelTarget {
  model: LanguageModel;
  providerId: string;
  modelId: string;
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
    private readonly config: BrainConfig
  ) {}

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
        ? '已保存模型凭证，请前往 **设置 → 角色路由** 为 `main_ops` 绑定模型。'
        : `已保存模型凭证，请前往 **设置 → 角色路由** 为 \`main_ops\`（或 \`${role}\`）绑定模型。`;
    }
    if (diag.reason === 'missing_api_key') {
      return `角色 \`${role}\` 已绑定 Provider \`${diag.providerId}\`，但未配置 API Key（\`${diag.envKeyName}\`），请前往 **设置 → 模型凭证** 补填密钥。`;
    }
    return '尚未配置任何模型凭证，请前往 **设置 → 模型凭证** 添加模型厂商并保存 API Key，再到 **角色路由** 为 `main_ops` 绑定模型。';
  }

  resolveRoleTargets(role: LlmRole): ResolvedModelTarget[] {
    const route = this.db.getRoleRoute(role) ?? this.db.getRoleRoute('main_ops');
    if (!route) return [];

    const targets: ResolvedModelTarget[] = [];
    const primary = this.buildTarget(route.provider_id, route.model_id, route);
    if (primary) targets.push(primary);

    if (route.fallback_prov_id && route.fallback_model) {
      const fb = this.buildTarget(route.fallback_prov_id, route.fallback_model, route);
      if (fb) targets.push(fb);
    }
    return targets;
  }

  private buildTarget(
    providerId: string,
    modelId: string,
    route: LlmRoleRouteDto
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
  ): Promise<{ text: string; providerId: string; modelId: string }> {
    const targets = this.resolveRoleTargets(role);
    if (targets.length === 0) {
      throw new Error(this.formatRoleNotReadyMessage(role));
    }

    let lastErr: unknown;
    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i]!;
      try {
        const result = await generateText({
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
        });
        return { text: result.text, providerId: target.providerId, modelId: target.modelId };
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
      tools: ToolSet;
      abortSignal?: AbortSignal;
      onTextDelta?: (delta: string) => void;
    }
  ): Promise<{
    text: string;
    toolCalls: Array<{ toolCallId: string; toolName: string; input: Record<string, unknown> }>;
    providerId: string;
    modelId: string;
  }> {
    const targets = this.resolveRoleTargets(role);
    if (targets.length === 0) {
      throw new Error(this.formatRoleNotReadyMessage(role));
    }

    let lastErr: unknown;
    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i]!;
      try {
        const result = streamText({
          model: target.model,
          system: input.system,
          messages: input.messages,
          tools: input.tools,
          ...(target.temperature !== undefined ? { temperature: target.temperature } : {}),
          ...(target.maxOutputTokens !== undefined
            ? { maxOutputTokens: target.maxOutputTokens }
            : {}),
          ...(target.providerOptions ? { providerOptions: target.providerOptions as never } : {}),
          ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
        });

        let text = '';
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
          } else if (part.type === 'error') {
            throw part.error;
          }
        }

        return { text, toolCalls, providerId: target.providerId, modelId: target.modelId };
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
}
