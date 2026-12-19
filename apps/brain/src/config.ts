import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UPLOAD_MAX_TOTAL_BYTES } from '@my-agent/shared';

export const DEFAULT_READ_FILE_ALLOWED_DIRS = [
  '/opt/my-agent',
  '/etc/caddy',
  '/etc/systemd/system',
];

export interface BrainConfig {
  port: number;
  host: string;
  isProduction: boolean;
  dataDir: string;
  dbPath: string;
  memoriesDir: string;
  skillsDir: string;
  opsSkillsDir: string;
  petSkillsDir: string;
  seedSkillsDir: string;
  mediaTmpDir: string;
  uploadsDir: string;
  outboxDir: string;
  uploadMaxTotalBytes: number;
  backupDir: string;
  backupGitRemote: string | null;
  backupGitBranch: string;
  backupPassphrase: string | null;
  brainEnvPath: string;
  handSocketPath: string;
  handTcpAddr: string | null;
  masterToken: string;
  handHmacSecret: string;
  ntfyUrl: string | null;
  ntfyTopic: string | null;
  ntfyToken: string | null;
  publicBaseUrl: string;
  corsAllowedOrigins: string[];
  douyinCliBin: string;
  heartbeatIntervalMs: number;
  dreamHourLocal: number;
  dreamingSummaryMaxChars: number;
  mainMaxSteps: number;
  subagentMaxSteps: number;
  scheduledTaskMaxSteps: number;
  softLimitAutoContinuations: number;
  llmStepTimeoutMs: number;
  webSearchProvider: string;
  webSearchApiKey: string | null;
  webSearchBaseUrl: string | null;
  webFetchTimeoutMs: number;
  webFetchMaxBytes: number;
  webFetchMaxChars: number;
  readFileAllowedDirs: string[];
  uiDistDir: string | null;
}

function normalizeSecretValue(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseStepLimit(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(200, Math.floor(n));
}

function parsePositiveMs(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1000) return fallback;
  return Math.min(600_000, Math.floor(n));
}

function parseBoundedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min) return fallback;
  return Math.min(max, Math.floor(n));
}

function resolveDefaultSeedSkillsDir(): string {
  const envDir = process.env.SEED_SKILLS_DIR?.trim();
  if (envDir) return envDir;

  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(moduleDir, '../../../seeds/skills'),
    path.resolve(process.cwd(), 'seeds/skills'),
    path.resolve(process.cwd(), '../../seeds/skills'),
    '/opt/my-agent/seeds/skills',
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
        return candidate;
      }
    } catch {
      // ignore probe errors
    }
  }
  return candidates[0]!;
}

