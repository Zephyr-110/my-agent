import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { ManagedUser } from '../../lib/tenant';
import { CopyButton } from '../CopyButton';

const tokenNumber = new Intl.NumberFormat('zh-CN');

export function UserManagement() {
  const [users, setUsers] = useState<ManagedUser[] | null>(null);
  const [listError, setListError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [invite, setInvite] = useState('');
  const [creating, setCreating] = useState(false);
  const [inviteError, setInviteError] = useState(false);

  useEffect(() => {
    let active = true;
    void api.listUsers().then((items) => {
      if (active) setUsers(items);
    }).catch(() => {
      if (active) setListError(true);
    });
    return () => { active = false; };
  }, [attempt]);

  async function createInvite() {
    if (creating) return;
    setCreating(true);
    setInviteError(false);
    try {
      setInvite((await api.createInvite()).code);
    } catch {
      setInviteError(true);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="space-y-4">
      <section className="muse-card space-y-3 p-[var(--density-card-pad)]" aria-labelledby="user-invite-heading">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="user-invite-heading" className="font-semibold">邀请码</h2>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">每个邀请码可注册一个账号。</p>
          </div>
          <button type="button" className="btn-primary px-4 py-2 text-sm" disabled={creating} onClick={() => void createInvite()}>{creating ? '正在生成…' : '生成邀请码'}</button>
        </div>
        {invite && (
          <div className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg-soft)] px-3 py-1">
            <output aria-label="新邀请码" className="min-w-0 break-all font-mono text-sm">{invite}</output>
            <CopyButton key={invite} text={invite} ariaLabel="复制邀请码" />
          </div>
        )}
        {inviteError && <p role="alert" className="text-sm text-[var(--warning)]">邀请码生成失败，请重试。</p>}
      </section>

      <section className="muse-card space-y-3 p-[var(--density-card-pad)]" aria-labelledby="user-list-heading">
        <h2 id="user-list-heading" className="font-semibold">用户列表</h2>
        <p className="text-sm text-[var(--text-secondary)]">账号默认不限额，Token 用量按 UTC 月份统计。管理员可以暂停或恢复普通账号的模型调用。</p>
        {listError ? (
          <div className="flex items-center gap-3 text-sm">
            <p role="alert">用户列表加载失败。</p>
            <button type="button" className="btn-secondary px-3 py-1" onClick={() => { setListError(false); setAttempt((n) => n + 1); }}>重试</button>
          </div>
        ) : !users ? <p role="status" className="text-sm">正在加载用户列表…</p>
          : users.length === 0 ? <p className="text-sm text-[var(--text-muted)]">还没有用户注册。</p>
            : <ul className="divide-y divide-[var(--border)]">{users.map((user) => <UserQuotaRow key={user.id} user={user} />)}</ul>}
      </section>
    </div>
  );
}

function UserQuotaRow({ user }: { user: ManagedUser }) {
  const [quota, setQuota] = useState(user.quota);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ error: boolean; message: string } | null>(null);
  const owner = user.id === 'owner';
  const paused = quota.limit === 0;
  const action = paused ? '恢复调用' : '暂停调用';

  async function toggleCalls() {
    if (saving) return;
    setSaving(true);
    setStatus(null);
    try {
      const saved = await api.updateUserQuota(user.username, paused ? Number.MAX_SAFE_INTEGER : 0);
      setQuota(saved);
      setStatus({ error: false, message: saved.limit === 0 ? '模型调用已暂停。' : '模型调用已恢复。' });
    } catch {
      setStatus({ error: true, message: `${action}失败，请重试。` });
    } finally {
      setSaving(false);
    }
  }

  return (
    <li className="py-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="break-all font-medium">{user.username}</p>
          <p className="mt-1 text-xs tabular-nums text-[var(--text-secondary)]">本月已用 {tokenNumber.format(quota.used_tokens)} token · {paused ? '已暂停' : '不限额'}</p>
        </div>
        {!owner && (
          <button type="button" disabled={saving} onClick={() => void toggleCalls()} aria-label={`${action}（${user.username}）`} className="btn-secondary px-3 py-2 text-sm">
            {saving ? '保存中…' : action}
          </button>
        )}
      </div>
      {status && <p role={status.error ? 'alert' : 'status'} className="mt-1 text-xs text-[var(--text-secondary)]">{status.message}</p>}
    </li>
  );
}
