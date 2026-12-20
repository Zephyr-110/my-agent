import fs from 'node:fs';
import type http from 'node:http';
import { serve } from '@hono/node-server';
import { WebSocketServer } from 'ws';
import { WsClientMessageSchema } from '@my-agent/shared';
import { HandClient, type HandClientLike } from './adapters/hand-client.js';
import { LlmRouter } from './adapters/llm.js';
import { NotifyAdapter } from './adapters/notify.js';
import { SocialAdapter } from './adapters/social.js';
import { WebAdapter } from './adapters/web.js';
import { hmacSecretFingerprint } from './approval/hmac.js';
import { ApprovalService } from './approval/service.js';
import { PetCapabilityAdapter } from './boundary/pet-capability-adapter.js';
import { backfillMissingPetDraftReviews } from './boundary/pet-draft-backfill.js';
import { type BrainConfig, loadConfig } from './config.js';
import {
  type BrainAppDeps,
  buildAllowedOriginSet,
  createBrainApp,
} from './gateway/app.js';
import { type Principal, resolvePrincipal } from './gateway/auth-helpers.js';
import { PasskeyService } from './gateway/passkey.js';
import { WsHub } from './gateway/ws-hub.js';
import { WsTicketStore } from './gateway/ws-tickets.js';
import { UploadService } from './media/uploads.js';
import { createUploadsGcJob } from './media/uploads-gc-job.js';
import { BackupService } from './memory/backup.js';
import { createBackupWatchdogJob } from './memory/backup-watchdog-job.js';
import { AgentDatabase } from './memory/db.js';
import { createNightlyDreamingJob } from './memory/dreaming-job.js';
import { VaultManager } from './memory/vault.js';
import { createEtckeeperApprovalExecutor } from './ops/etckeeper-approval-executor.js';
import { createOpsHealthCheckJob } from './ops/health-check-job.js';
import { createOpsMetricsBroadcastJob, OPS_WS_TOPIC } from './ops/metrics-broadcast-job.js';
import { createDeliverFileTool } from './ops/deliver-file-tool.js';
import { createOpsTools } from './ops/ops-tools.js';
import { createReadOnlyFsTools } from './ops/read-only-fs-tools.js';
import { createOpsSkillsCatalogHook } from './ops/ops-turn-hooks.js';
import { createScheduledTaskTools } from './ops/scheduled-task-tools.js';
import { seedSkillsFromDir } from './ops/seed-skills.js';
import { createShellApprovalExecutor } from './ops/shell-approval-executor.js';
import { createOpsWebTools } from './ops/web-tools.js';
import { PetPersonaService } from './persona/pet.js';
import { formatPetProfile, type PetProfile } from './persona/pet-profile.js';
import { SkillRegistry } from './persona/skills.js';
import { pauseLegacyPetSkills, seedPetSkills } from './persona/seed-pet-skills.js';
import { PET_IDENTITY_PATH } from './memory/persona-identity.js';
import { createBaseTools } from './runtime/base-tools.js';
import { RuntimeEngine } from './runtime/engine.js';
import { HeartbeatScheduler } from './runtime/heartbeat.js';
import { createHeartbeatChecklistJob } from './runtime/heartbeat-checklist-job.js';
import { HeartbeatAlerts } from './runtime/heartbeat-alerts.js';
import { OpsPetBridgeService } from './runtime/ops-pet-bridge.js';
import { ScheduledTaskRunner } from './runtime/scheduled-tasks.js';
import { createScheduledTasksJob } from './runtime/scheduled-tasks-job.js';
import { createSocialApprovalExecutor } from './social/social-approval-executor.js';
import { AccountStore } from './tenants/accounts.js';
import { migrateOwnerLayout, OWNER_ID, tenantConfig } from './tenants/layout.js';
import { createPetRuntime, type PetRuntime } from './tenants/pet-runtime.js';
import { TokenQuota } from './tenants/quota.js';
import { makeId } from './utils/id.js';

export interface BrainRuntimeContext extends BrainAppDeps {
  app: ReturnType<typeof createBrainApp>;
  heartbeat: HeartbeatScheduler;
  findTenant(id: string): PetRuntime | undefined;
  startJobs(): void;
  close(): void;
}

