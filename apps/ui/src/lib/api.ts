import type {
  ApiResponse,
  ApprovalDecision,
  ApprovalDto,
  ApprovalStatus,
  Attachment,
  BackupManifest,
  BackupStatusDto,
  EtckeeperCommit,
  LlmProtocol,
  LlmProviderPublicDto,
  LlmRole,
  LlmRoleRouteDto,
  MemoryProseSnapshotDto,
  MessageDto,
  OpsAuditLogDto,
  OpsDailyNoteResultDto,
  OpsScheduledTaskCreate,
  OpsScheduledTaskUpdate,
  PetDraftReviewDto,
  PetDraftReviewStatus,
  PetScheduledTaskCreate,
  PetScheduledTaskUpdate,
  PetSnippetDto,
  ScheduledTaskDto,
  ScheduledTaskPersona,
  SessionDto,
  SessionKind,
  SkillMeta,
  SocialPlatform,
  SocialPostDto,
  SysMetricsData,
  TaskDto,
  UiAppearanceSettingsDto,
  UploadDto,
  UploadPurpose,
  VaultFileEntry,
  VisionMode,
} from '@my-agent/shared';
import { isPetSocialApproval } from './approvalSummary.ts';
import {
  type AccountQuota,
  type AccountRole,
  ApiError,
  type ManagedUser,
  type PetProfile,
  type PetTemplate,
} from './tenant.ts';

export interface PasskeyCredentialMeta {
  credential_id: string;
  label: string;
  sign_count: number;
  transports: string[];
  created_at: number;
  last_used_at: number | null;
}

export interface AuthSessionMeta {
  id: string;
  label: string;
  auth_method: 'master_token' | 'passkey' | 'password';
  created_at: number;
  last_used_at: number;
  expires_at: number;
  is_current: boolean;
}

export interface SocialAdapterStatusDto {
  x: { mode: 'oauth2' | 'oauth1' | 'simulated'; configured: boolean; can_read_mentions: boolean };
  douyin: { mode: 'cli' | 'simulated'; configured: boolean; cli_bin: string; busy: boolean };
}

const TOKEN_STORAGE_KEY = 'my_agent_session_token';
const BASE_URL_STORAGE_KEY = 'my_agent_base_url';
const DEVICE_STORAGE_KEY = 'my_agent_device_id';
const sessionEvents = new EventTarget();
const publicAuthPaths = new Set([
  '/api/auth/login', '/api/auth/register', '/api/auth/user/login', '/api/auth/logout',
  '/api/auth/passkey/status', '/api/auth/passkey/login/options', '/api/auth/passkey/login/verify',
]);
const deviceLoginPaths = new Set([
  '/api/auth/login', '/api/auth/register', '/api/auth/user/login', '/api/auth/passkey/login/verify',
]);

function getDeviceId(): string {
  const saved = localStorage.getItem(DEVICE_STORAGE_KEY);
  if (saved && /^[a-f0-9]{32}$/.test(saved)) return saved;
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)),
    (byte) => byte.toString(16).padStart(2, '0')).join('');
  localStorage.setItem(DEVICE_STORAGE_KEY, id);
  return id;
}

export function subscribeSessionExpiry(listener: () => void): () => void {
  sessionEvents.addEventListener('expired', listener);
  return () => sessionEvents.removeEventListener('expired', listener);
}

export function isConnectionStorageKey(key: string | null): boolean {
  return key === null || key === TOKEN_STORAGE_KEY || key === BASE_URL_STORAGE_KEY;
}

function expireSession(token: string, base: string): void {
  if (token && token === getStoredToken() && base === getStoredBaseUrl()) {
    setStoredToken('');
    sessionEvents.dispatchEvent(new Event('expired'));
  }
}

export function getStoredToken(): string {
  return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
}

export function setStoredToken(token: string): void {
  if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
  else localStorage.removeItem(TOKEN_STORAGE_KEY);
}

export function getStoredBaseUrl(): string {
  return localStorage.getItem(BASE_URL_STORAGE_KEY) || '';
}

export function setStoredBaseUrl(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  if (clean) localStorage.setItem(BASE_URL_STORAGE_KEY, clean);
  else localStorage.removeItem(BASE_URL_STORAGE_KEY);
}

export function buildApiUrl(path: string): string {
  const base = getStoredBaseUrl();
  return base ? `${base}${path}` : path;
}