export function loadEnvFile(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

export function upsertEnvFileKey(filePath: string, key: string, value: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const lines = fs.existsSync(filePath)
    ? fs.readFileSync(filePath, 'utf8').split(/\r?\n/)
    : [];

  const sanitizedVal = value.replace(/\r?\n/g, '');
  let found = false;
  const updated = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('#') && trimmed.startsWith(`${key}=`)) {
      found = true;
      return `${key}=${JSON.stringify(sanitizedVal)}`;
    }
    return line;
  });
  if (!found) {
    updated.push(`${key}=${JSON.stringify(sanitizedVal)}`);
  }

  fs.writeFileSync(filePath, `${updated.filter((l, i, arr) => i < arr.length - 1 || l !== '').join('\n')}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  process.env[key] = sanitizedVal;
}

export function loadConfig(overrides: Partial<BrainConfig> = {}): BrainConfig {
  const defaultDataDir =
    process.env.AGENT_DATA_DIR ||
    (process.platform === 'linux' && fs.existsSync('/var/lib/my-agent')
      ? '/var/lib/my-agent'
      : path.resolve(process.cwd(), '.agent-data'));

  const brainEnvPath =
    overrides.brainEnvPath ||
    process.env.BRAIN_ENV_PATH ||
    (process.platform === 'linux' && fs.existsSync('/etc/my-agent/brain.env')
      ? '/etc/my-agent/brain.env'
      : path.join(defaultDataDir, 'brain.env'));

  loadEnvFile(brainEnvPath);

  const dataDir = overrides.dataDir || defaultDataDir;
  const handTcpEnv = process.env.HAND_TCP_ADDR;
  const handTcpAddr =
    overrides.handTcpAddr !== undefined
      ? overrides.handTcpAddr
      : handTcpEnv !== undefined
        ? handTcpEnv || null
        : process.platform === 'win32'
          ? '127.0.0.1:18791'
          : null;

  const isProduction = overrides.isProduction ?? process.env.NODE_ENV === 'production';
  const publicBaseUrl =
    overrides.publicBaseUrl ?? (process.env.PUBLIC_BASE_URL || 'http://localhost:5173');

  const envOrigins = (process.env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const defaultOrigins = new Set<string>();
  try {
    defaultOrigins.add(new URL(publicBaseUrl).origin);
  } catch {
    // ignore malformed URL
  }
  for (const o of envOrigins) {
    try {
      const origin = new URL(o).origin;
      defaultOrigins.add(origin !== 'null' ? origin : o);
    } catch {
      defaultOrigins.add(o);
    }
  }
  // Capacitor Android WebView uses https://localhost (configured in capacitor.config.ts)
  if (process.env.ALLOW_CAPACITOR_ORIGINS !== 'false') {
    defaultOrigins.add('https://localhost');
    defaultOrigins.add('capacitor://localhost');
  }
  if (!isProduction) {
    defaultOrigins.add('http://localhost:5173');
    defaultOrigins.add('http://127.0.0.1:5173');
    defaultOrigins.add('http://localhost:8787');
    defaultOrigins.add('http://127.0.0.1:8787');
  }

  const envReadFileDirs = (process.env.READ_FILE_ALLOWED_DIRS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const masterToken = normalizeSecretValue(
    overrides.masterToken ?? (process.env.MASTER_TOKEN || 'dev-master-token')
  );
  if (masterToken.length < 32) {
    console.warn('[config] MASTER_TOKEN is shorter than 32 characters.');
  }

  return {
    port: overrides.port ?? Number(process.env.PORT || 8787),
    host: overrides.host ?? (process.env.HOST || '127.0.0.1'),
    isProduction,
    dataDir,
    dbPath: overrides.dbPath ?? (process.env.AGENT_DB_PATH || path.join(dataDir, 'agent.db')),
    memoriesDir: overrides.memoriesDir ?? path.join(dataDir, 'memories'),
    skillsDir: overrides.skillsDir ?? path.join(dataDir, 'skills'),
    opsSkillsDir:
      overrides.opsSkillsDir ??
      (process.env.OPS_SKILLS_DIR?.trim() ||
        path.join(overrides.skillsDir ?? path.join(dataDir, 'skills'), 'ops')),
    petSkillsDir:
      overrides.petSkillsDir ??
      (process.env.PET_SKILLS_DIR?.trim() ||
        path.join(overrides.skillsDir ?? path.join(dataDir, 'skills'), 'pet')),
    seedSkillsDir: overrides.seedSkillsDir ?? resolveDefaultSeedSkillsDir(),
    mediaTmpDir: overrides.mediaTmpDir ?? path.join(dataDir, 'media_tmp'),
    uploadsDir:
      overrides.uploadsDir ?? (process.env.UPLOADS_DIR || path.join(dataDir, 'uploads')),
    outboxDir:
      overrides.outboxDir ?? (process.env.OUTBOX_DIR || path.join(dataDir, 'outbox')),
    uploadMaxTotalBytes:
      overrides.uploadMaxTotalBytes ??
      (Number.isFinite(Number(process.env.UPLOAD_MAX_TOTAL_BYTES)) &&
      Number(process.env.UPLOAD_MAX_TOTAL_BYTES) > 0
        ? Math.floor(Number(process.env.UPLOAD_MAX_TOTAL_BYTES))
        : UPLOAD_MAX_TOTAL_BYTES),
    backupDir:
      overrides.backupDir ?? (process.env.BACKUP_DIR || path.join(dataDir, 'backups')),
    backupGitRemote:
      overrides.backupGitRemote !== undefined
        ? overrides.backupGitRemote
        : process.env.BACKUP_GIT_REMOTE?.trim() || null,
    backupGitBranch:
      overrides.backupGitBranch ?? (process.env.BACKUP_GIT_BRANCH?.trim() || 'main'),
    backupPassphrase:
      overrides.backupPassphrase !== undefined
        ? overrides.backupPassphrase
        : process.env.BACKUP_PASSPHRASE?.trim() || null,
    brainEnvPath,
    handSocketPath:
      overrides.handSocketPath ??
      (process.env.HAND_SOCKET_PATH ||
        (process.platform === 'win32'
          ? '\\\\.\\pipe\\my-agent-hand'
          : '/run/my-agent/hand.sock')),
    handTcpAddr,
    masterToken,
    handHmacSecret: normalizeSecretValue(
      overrides.handHmacSecret ??
        (process.env.HAND_HMAC_SECRET || 'dev-hand-hmac-secret-change-me')
    ),
    ntfyUrl: overrides.ntfyUrl ?? (process.env.NTFY_URL || null),
    ntfyTopic: overrides.ntfyTopic ?? (process.env.NTFY_TOPIC || null),
    ntfyToken: overrides.ntfyToken ?? (process.env.NTFY_TOKEN || null),
    publicBaseUrl,
    corsAllowedOrigins: overrides.corsAllowedOrigins ?? Array.from(defaultOrigins),
    douyinCliBin:
      overrides.douyinCliBin ?? (process.env.DOUYIN_CLI_BIN || 'douyin-cli'),
    heartbeatIntervalMs:
      overrides.heartbeatIntervalMs ??
      Number(process.env.HEARTBEAT_INTERVAL_MS || 60_000),
    dreamHourLocal:
      overrides.dreamHourLocal ?? Number(process.env.DREAM_HOUR_LOCAL || 3),
    dreamingSummaryMaxChars:
      overrides.dreamingSummaryMaxChars ??
      parseBoundedInt(process.env.DREAMING_SUMMARY_MAX_CHARS, 600, 0, 2_000),
    mainMaxSteps:
      overrides.mainMaxSteps ??
      parseStepLimit(process.env.MAIN_MAX_TURNS ?? process.env.MAIN_MAX_STEPS, 60),
    subagentMaxSteps:
      overrides.subagentMaxSteps ??
      parseStepLimit(process.env.SUBAGENT_MAX_TURNS ?? process.env.SUBAGENT_MAX_STEPS, 50),
    scheduledTaskMaxSteps:
      overrides.scheduledTaskMaxSteps ??
      parseBoundedInt(
        process.env.SCHEDULED_TASK_MAX_TURNS ?? process.env.SCHEDULED_TASK_MAX_STEPS,
        30,
        1,
        200
      ),
    softLimitAutoContinuations:
      overrides.softLimitAutoContinuations ??
      parseBoundedInt(process.env.SOFT_LIMIT_AUTO_CONTINUATIONS, 2, 0, 5),
    llmStepTimeoutMs:
      overrides.llmStepTimeoutMs ?? parsePositiveMs(process.env.LLM_STEP_TIMEOUT_MS, 45_000),
    webSearchProvider:
      overrides.webSearchProvider ??
      (process.env.WEB_SEARCH_PROVIDER?.trim().toLowerCase() || 'duckduckgo'),
    webSearchApiKey:
      overrides.webSearchApiKey !== undefined
        ? overrides.webSearchApiKey
        : normalizeSecretValue(
            process.env.WEB_SEARCH_API_KEY ||
              process.env.BRAVE_SEARCH_API_KEY ||
              process.env.TAVILY_API_KEY ||
              ''
          ) || null,
    webSearchBaseUrl:
      overrides.webSearchBaseUrl !== undefined
        ? overrides.webSearchBaseUrl
        : (process.env.WEB_SEARCH_BASE_URL || process.env.SEARXNG_BASE_URL || '').trim() || null,
    webFetchTimeoutMs:
      overrides.webFetchTimeoutMs ??
      parseBoundedInt(process.env.WEB_FETCH_TIMEOUT_MS, 12_000, 1_000, 30_000),
    webFetchMaxBytes:
      overrides.webFetchMaxBytes ??
      parseBoundedInt(process.env.WEB_FETCH_MAX_BYTES, 1_048_576, 16_384, 5_242_880),
    webFetchMaxChars:
      overrides.webFetchMaxChars ??
      parseBoundedInt(process.env.WEB_FETCH_MAX_CHARS, 16_000, 500, 32_000),
    readFileAllowedDirs:
      overrides.readFileAllowedDirs ??
      (envReadFileDirs.length > 0 ? envReadFileDirs : [...DEFAULT_READ_FILE_ALLOWED_DIRS]),
    uiDistDir: overrides.uiDistDir ?? (process.env.UI_DIST_DIR || null),
  };
}