export function bootstrapBrain(
  overrides: Partial<BrainConfig> = {},
  customHand?: HandClientLike
): BrainRuntimeContext {
  const rootConfig = loadConfig(overrides);
  const config = migrateOwnerLayout(rootConfig);
  const db = new AgentDatabase(config.dbPath);
  const accounts = new AccountStore(db);
  accounts.removeMissingAccounts((id) => fs.existsSync(tenantConfig(rootConfig, id).dataDir));
  const vault = new VaultManager(config.memoriesDir, config.skillsDir, config.mediaTmpDir, {
    opsSkillsDir: config.opsSkillsDir,
    petSkillsDir: config.petSkillsDir,
  });
  vault.ensureInitialized();
  seedSkillsFromDir(config.seedSkillsDir, config.opsSkillsDir);
  const { main } = db.ensureDefaultSessions();
  const primarySession = db.getSession('sess_main');
  backfillMissingPetDraftReviews({ db, vault });

  const skills = new SkillRegistry(config.skillsDir, {
    opsSkillsDir: config.opsSkillsDir,
    petSkillsDir: config.petSkillsDir,
  });
  seedPetSkills(config.petSkillsDir, true);
  pauseLegacyPetSkills(skills);
  const wsHub = new WsHub();
  const quota = new TokenQuota(db, OWNER_ID);
  const llm = new LlmRouter(db, config, quota);
  const notify = new NotifyAdapter(config);
  const social = new SocialAdapter(config);
  const web = new WebAdapter(config, {
    resolveSearchConfig: () => {
      const saved = db.getAppSetting<{
        provider?: string;
        base_url?: string | null;
        env_key_name?: string | null;
      }>('web_search_provider');
      if (!saved?.value) return null;
      const envKeyName = saved.value.env_key_name?.trim();
      const apiKey =
        envKeyName && process.env[envKeyName]?.trim()
          ? process.env[envKeyName]!.trim()
          : undefined;
      return {
        ...(saved.value.provider ? { provider: saved.value.provider } : {}),
        ...(saved.value.base_url !== undefined ? { baseUrl: saved.value.base_url } : {}),
        ...(apiKey !== undefined ? { apiKey } : {}),
      };
    },
  });
  const hand = customHand ?? new HandClient(config, db, wsHub);
  const approvals = new ApprovalService(db, wsHub, notify);
  approvals.registerExecutor(createEtckeeperApprovalExecutor(hand, config.handHmacSecret));
  approvals.registerExecutor(createShellApprovalExecutor(hand, config.handHmacSecret));
  approvals.registerExecutor(createSocialApprovalExecutor(social, db));
  const petCapabilityPort = new PetCapabilityAdapter(db, vault, approvals, wsHub);
  const pet = new PetPersonaService(petCapabilityPort, skills, llm, () => {
    const profile = db.getAppSetting<PetProfile>('pet_profile')?.value;
    const identity = vault.readMemory(PET_IDENTITY_PATH, { petMode: true });
    return profile ? `${identity}\n\n${formatPetProfile(profile)}` : identity;
  });
  const opsPetBridge = new OpsPetBridgeService(db, vault, llm);
  const scheduledTasks = new ScheduledTaskRunner({
    db,
    llm,
    notify,
    quota,
    scheduledTaskMaxSteps: config.scheduledTaskMaxSteps,
  });
  const uploads = new UploadService(config, db);
  const runtime = new RuntimeEngine(db, vault, llm, hand, approvals, notify, wsHub, {
    mainMaxSteps: config.mainMaxSteps,
    subagentMaxSteps: config.subagentMaxSteps,
    softLimitAutoContinuations: config.softLimitAutoContinuations,
    dreamingSummaryMaxChars: config.dreamingSummaryMaxChars,
    handHmacSecret: config.handHmacSecret,
    uploads,
  });
  runtime.registerTools([
    ...createBaseTools({ db, vault, llm, enableDailySanitizeFeed: true }),
    ...createOpsTools({ hand, approvals, opsPetBridge }),
    ...createReadOnlyFsTools({ allowedDirs: config.readFileAllowedDirs }),
    ...createOpsWebTools({ web }),
    ...createScheduledTaskTools({ scheduledTasks }),
    createDeliverFileTool({ db, uploads, outboxDir: config.outboxDir }),
  ]);
  runtime.registerTurnHook({
    id: 'pet.companion',
    buildSystemPrompt: ({ task, sessionSummary }) =>
      task.mode === 'pet_social' ? pet.buildCompanionSystemPrompt(sessionSummary) : null,
  });
  runtime.registerTurnHook(createOpsSkillsCatalogHook(config.opsSkillsDir));
  const behavioralSkillFiles = new Set([
    'ops-actions-and-voice.md',
    'ops-memory-management.md',
    'ops-user-facing-language.md',
  ]);
  runtime.registerTurnHook({
    id: 'ops.behavioral_skills',
    appendSystemPrompt: ({ task }) => task.mode === 'pet_social' ? null :
      skills.getEnabledSkillsForPersona('ops')
        .filter(({ file_name }) => behavioralSkillFiles.has(file_name))
        .map(({ body }) => body).join('\n\n'),
  });
  const passkey = new PasskeyService(db, { allowedOrigins: buildAllowedOriginSet(config) });
  const wsTickets = new WsTicketStore();
  const backup = new BackupService(config, db, vault, notify);
  const heartbeat = new HeartbeatScheduler(db, runtime);
  const heartbeatAlerts = new HeartbeatAlerts(
    db,
    primarySession?.kind === 'main' ? primarySession.id : main.id,
    (sessionId) => wsHub.broadcast({
      type: 'chat.system_notice',
      payload: { session_id: sessionId },
    })
  );
  heartbeat.registerJob(createOpsMetricsBroadcastJob({ hand, wsHub }));
  heartbeat.registerJob(
    createOpsHealthCheckJob({
      hand,
      alerts: heartbeatAlerts,
      intervalMs: config.heartbeatIntervalMs,
    })
  );
  heartbeat.registerJob(
    createNightlyDreamingJob({
      dreamHourLocal: config.dreamHourLocal,
      db,
      vault,
      llm,
      backup,
      onErrorAlert: (errMsg) => {
        void notify.send({
          title: '[Dreaming 告警] 夜间记忆整理与备份异常',
          message: errMsg,
          priority: 4,
          tags: ['warning'],
          clickPath: '/ops',
        });
      },
    })
  );
  heartbeat.registerJob(createBackupWatchdogJob(backup));
  heartbeat.registerJob(createHeartbeatChecklistJob({ alerts: heartbeatAlerts, vault }));
  heartbeat.registerJob(createScheduledTasksJob(scheduledTasks));
  heartbeat.registerJob(createUploadsGcJob(uploads));

  const deps: BrainAppDeps = {
    userId: OWNER_ID,
    config,
    db,
    vault,
    skills,
    llm,
    hand,
    notify,
    social,
    web,
    approvals,
    pet,
    opsPetBridge,
    scheduledTasks,
    runtime,
    passkey,
    wsTickets,
    wsHub,
    backup,
    uploads,
    quota,
  };
  const owner = { ...deps, heartbeat };
  const pets = new Map<string, PetRuntime>();
  let jobsStarted = false;
  const findTenant = (id: string): PetRuntime | undefined => {
    if (id === OWNER_ID) return owner;
    const paths = tenantConfig(rootConfig, id);
    if (!fs.statSync(paths.dbPath, { throwIfNoEntry: false })?.isFile()) return undefined;
    const existing = pets.get(id);
    if (existing) return existing;
    const petRuntime = createPetRuntime(id, paths, db);
    pets.set(id, petRuntime);
    if (jobsStarted) petRuntime.heartbeat.start();
    return petRuntime;
  };
  const provision = (id: string) => {
    const paths = tenantConfig(rootConfig, id);
    fs.mkdirSync(paths.dataDir, { mode: 0o700 });
    try {
      createPetRuntime(id, paths, db).db.close();
    } catch (error) {
      fs.rmSync(paths.dataDir, { recursive: true, force: true });
      throw error;
    }
  };
  const app = createBrainApp(owner, accounts, findTenant, provision);

  return {
    ...owner, app, findTenant,
    startJobs() {
      if (jobsStarted) return;
      for (const { id } of accounts.list()) findTenant(id);
      jobsStarted = true;
      heartbeat.start();
      for (const petRuntime of pets.values()) petRuntime.heartbeat.start();
    },
    close() {
      heartbeat.stop();
      for (const petRuntime of pets.values()) {
        petRuntime.heartbeat.stop();
        petRuntime.db.close();
      }
      pets.clear();
      db.close();
    },
  };
}