export function buildWsUrl(): string {
  const token = getStoredToken();
  const base = getStoredBaseUrl();
  if (base) {
    const wsBase = base.replace(/^http/i, 'ws');
    return `${wsBase}/ws?token=${encodeURIComponent(token)}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
}

async function requestResponse<T, Meta extends object = object>(
  path: string, init: RequestInit = {}
) {
  const token = getStoredToken();
  const base = getStoredBaseUrl();
  const headers = new Headers(init.headers);
  if (deviceLoginPaths.has(path)) headers.set('X-Agent-Device', getDeviceId());
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const resp = await fetch(buildApiUrl(path), {
    ...init,
    headers,
    credentials: 'include',
  });

  const json = (await resp.json().catch(() => null)) as (ApiResponse<T> & Meta) | null;
  if (!resp.ok || !json || !json.ok) {
    if (resp.status === 401 && !init.signal?.aborted && !publicAuthPaths.has(path)) expireSession(token, base);
    const msg =
      json && !json.ok ? `${json.error.code}: ${json.error.message}` : `HTTP ${resp.status}`;
    throw new ApiError(resp.status, json && !json.ok ? json.error.code : undefined, msg);
  }
  return json;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  return (await requestResponse<T>(path, init)).data;
}

async function getOpsPetDraftPage(status?: PetDraftReviewStatus, limit?: number) {
  const query = new URLSearchParams();
  if (status) query.set('status', status);
  if (limit !== undefined) query.set('limit', String(limit));
  const qs = query.size ? `?${query}` : '';
  const response = await requestResponse<PetDraftReviewDto[], { total: number; pending_total: number }>(
    `/api/ops/pet-drafts${qs}`
  );
  return {
    drafts: response.data,
    totalCount: response.total,
    pendingDraftCount: response.pending_total,
  };
}

async function passwordAuth(path: string, credentials: { username: string; password: string; invite_code?: string }) {
  const data = await request<{ session_token: string; session_id: string }>(path, {
    method: 'POST',
    body: JSON.stringify(credentials),
  });
  setStoredToken(data.session_token);
  return data;
}

export const api = {
  async getPersonaPortrait(persona: 'ops' | 'pet', signal: AbortSignal): Promise<Blob | null> {
    const token = getStoredToken();
    const response = await fetch(buildApiUrl(`/api/vault/portrait/${persona}`), {
      signal,
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    return response.ok ? response.blob() : null;
  },

  async login(token: string): Promise<{ session_token: string }> {
    const data = await request<{ session_token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
    setStoredToken(data.session_token);
    return data;
  },

  async logout(): Promise<void> {
    const token = getStoredToken();
    const base = getStoredBaseUrl();
    await request('/api/auth/logout', { method: 'POST' }).catch(() => {});
    if (token === getStoredToken() && base === getStoredBaseUrl()) setStoredToken('');
  },

  me(signal?: AbortSignal): Promise<{ authenticated: boolean; session_id: string | null; role: AccountRole }> {
    return request('/api/auth/me', { signal });
  },

  register(credentials: { username: string; password: string; invite_code: string }) {
    return passwordAuth('/api/auth/register', credentials);
  },

  loginUser(credentials: { username: string; password: string }) {
    return passwordAuth('/api/auth/user/login', credentials);
  },

  getPetTemplates(): Promise<PetTemplate[]> {
    return request('/api/pet/templates');
  },

  getPetProfile(): Promise<PetProfile & { configured: boolean }> {
    return request('/api/pet/profile');
  },

  savePetProfile(profile: PetProfile): Promise<PetProfile> {
    return request('/api/pet/profile', { method: 'PUT', body: JSON.stringify(profile) });
  },

  getAccountQuota(): Promise<AccountQuota> {
    return request('/api/account/quota');
  },

  createInvite(): Promise<{ code: string; expires_at: number | null }> {
    return request('/api/admin/invites', { method: 'POST' });
  },

  listUsers(): Promise<ManagedUser[]> {
    return request('/api/admin/users');
  },

  updateUserQuota(username: string, limit: number): Promise<AccountQuota> {
    return request(`/api/admin/users/${encodeURIComponent(username)}/quota`, {
      method: 'PUT', body: JSON.stringify({ monthly_token_limit: limit }),
    });
  },

  listAuthSessions(): Promise<AuthSessionMeta[]> {
    return request('/api/auth/sessions');
  },

  revokeAuthSession(id: string): Promise<{ revoked: boolean }> {
    return request(`/api/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  passkeyStatus(): Promise<{ enabled: boolean; count: number }> {
    return request('/api/auth/passkey/status');
  },

  passkeyLoginOptions(): Promise<{
    challenge: string;
    rpId: string;
    timeout: number;
    userVerification: UserVerificationRequirement;
    allowCredentials: Array<{ id: string; type: 'public-key'; transports?: string[] }>;
  }> {
    return request('/api/auth/passkey/login/options', { method: 'POST' });
  },

  async passkeyLoginVerify(body: {
    credentialId: string;
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
  }): Promise<{ session_token: string; credential_id: string }> {
    const data = await request<{ session_token: string; credential_id: string }>(
      '/api/auth/passkey/login/verify',
      { method: 'POST', body: JSON.stringify(body) }
    );
    setStoredToken(data.session_token);
    return data;
  },

  listPasskeys(): Promise<PasskeyCredentialMeta[]> {
    return request('/api/auth/passkey/credentials');
  },

  passkeyRegisterOptions(): Promise<{
    challenge: string;
    rp: { name: string; id: string };
    user: { id: string; name: string; displayName: string };
    pubKeyCredParams: Array<{ type: 'public-key'; alg: number }>;
    timeout: number;
    attestation: AttestationConveyancePreference;
    authenticatorSelection: AuthenticatorSelectionCriteria;
    excludeCredentials: Array<{ id: string; type: 'public-key' }>;
  }> {
    return request('/api/auth/passkey/register/options', { method: 'POST' });
  },

  passkeyRegisterVerify(body: {
    credentialId: string;
    label: string;
    clientDataJSON: string;
    publicKeySpki: string;
    transports?: string[];
  }): Promise<{ credential_id: string; label: string }> {
    return request('/api/auth/passkey/register/verify', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  deletePasskey(id: string): Promise<{ deleted: boolean }> {
    return request(`/api/auth/passkey/credentials/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  listSessions(): Promise<SessionDto[]> {
    return request('/api/chat/sessions');
  },

  createSession(kind: SessionKind, title?: string): Promise<SessionDto> {
    return request('/api/chat/sessions', {
      method: 'POST',
      body: JSON.stringify({ kind, title }),
    });
  },

  getSessionMessages(
    sessionId: string,
    limit = 30,
    beforeId?: string
  ): Promise<{
    session: SessionDto;
    messages: MessageDto[];
    tasks: TaskDto[];
    approvals: ApprovalDto[];
  }> {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (beforeId) qs.set('before_id', beforeId);
    return request(`/api/chat/sessions/${encodeURIComponent(sessionId)}/messages?${qs.toString()}`);
  },

  sendMessage(
    sessionId: string,
    content: string,
    attachments: Attachment[] = []
  ): Promise<{ message_id: string; task_id: string }> {
    return request(`/api/chat/sessions/${encodeURIComponent(sessionId)}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content, attachments }),
    });
  },

  uploadFile(
    file: File,
    options: {
      purpose: UploadPurpose;
      sessionId?: string;
      onProgress?: (pct: number) => void;
    }
  ): Promise<UploadDto> {
    return new Promise((resolve, reject) => {
      const qs = new URLSearchParams({
        purpose: options.purpose,
        filename: file.name,
      });
      if (options.sessionId) qs.set('session_id', options.sessionId);

      const xhr = new XMLHttpRequest();
      xhr.open('POST', buildApiUrl(`/api/uploads?${qs.toString()}`), true);
      xhr.withCredentials = true;

      const token = getStoredToken();
      const base = getStoredBaseUrl();
      if (token) {
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      }
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          const pct = Math.min(99, Math.round((ev.loaded / ev.total) * 100));
          options.onProgress?.(pct);
        }
      };

      xhr.onerror = () => {
        reject(new Error('网络中断，文件上传失败'));
      };

      xhr.onabort = () => {
        reject(new Error('上传已取消'));
      };

      xhr.onload = () => {
        if (xhr.status === 401) expireSession(token, base);
        let json: ApiResponse<UploadDto> | null = null;
        try {
          json = JSON.parse(xhr.responseText) as ApiResponse<UploadDto>;
        } catch {
          json = null;
        }
        if (xhr.status >= 200 && xhr.status < 300 && json && json.ok) {
          options.onProgress?.(100);
          resolve(json.data);
          return;
        }
        const msg =
          json && !json.ok
            ? json.error.message || `${json.error.code}`
            : `上传失败（HTTP ${xhr.status}）`;
        reject(new Error(msg));
      };

      xhr.send(file);
    });
  },

  listUploads(purpose?: UploadPurpose, limit = 50): Promise<UploadDto[]> {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (purpose) qs.set('purpose', purpose);
    return request(`/api/uploads?${qs.toString()}`);
  },

  deleteUpload(id: string): Promise<{ deleted: boolean }> {
    return request(`/api/uploads/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  abortTask(taskId: string): Promise<TaskDto> {
    return request(`/api/chat/tasks/${encodeURIComponent(taskId)}/abort`, {
      method: 'POST',
    });
  },

  continueTask(taskId: string, extraTurns = 30): Promise<TaskDto> {
    return request(`/api/chat/tasks/${encodeURIComponent(taskId)}/continue`, {
      method: 'POST',
      body: JSON.stringify({ extra_turns: extraTurns }),
    });
  },

  async listApprovals(status?: ApprovalStatus): Promise<ApprovalDto[]> {
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    const approvals = await request<ApprovalDto[]>(`/api/approvals${qs}`);
    return approvals.filter((item) => !isPetSocialApproval(item));
  },

  async getApproval(id: string): Promise<ApprovalDto> {
    const approval = await request<ApprovalDto>(`/api/approvals/${encodeURIComponent(id)}`);
    if (isPetSocialApproval(approval)) throw new ApiError(404, 'NOT_FOUND', 'Approval not found');
    return approval;
  },

  getMemoryProse(): Promise<MemoryProseSnapshotDto> {
    return request('/api/memory/prose');
  },

  decideApproval(
    id: string,
    body: {
      decision: ApprovalDecision;
      edited_payload?: Record<string, unknown>;
      reason?: string;
    }
  ): Promise<{ approval: ApprovalDto; execution?: Record<string, unknown> }> {
    return request(`/api/approvals/${encodeURIComponent(id)}/decide`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  getMetrics(): Promise<SysMetricsData> {
    return request('/api/ops/metrics');
  },

  listAuditLogs(limit = 50): Promise<OpsAuditLogDto[]> {
    return request(`/api/ops/audit-logs?limit=${limit}`);
  },

  getEtckeeperLog(limit = 15): Promise<EtckeeperCommit[]> {
    return request(`/api/ops/etckeeper/log?limit=${limit}`);
  },

  requestEtckeeperRollback(
    commitHash?: string,
    reason?: string
  ): Promise<{ approval: ApprovalDto }> {
    return request('/api/ops/etckeeper/rollback', {
      method: 'POST',
      body: JSON.stringify({ commit_hash: commitHash || undefined, reason }),
    });
  },

  getBackupStatus(): Promise<BackupStatusDto> {
    return request('/api/ops/backup/status');
  },

  getBackupManifest(): Promise<BackupManifest> {
    return request('/api/ops/backup/manifest');
  },

  runBackupNow(): Promise<BackupStatusDto> {
    return request('/api/ops/backup/run', { method: 'POST' });
  },

  listOpsScheduledTasks(opts?: {
    enabled?: boolean;
    persona?: ScheduledTaskPersona;
    limit?: number;
  }): Promise<ScheduledTaskDto[]> {
    const qs = new URLSearchParams();
    if (opts?.enabled !== undefined) qs.set('enabled', String(opts.enabled));
    if (opts?.persona) qs.set('persona', opts.persona);
    if (opts?.limit !== undefined) qs.set('limit', String(opts.limit));
    const query = qs.size ? `?${qs.toString()}` : '';
    return request(`/api/ops/scheduled-tasks${query}`);
  },

  createOpsScheduledTask(body: OpsScheduledTaskCreate): Promise<ScheduledTaskDto> {
    return request('/api/ops/scheduled-tasks', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateOpsScheduledTask(id: string, body: OpsScheduledTaskUpdate): Promise<ScheduledTaskDto> {
    return request(`/api/ops/scheduled-tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  deleteOpsScheduledTask(id: string): Promise<ScheduledTaskDto> {
    return request(`/api/ops/scheduled-tasks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  listPetScheduledTasks(): Promise<ScheduledTaskDto[]> {
    return request('/api/pet/scheduled-tasks');
  },

  createPetScheduledTask(body: PetScheduledTaskCreate): Promise<ScheduledTaskDto> {
    return request('/api/pet/scheduled-tasks', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updatePetScheduledTask(id: string, body: PetScheduledTaskUpdate): Promise<ScheduledTaskDto> {
    return request(`/api/pet/scheduled-tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  deletePetScheduledTask(id: string): Promise<ScheduledTaskDto> {
    return request(`/api/pet/scheduled-tasks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  recordOpsDailyNote(body: {
    content: string;
    sensitivity?: 'auto' | 'public_ok' | 'private';
    share_to_pet?: boolean;
  }): Promise<OpsDailyNoteResultDto> {
    return request('/api/ops/daily-notes', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  async listOpsPetDrafts(status?: PetDraftReviewStatus): Promise<PetDraftReviewDto[]> {
    return (await getOpsPetDraftPage(status)).drafts;
  },

  getOpsPetDraftPage,

  reviewPetDraft(
    postId: string,
    body: { status: 'OPS_APPROVED' | 'OPS_NEEDS_REVISION' | 'OPS_REJECTED'; comment: string }
  ): Promise<PetDraftReviewDto> {
    return request(`/api/ops/pet-drafts/${encodeURIComponent(postId)}/review`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  aiReviewPetDraft(postId: string): Promise<PetDraftReviewDto> {
    return request(`/api/ops/pet-drafts/${encodeURIComponent(postId)}/ai-review`, {
      method: 'POST',
    });
  },

  listPetReviews(): Promise<PetDraftReviewDto[]> {
    return request('/api/pet/reviews');
  },

  listVaultFiles(): Promise<{ files: VaultFileEntry[]; skills: SkillMeta[] }> {
    return request('/api/vault/files');
  },

  readVaultFile(path: string): Promise<{ path: string; content: string }> {
    return request(`/api/vault/file?path=${encodeURIComponent(path)}`);
  },

  saveVaultFile(path: string, content: string): Promise<{ path: string; saved: boolean }> {
    return request('/api/vault/file', {
      method: 'PUT',
      body: JSON.stringify({ path, content }),
    });
  },

  toggleSkill(name: string, enabled: boolean): Promise<SkillMeta> {
    return request(`/api/vault/skills/${encodeURIComponent(name)}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    });
  },

  listPetSnippets(used?: boolean): Promise<PetSnippetDto[]> {
    const qs = used === undefined ? '' : `?used=${used}`;
    return request(`/api/pet/snippets${qs}`);
  },

  listPetPosts(platform?: SocialPlatform): Promise<SocialPostDto[]> {
    const qs = platform ? `?platform=${platform}` : '';
    return request(`/api/pet/posts${qs}`);
  },

  getPetStatus(): Promise<SocialAdapterStatusDto> {
    return request('/api/pet/status');
  },

  triggerPetDaily(input: {
    platform: SocialPlatform;
    auto_publish: boolean;
    hint?: string;
  }): Promise<{ post: SocialPostDto; approval?: ApprovalDto }> {
    return request('/api/pet/trigger-daily', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  draftPetReply(input: {
    platform: SocialPlatform;
    author: string;
    text: string;
  }): Promise<{ post: SocialPostDto; approval: ApprovalDto }> {
    return request('/api/pet/draft-reply', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  triggerDream(): Promise<{
    date: string;
    snippetsCreated: number;
    mediaCleaned: number;
    summary: string;
  }> {
    return request('/api/ops/trigger-dream', { method: 'POST' });
  },

  getModelSettings(): Promise<{
    providers: LlmProviderPublicDto[];
    routes: LlmRoleRouteDto[];
  }> {
    return request('/api/settings/models');
  },

  upsertProvider(
    id: string,
    body: { protocol: LlmProtocol; baseURL?: string; apiKey?: string }
  ): Promise<LlmProviderPublicDto> {
    return request(`/api/settings/models/providers/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  testProviderConnection(body: {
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
    return request('/api/settings/models/test', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  upsertRoleRoute(
    role: LlmRole,
    body: {
      providerId: string;
      modelId: string;
      fallbackProviderId?: string | null;
      fallbackModelId?: string | null;
      temperature?: number | null;
      maxTokens?: number | null;
      providerOptions?: Record<string, unknown> | null;
      visionMode?: VisionMode;
    }
  ): Promise<LlmRoleRouteDto> {
    return request(`/api/settings/models/routes/${role}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  getAppearanceSettings(): Promise<UiAppearanceSettingsDto> {
    return request('/api/settings/appearance');
  },

  updateAppearanceSettings(petBackgroundId: string): Promise<UiAppearanceSettingsDto> {
    return request('/api/settings/appearance', {
      method: 'PUT',
      body: JSON.stringify({ pet_background_id: petBackgroundId }),
    });
  },
};
