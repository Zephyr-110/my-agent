import { applyTheme } from './theme';
import { useEffect, useState } from 'react';
import { api, getStoredToken, isConnectionStorageKey, subscribeSessionExpiry } from './api';
import { resolveLoginTargetPersona, setStoredChatPersonaMode } from './submissionQueue';
import { type AccountRole, ApiError, SESSION_EXPIRED_MESSAGE } from './tenant';

export function useAccountSession() {
  const [role, setRole] = useState<AccountRole | null>(null);
  const [checking, setChecking] = useState(() => Boolean(getStoredToken()));
  const [notice, setNotice] = useState('');
  const [validationError, setValidationError] = useState('');
  const [validationAttempt, setValidationAttempt] = useState(0);
  const [ownerHandover, setOwnerHandover] = useState(false);

  useEffect(() => {
    const unsub = subscribeSessionExpiry(() => {
      setRole(null);
      setValidationError('');
      setNotice(SESSION_EXPIRED_MESSAGE);
    });
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea === window.localStorage && isConnectionStorageKey(event.key)) window.location.reload();
    };
    window.addEventListener('storage', onStorage);

    return () => {
      unsub();
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setChecking(false);
      return;
    }

    const validation = new AbortController();
    void api.me(validation.signal).then((session) => {
      if (validation.signal.aborted || token !== getStoredToken()) return;
      if (session.authenticated && (session.role === 'owner' || session.role === 'user')) {
        setRole(session.role);
      } else {
        setNotice('暂时无法确认账号身份，请重新登录。');
      }
    }).catch((error: unknown) => {
      if (validation.signal.aborted) return;
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        setNotice(SESSION_EXPIRED_MESSAGE);
      } else if (token === getStoredToken()) {
        setValidationError(error instanceof DOMException && error.name === 'TimeoutError'
          ? '验证登录状态超时，请重试。'
          : '暂时无法验证登录状态，请检查连接后重试。');
      }
    }).finally(() => {
      if (!validation.signal.aborted) setChecking(false);
    });
    return () => validation.abort();
  }, [validationAttempt]);

  useEffect(() => {
    if (role !== 'owner') {
      applyTheme('pet');
      if (!role) document.title = 'Coco';
    }
  }, [role]);

  const login = (next: AccountRole) => {
    if (next === 'owner') setStoredChatPersonaMode(resolveLoginTargetPersona());
    setOwnerHandover(next === 'owner');
    setNotice('');
    setRole(next);
  };

  const retryValidation = () => {
    setValidationError('');
    setChecking(true);
    setValidationAttempt((attempt) => attempt + 1);
  };

  const logout = () => {
    setChecking(true);
    void api.logout().finally(() => {
      setRole(null);
      setNotice('');
      setChecking(false);
    });
  };

  return {
    role, checking, notice, ownerHandover, login, logout,
    validationError, retryValidation, dismissValidationError: () => setValidationError(''),
  };
}