export function attachWebSocketServer(
  server: http.Server,
  ctx: BrainRuntimeContext
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  const allowedOrigins = buildAllowedOriginSet(ctx.config);

  server.on('upgrade', (req, socket, head) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (reqUrl.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    if (reqUrl.searchParams.has('user_id')) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    // Enforce strict Origin allowlist to prevent Cross-Site WebSocket Hijacking
    const originHeader = req.headers.origin;
    if (originHeader && !allowedOrigins.has(originHeader)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    // Never accept long-lived session/master tokens in URL query strings (leaks into proxy logs).
    if (reqUrl.searchParams.has('token')) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const ticketQuery = reqUrl.searchParams.get('ticket')?.trim() || undefined;
    const authHeader = req.headers.authorization;
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;
    const cookieHeader = req.headers.cookie ?? '';
    const cookieMatch = cookieHeader.match(/(?:^|;\s*)agent_session=([^;]+)/);
    const cookieToken = cookieMatch?.[1]?.trim();

    let principal: Principal | null = null;
    if (ticketQuery) {
      const consumed = ctx.wsTickets.consume(ticketQuery);
      if (
        consumed &&
        (consumed.sessionId === null || ctx.db.isAuthSessionActive(consumed.sessionId, consumed.userId))
      ) {
        principal = consumed;
      }
    } else {
      for (const candidate of [bearer, cookieToken]) {
        principal = resolvePrincipal(candidate, ctx.config.masterToken, ctx.db);
        if (principal) break;
      }
    }
    const tenant = principal && ctx.findTenant(principal.userId);
    if (!principal || !tenant) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const { userId, sessionId } = principal;
    const hub = tenant.wsHub;
    wss.handleUpgrade(req, socket, head, (ws) => {
      const clientId = makeId('ws');
      const stillAuthorized = () => {
        if (sessionId === null) return userId === OWNER_ID;
        if (ctx.db.isAuthSessionActive(sessionId, userId)) return true;
        ws.close(1008, 'Session expired or revoked');
        return false;
      };
      hub.addClient({
        id: clientId,
        send: (data) => {
          if (ws.readyState === ws.OPEN && stillAuthorized()) ws.send(data);
        },
        close: () => ws.close(),
      });

      ws.on('message', (raw) => {
        if (!stillAuthorized()) return;
        try {
          const parsed = WsClientMessageSchema.safeParse(JSON.parse(raw.toString('utf8')));
          if (!parsed.success) return;
          if (parsed.data.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong', payload: { ts: Date.now() } }));
          } else if (parsed.data.type === 'subscribe_ops' && userId === OWNER_ID) {
            if (parsed.data.enabled) hub.subscribe(clientId, OPS_WS_TOPIC);
            else hub.unsubscribe(clientId, OPS_WS_TOPIC);
          }
        } catch {
          // ignore malformed frames
        }
      });

      ws.on('close', () => hub.removeClient(clientId));
      wss.emit('connection', ws, req);
    });
  });

  return wss;
}

export function startBrainServer(overrides: Partial<BrainConfig> = {}) {
  const ctx = bootstrapBrain(overrides);
  ctx.startJobs();
  const server = serve(
    {
      fetch: ctx.app.fetch,
      hostname: ctx.config.host,
      port: ctx.config.port,
    },
    (info) => {
      console.log(
        `[agent-brain] listening on http://${ctx.config.host}:${info.port} (dataDir=${ctx.config.dataDir}, mainMaxSteps=${ctx.config.mainMaxSteps}, subagentMaxSteps=${ctx.config.subagentMaxSteps}, handHmacFp=${hmacSecretFingerprint(ctx.config.handHmacSecret)})`
      );
    }
  ) as unknown as http.Server;

  const wss = attachWebSocketServer(server, ctx);
  const shutdown = () => {
    for (const client of wss.clients) client.terminate();
    wss.close();
    server.close();
    ctx.close();
  };

  return { ctx, server, wss, shutdown };
}

// Only start automatically when invoked directly as entrypoint
const isMain =
  process.argv[1] &&
  (process.argv[1].endsWith('index.ts') || process.argv[1].endsWith('index.js'));

if (isMain) {
  const { shutdown } = startBrainServer();
  process.on('SIGINT', () => {
    shutdown();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    shutdown();
    process.exit(0);
  });
}
