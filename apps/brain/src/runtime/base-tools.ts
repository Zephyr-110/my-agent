import { tool } from 'ai';
import { z } from 'zod';
import type { LlmRouter } from '../adapters/llm.js';
import { crossPetSanitizationGate } from '../boundary/pet-boundary.js';
import type { AgentDatabase } from '../memory/db.js';
import { searchOpsMemory } from '../memory/memory-search.js';
import { MAIN_MEMORY_PATH, OPS_HANDBOOK, PROJECT_STATUS, MEMORY_ARCHIVE } from '../memory/ops-memory.js';
import { PET_IDENTITY_PATH } from '../memory/persona-identity.js';
import { type VaultManager, extractIndexEntry } from '../memory/vault.js';
import { DEFAULT_SUBAGENT_MAX_STEPS } from './engine.js';
import type { RegisteredTool } from './tool-registry.js';

/**
 * Base runtime tools (memory read/write, cross-session recall, and sub-agent spawning).
 * `write_memory` daily-log sanitization continues to route strictly through `boundary/pet-boundary`.
 */
export function createBaseTools(deps: {
  db: AgentDatabase;
  vault: VaultManager;
  llm: LlmRouter;
  enableDailySanitizeFeed?: boolean;
  privatePet?: boolean;
}): RegisteredTool[] {
  return [
    {
      name: 'read_memory',
      scope: deps.privatePet ? 'pet' : 'both',
      buildDefinition: ({ isPetMode }) =>
        tool({
          description: deps.privatePet
            ? 'Read a markdown file from your private memory vault.'
            : isPetMode
              ? 'Read a public-layer markdown file from memories/ ONLY (PET_SOUL.md, public-memory.md, persona/, profile/). Raw ops/projects/daily/USER memory is physically forbidden.'
              : `Read a markdown file from memories/ (e.g., ${OPS_HANDBOOK}, ${PROJECT_STATUS}) or an Ops skill runbook from skills/ops/.`,
          inputSchema: z.object({
            path: z
              .string()
              .describe(
                deps.privatePet
                  ? 'Relative path under your memories directory'
                  : 'Relative path under memories/ (or skills/ops/ for ops mode)'
              ),
          }),
        }),
      execute: async (input, { isPetMode }) => {
        const rawPath = String(input.path).replace(/\\/g, '/').replace(/^\/+/, '');
        if (!isPetMode && rawPath.startsWith('skills/ops/')) {
          const content = deps.vault.readVaultFile(rawPath, { petMode: false });
          return { path: rawPath, content };
        }
        if (!isPetMode) {
          const rel = deps.vault.resolveVaultPath(`memories/${rawPath.replace(/^memories\//, '')}`).relPath;
          if (rel === PET_IDENTITY_PATH || rel === 'PET_SOUL.md' || rel === `${MEMORY_ARCHIVE}PET_SOUL.md`) {
            throw new Error('This identity belongs to the pet persona');
          }
        }
        const content = deps.vault.readMemory(rawPath, { petMode: isPetMode && !deps.privatePet });
        return { path: input.path, content };
      },
    },
    {
      name: 'memory_search',
      scope: deps.privatePet ? 'pet' : 'ops',
      buildDefinition: () => tool({
        description: deps.privatePet
          ? '搜索你的私人记忆、笔记和日记。对已记录事实不确定时先检索，更新前先查找已有条目。用空格连接多个关键词。'
          : '搜索酷酷的主记忆、主题档案和日记。对已记录事实不确定时先检索，更新前先查找已有条目。用空格连接多个关键词。',
        inputSchema: z.object({
          query: z.string().trim().min(1).max(240),
          limit: z.number().int().min(1).max(20).optional(),
        }),
      }),
      execute: async (input) =>
        searchOpsMemory(
          deps.vault,
          String(input.query),
          Number(input.limit ?? 8),
          deps.privatePet ? { includePetMemory: true } : undefined
        ),
    },
    {
      name: 'write_memory',
      scope: deps.privatePet ? 'pet' : 'ops',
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
        const cleanRel = deps.vault.resolveVaultPath(
          `memories/${relPath.replace(/\\/g, '/').replace(/^memories\//, '')}`,
        ).relPath;
        if (!deps.privatePet && cleanRel === PET_IDENTITY_PATH) {
          throw new Error('This identity belongs to the pet persona');
        }
        deps.vault.writeMemory(relPath, content, { petMode: false });

        // If Ops writes a daily log file, route its latest bullet entry through the Sanitization Gate
        if (cleanRel.startsWith('daily/') && deps.enableDailySanitizeFeed) {
          const lastBullet = content
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l.startsWith('- '))
            .pop();
          if (lastBullet) {
            const cleanLine = lastBullet.replace(/^-\s*(\[[^\]]+\]\s*)?/, '').trim();
            const boundaryDoc = deps.vault.readPublicBoundaryDoc().content;
            const gate = await crossPetSanitizationGate({
              rawText: cleanLine,
              sensitivity: 'auto',
              publicBoundaryDoc: boundaryDoc,
              llm: deps.llm,
            });
            if (gate.snippet) {
              deps.db.addPetSnippet({ sourceRef: `ops_daily:${cleanRel}`, content: gate.snippet });
            }
          }
        }
        const indexed = cleanRel !== 'INDEX.md' && (deps.privatePet || cleanRel !== MAIN_MEMORY_PATH);
        return {
          ok: true,
          path: relPath,
          indexed,
          ...(indexed ? { index_entry: extractIndexEntry(cleanRel, content).line } : {}),
        };
      },
    },
    {
      name: 'search_sessions',
      scope: deps.privatePet ? 'pet' : 'ops',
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
        deps.db.searchSessionsFts(String(input.query), Number(input.limit ?? 8)),
    },
    {
      name: 'read_session',
      scope: deps.privatePet ? 'pet' : 'ops',
      buildDefinition: () =>
        tool({
          description: 'Read recent messages from another session by session_id.',
          inputSchema: z.object({
            session_id: z.string(),
            limit: z.number().int().min(1).max(50).optional(),
          }),
        }),
      execute: async (input) =>
        deps.db.listMessages(String(input.session_id), Number(input.limit ?? 15)),
    },
    {
      name: 'spawn_task',
      scope: 'ops',
      buildDefinition: () =>
        tool({
          description: `Spawn a background Sub-agent with isolated context and ${DEFAULT_SUBAGENT_MAX_STEPS}-step budget (configurable via SUBAGENT_MAX_STEPS) for long-running troubleshooting or multi-step work.`,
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
  ];
}
