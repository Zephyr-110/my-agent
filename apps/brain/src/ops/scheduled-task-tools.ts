import { tool } from 'ai';
import { z } from 'zod';
import { ScheduledTaskPersonaSchema } from '@my-agent/shared';
import type { ScheduledTaskRunner } from '../runtime/scheduled-tasks.js';
import type { RegisteredTool } from '../runtime/tool-registry.js';

const ScheduleKindInputSchema = z.enum(['daily_at', 'every_n_hours', 'once']);

/**
 * Scheduled task management tools:
 * - `create_scheduled_task`
 * - `list_scheduled_tasks`
 * - `update_scheduled_task`
 * - `disable_scheduled_task`
 *
 * When `deps.petOnly || isPetMode`, the tools are strictly locked to `persona: 'pet'`:
 * `persona` is removed from schemas, ops/ntfy copy is omitted, and operations against
 * non-pet tasks are rejected.
 */
export function createScheduledTaskTools(deps: {
  scheduledTasks: ScheduledTaskRunner;
  petOnly?: boolean;
}): RegisteredTool[] {
  const scope = deps.petOnly ? 'pet' : 'both';

  const assertPetTaskTarget = (id: string): void => {
    const target = deps.scheduledTasks.getTask(id);
    if (!target) {
      throw new Error(`定时任务 "${id}" 不存在。`);
    }
    if (target.persona !== 'pet') {
      throw new Error(`宠物模式下无权操作 ops 定时任务 "${id}"。`);
    }
  };

  return [
    {
      name: 'create_scheduled_task',
      scope,
      buildDefinition: ({ isPetMode }) => {
        const lockedPet = Boolean(deps.petOnly || isPetMode);
        const baseFields = {
          title: z.string().min(1).max(120).describe('Short human-readable task title'),
          prompt: z.string().min(1).max(4000).describe('Prompt to run when the schedule fires'),
          schedule_kind: ScheduleKindInputSchema.describe(
            'Schedule type: "daily_at" (fixed local HH:MM), "every_n_hours", or "once"'
          ),
          hour: z
            .number()
            .int()
            .min(0)
            .max(23)
            .optional()
            .describe('Local hour (0-23) when schedule_kind="daily_at"'),
          minute: z
            .number()
            .int()
            .min(0)
            .max(59)
            .default(0)
            .optional()
            .describe('Local minute (0-59) when schedule_kind="daily_at"'),
          hours: z
            .number()
            .int()
            .min(1)
            .max(168)
            .optional()
            .describe('Interval in hours (1-168) when schedule_kind="every_n_hours"'),
          run_at: z
            .union([z.string(), z.number()])
            .optional()
            .describe('ISO-8601 timestamp or Unix epoch ms when schedule_kind="once"'),
          delay_minutes: z
            .number()
            .positive()
            .max(525_600)
            .optional()
            .describe('Minutes from now when schedule_kind="once" (e.g. 2 for 2 minutes later)'),
          enabled: z.boolean().default(true).optional().describe('Whether task starts enabled'),
        };
        return tool({
          description: lockedPet
            ? 'Create a scheduled prompt task (supports daily_at, every_n_hours, or once via run_at/delay_minutes). ' +
              'When due, executes the prompt in a fresh pet session.'
            : 'Create a scheduled prompt task (supports daily_at, every_n_hours, or once via run_at/delay_minutes). ' +
              'When due, executes the prompt in a fresh session for the chosen persona (ops or pet) and pushes the result summary via ntfy.',
          inputSchema: lockedPet
            ? z.object(baseFields)
            : z.object({
                ...baseFields,
                persona: ScheduledTaskPersonaSchema.default('ops')
                  .optional()
                  .describe('Target persona for the scheduled session: "ops" or "pet"'),
              }),
        });
      },
      execute: async (input, { isPetMode }) => {
        const lockedPet = Boolean(deps.petOnly || isPetMode);
        const created = deps.scheduledTasks.createTask({
          title: String(input.title ?? ''),
          prompt: String(input.prompt ?? ''),
          schedule_kind: input.schedule_kind as 'daily_at' | 'every_n_hours' | 'once',
          hour: typeof input.hour === 'number' ? input.hour : undefined,
          minute: typeof input.minute === 'number' ? input.minute : undefined,
          hours: typeof input.hours === 'number' ? input.hours : undefined,
          run_at:
            typeof input.run_at === 'string' || typeof input.run_at === 'number'
              ? input.run_at
              : undefined,
          delay_minutes:
            typeof input.delay_minutes === 'number' ? input.delay_minutes : undefined,
          persona: lockedPet ? 'pet' : ((input.persona as 'ops' | 'pet' | undefined) ?? 'ops'),
          enabled: input.enabled !== false,
        });
        return {
          ok: true,
          task: created,
          next_run_at_iso: created.next_run_at ? new Date(created.next_run_at).toISOString() : null,
        };
      },
    },
    {
      name: 'list_scheduled_tasks',
      scope,
      buildDefinition: ({ isPetMode }) => {
        const lockedPet = Boolean(deps.petOnly || isPetMode);
        const baseFields = {
          enabled: z.boolean().optional().describe('Optional filter by enabled state'),
          limit: z.number().int().min(1).max(100).default(50).optional(),
        };
        return tool({
          description: 'List configured scheduled prompt tasks with their schedule, status, and next/last run times.',
          inputSchema: lockedPet
            ? z.object(baseFields)
            : z.object({
                ...baseFields,
                persona: ScheduledTaskPersonaSchema.optional().describe('Optional filter by persona'),
              }),
        });
      },
      execute: async (input, { isPetMode }) => {
        const lockedPet = Boolean(deps.petOnly || isPetMode);
        const tasks = deps.scheduledTasks.listTasks({
          enabled: typeof input.enabled === 'boolean' ? input.enabled : undefined,
          persona: lockedPet ? 'pet' : (input.persona as 'ops' | 'pet' | undefined),
          limit: typeof input.limit === 'number' ? input.limit : 50,
        });
        return {
          count: tasks.length,
          tasks,
        };
      },
    },
    {
      name: 'update_scheduled_task',
      scope,
      buildDefinition: ({ isPetMode }) => {
        const lockedPet = Boolean(deps.petOnly || isPetMode);
        const baseFields = {
          id: z.string().min(1).describe('Scheduled task ID (e.g. sched_...)'),
          title: z.string().min(1).max(120).optional(),
          prompt: z.string().min(1).max(4000).optional(),
          enabled: z.boolean().optional(),
          schedule_kind: ScheduleKindInputSchema.optional(),
          hour: z.number().int().min(0).max(23).optional(),
          minute: z.number().int().min(0).max(59).optional(),
          hours: z.number().int().min(1).max(168).optional(),
          run_at: z.union([z.string(), z.number()]).optional(),
          delay_minutes: z.number().positive().max(525_600).optional(),
        };
        return tool({
          description: lockedPet
            ? 'Update title, prompt, schedule, or enabled state of an existing scheduled task.'
            : 'Update title, prompt, persona, schedule, or enabled state of an existing scheduled task.',
          inputSchema: lockedPet
            ? z.object(baseFields)
            : z.object({
                ...baseFields,
                persona: ScheduledTaskPersonaSchema.optional(),
              }),
        });
      },
      execute: async (input, { isPetMode }) => {
        const lockedPet = Boolean(deps.petOnly || isPetMode);
        const id = String(input.id);
        if (lockedPet) {
          assertPetTaskTarget(id);
        }
        const updated = deps.scheduledTasks.updateTask(id, {
          title: typeof input.title === 'string' ? input.title : undefined,
          prompt: typeof input.prompt === 'string' ? input.prompt : undefined,
          persona: lockedPet ? undefined : (input.persona as 'ops' | 'pet' | undefined),
          enabled: typeof input.enabled === 'boolean' ? input.enabled : undefined,
          schedule_kind: input.schedule_kind as 'daily_at' | 'every_n_hours' | 'once' | undefined,
          hour: typeof input.hour === 'number' ? input.hour : undefined,
          minute: typeof input.minute === 'number' ? input.minute : undefined,
          hours: typeof input.hours === 'number' ? input.hours : undefined,
          run_at:
            typeof input.run_at === 'string' || typeof input.run_at === 'number'
              ? input.run_at
              : undefined,
          delay_minutes:
            typeof input.delay_minutes === 'number' ? input.delay_minutes : undefined,
        });
        return {
          ok: true,
          task: updated,
          next_run_at_iso: updated.next_run_at ? new Date(updated.next_run_at).toISOString() : null,
        };
      },
    },
    {
      name: 'disable_scheduled_task',
      scope,
      buildDefinition: () =>
        tool({
          description: 'Disable a scheduled task so it no longer triggers.',
          inputSchema: z.object({
            id: z.string().min(1).describe('Scheduled task ID to disable'),
          }),
        }),
      execute: async (input, { isPetMode }) => {
        const lockedPet = Boolean(deps.petOnly || isPetMode);
        const id = String(input.id);
        if (lockedPet) {
          assertPetTaskTarget(id);
        }
        const disabled = deps.scheduledTasks.disableTask(id);
        return {
          ok: true,
          task: disabled,
        };
      },
    },
  ];
}
