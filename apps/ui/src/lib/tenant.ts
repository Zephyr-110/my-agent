export type AccountRole = 'owner' | 'user';

export type PetProfile = { name: string } & (
  | { template_id: string; custom_personality?: never }
  | { custom_personality: string; template_id?: never }
);

export interface PetTemplate {
  id: string;
  label: string;
  prompt: string;
}

export interface AccountQuota {
  month: string;
  limit: number;
  used_tokens: number;
}

export interface ManagedUser {
  id: string;
  username: string;
  quota: AccountQuota;
}

export const SESSION_EXPIRED_MESSAGE = '登录会话已失效，请重新登录。';
export const MONTHLY_QUOTA_MESSAGE = '本月聊天额度已用完，请联系管理员调整额度，或等到下月重置。';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(status: number, code: string | undefined, message: string) {
    super(code === 'MONTHLY_TOKEN_LIMIT_EXCEEDED' ? MONTHLY_QUOTA_MESSAGE : message);
    this.status = status;
    this.code = code;
  }
}

export function accountLoginError(error: unknown, registering: boolean): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return '用户名或密码错误。';
    if (error.code === 'USERNAME_TAKEN') return '该用户名已被使用，请换一个。';
    if (error.code === 'INVALID_INVITE') return '邀请码无效、已使用或已过期。';
    if (error.status === 400) return '请检查用户名、密码和邀请码的格式。';
  }
  return registering ? '注册失败，请检查连接后重试。' : '登录失败，请检查连接后重试。';
}

export function parseMonthlyLimit(value: string): number | null {
  const limit = Number(value);
  return /^\d+$/.test(value) && Number.isSafeInteger(limit) ? limit : null;
}
