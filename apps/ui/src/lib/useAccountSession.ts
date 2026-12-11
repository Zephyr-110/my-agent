import { useEffect, useState } from 'react';
import { api, getStoredToken, isConnectionStorageKey, subscribeSessionExpiry } from './api';
import { resolveLoginTargetPersona, setStoredChatPersonaMode } from './submissionQueue';
import { type AccountRole, SESSION_EXPIRED_MESSAGE } from './tenant';

export function useAccountSession() {
  const [role, setRole] = useState<AccountRole | null>(null);
  const [checking, setChecking] = useState(() => Boolean(getStoredToken()));
  const [notice, setNotice] = useState('');
  const [ownerHandover, setOwnerHandover] = useState(false);

  useEffect(() => {
    let active = true;
    const validation = new AbortController();
    const unsub = subscribeSessionExpiry(() => {
      setRole(null);
      setNotice(SESSION_EXPIRED_MESSAGE);
    });
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea === window.localStorage && isConnectionStorageKey(event.key)) window.location.reload();
    };
    window.addEventListener('storage', onStorage);

    if (getStoredToken()) {
      void api.me(validation.signal).then((session) => {
        if (!active) return;
        if (session.role === 'owner' || session.role === 'user') setRole(session.role);
        else setNotice('暂时无法确认账号身份，请重新登录。');
      }).catch(() => {
        if (active && getStoredToken()) setNotice('暂时无法验证登录状态，请检查连接后重试。');
      }).finally(() => {
        if (active) setChecking(false);
      });
    }

    return () => {
      active = false;
      validation.abort();
      unsub();
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => {
    if (role !== 'owner') {
      document.documentElement.dataset.theme = 'pet';
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#FAF6F0');
      if (!role) document.title = 'Coco';
    }
  }, [role]);

  const login = (next: AccountRole) => {
    if (next === 'owner') setStoredChatPersonaMode(resolveLoginTargetPersona());
    setOwnerHandover(next === 'owner');
    setNotice('');
    setRole(next);
  };

  const logout = () => {
    setChecking(true);
    void api.logout().finally(() => {
      setRole(null);
      setNotice('');
      setChecking(false);
    });
  };

  return { role, checking, notice, ownerHandover, login, logout };
}
