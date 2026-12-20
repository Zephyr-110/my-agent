import fs from 'node:fs';
import path from 'node:path';
import type { HandClientLike } from '../adapters/hand-client.js';
import { LlmRouter } from '../adapters/llm.js';
import { NotifyAdapter } from '../adapters/notify.js';
import { ApprovalService } from '../approval/service.js';
import type { BrainConfig } from '../config.js';
import type { TenantAppDeps } from '../gateway/auth-helpers.js';
import { WsHub } from '../gateway/ws-hub.js';
import { UploadService } from '../media/uploads.js';
import { createUploadsGcJob } from '../media/uploads-gc-job.js';
import { AgentDatabase } from '../memory/db.js';
import { VaultManager } from '../memory/vault.js';
import { createScheduledTaskTools } from '../ops/scheduled-task-tools.js';
import { PET_DAILY_MIN_HOUR } from '../persona/pet-daily-job.js';
import { defaultPetProfile, formatPetProfile, type PetProfile } from '../persona/pet-profile.js';
import { SkillRegistry } from '../persona/skills.js';
import { seedPetSkills } from '../persona/seed-pet-skills.js';
import { createBaseTools } from '../runtime/base-tools.js';
import { RuntimeEngine } from '../runtime/engine.js';
import { HeartbeatScheduler } from '../runtime/heartbeat.js';
import { ScheduledTaskRunner } from '../runtime/scheduled-tasks.js';
import { createScheduledTasksJob } from '../runtime/scheduled-tasks-job.js';
import { todayDateString } from '../utils/id.js';
import { TokenQuota } from './quota.js';

const unavailable = async () => { throw new Error('Operations are owner-only'); };
const disabledHand: HandClientLike = {
  call: unavailable,
  execShell: unavailable,
  etckeeper: unavailable,
  sysMetrics: unavailable,
  serviceStatus: unavailable,
  serviceLogs: unavailable,
};

export interface PetRuntime extends TenantAppDeps {
  heartbeat: HeartbeatScheduler;
}

export function createPetRuntime(
  userId: string, config: BrainConfig, modelDb: AgentDatabase,
): PetRuntime {
  const db = new AgentDatabase(config.dbPath);
  try {
    const vault = new VaultManager(config.memoriesDir, config.skillsDir, config.mediaTmpDir, {
      privatePet: true,
    });
    vault.ensureInitialized();
    if (!db.getSession('sess_pet')) db.createSession({ id: 'sess_pet', kind: 'pet', title: '电子宠物' });
    const skills = new SkillRegistry(config.skillsDir);
    seedPetSkills(vault.petSkillsDir);
    const quota = new TokenQuota(db, userId);
    const llm = new LlmRouter(modelDb, config, quota, false);
    const wsHub = new WsHub();
    const notify = new NotifyAdapter({ ...config, ntfyUrl: null, ntfyToken: null, ntfyTopic: null });
    const approvals = new ApprovalService(db, wsHub, notify);
    const uploads = new UploadService(config, db);
    const scheduledTasks = new ScheduledTaskRunner({
      db, llm, notify, quota, scheduledTaskMaxSteps: config.scheduledTaskMaxSteps, petOnly: true,
    });
    const runtime = new RuntimeEngine(db, vault, llm, disabledHand, approvals, notify, wsHub, {
      mainMaxSteps: config.mainMaxSteps,
      softLimitAutoContinuations: config.softLimitAutoContinuations,
      uploads,
      petOnly: true,
    });
    runtime.registerTools([
      ...createBaseTools({ db, vault, llm, privatePet: true }).filter(
        ({ scope }) => scope !== 'ops'
      ),
      ...createScheduledTaskTools({ scheduledTasks, petOnly: true }),
    ]);
    const systemPrompt = (sessionSummary?: string | null) => {
      const profile = db.getAppSetting<PetProfile>('pet_profile')?.value ?? defaultPetProfile(false);
      const activeSkills = skills.getEnabledSkillsForPersona('pet').filter(({ mode }) => mode === 'pet').map(
        ({ name, description, body }) => `### Skill: ${name}\n${description}\n\n${body}`
      );
      const trimmedSummary = sessionSummary?.trim();
      return [
        formatPetProfile(profile),
        ...activeSkills,
        vault.assembleMemoryPrompt({ petMode: false }),
        trimmedSummary ? `## L2 Compacted Session Summary\n${trimmedSummary}` : '',
      ].filter(Boolean).join('\n\n---\n\n');
    };
    runtime.registerTurnHook({
      id: 'pet.private_prompt',
      buildSystemPrompt: ({ sessionSummary }) => systemPrompt(sessionSummary),
    });
    const heartbeat = new HeartbeatScheduler(db, runtime);
    heartbeat.registerJob(createScheduledTasksJob(scheduledTasks));
    heartbeat.registerJob(createPrivatePetDailyJob({ db, vault, llm, systemPrompt }));
    heartbeat.registerJob(createUploadsGcJob(uploads));
    return { userId, config, db, vault, skills, quota, llm, wsHub, uploads, scheduledTasks, runtime, heartbeat };
  } catch (error) {
    db.close();
    throw error;
  }
}

function createPrivatePetDailyJob(deps: {
  db: AgentDatabase;
  vault: VaultManager;
  llm: LlmRouter;
  systemPrompt: () => string;
}) {
  let running = false;
  const entryPath = (day: string) => `pet-daily/${day}.md`;
  return {
    id: 'pet.daily_memory',
    schedule: { kind: 'periodic' as const },
    isDue: ({ now, today }: { now: Date; today: string }) =>
      !running && now.getHours() >= PET_DAILY_MIN_HOUR &&
      !fs.existsSync(path.join(deps.vault.memoriesDir, entryPath(today))),
    async run({ today }: { today: string }) {
      if (!deps.llm.hasConfiguredRole('pet_social')) return false;
      const messages = deps.db.listSessions().filter(({ kind }) => kind === 'pet').slice(0, 5)
        .flatMap(({ id }) => deps.db.listMessages(id, 12))
        .filter(({ role, created_at }) =>
          (role === 'user' || role === 'assistant') && todayDateString(new Date(created_at)) === today
        ).sort((a, b) => a.created_at - b.created_at);
      if (!messages.some(({ role }) => role === 'user')) return false;
      const transcript = messages.map(({ role, content }) => `${role}: ${content.slice(0, 500)}`)
        .join('\n').slice(-6000);
      running = true;
      try {
        const { text } = await deps.llm.generateTextForRole('pet_social', {
          system: deps.systemPrompt(),
          prompt: `用猫的口吻把以下对话中值得记住的事写成一小段私人日记。\n\n${transcript}`,
        });
        if (!text.trim()) return false;
        deps.vault.writeMemory(entryPath(today), text.trim());
        return true;
      } finally {
        running = false;
      }
    },
  };
}
