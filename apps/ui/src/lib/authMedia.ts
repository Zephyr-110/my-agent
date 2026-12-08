import { useEffect, useState } from 'react';
import { buildApiUrl, getStoredBaseUrl, getStoredToken } from './api';

/**
 * Returns true when API requests target a different origin than the current page
 * (e.g. Capacitor Android WebView https://localhost -> https://coco.zephyr110.com,
 * or a custom remote baseUrl). In those environments SameSite=Lax cookies are not
 * sent with <img>/<video>, so we fetch via Authorization: Bearer and serve a Blob URL.
 */
export function isCrossOriginApi(): boolean {
  const base = getStoredBaseUrl();
  if (!base) return false;
  try {
    return new URL(base).origin !== window.location.origin;
  } catch {
    return true;
  }
}

export interface AuthMediaState {
  url: string | null;
  loading: boolean;
  error: boolean;
  notFound: boolean;
}

/**
 * Resolves a protected `/api/uploads/:id` path to a renderable src URL:
 * - Same-origin Web: direct URL (sends existing HttpOnly agent_session cookie; supports native Range/206).
 * - Cross-origin / Capacitor: authenticated fetch(Bearer) -> Blob URL (revoked cleanly on unmount).
 */
export function useAuthenticatedMediaUrl(apiPath: string | null): AuthMediaState {
  const crossOrigin = isCrossOriginApi();
  const [blobState, setBlobState] = useState<{
    source: string | null;
    url: string | null;
    loading: boolean;
    error: boolean;
    notFound: boolean;
  }>({
    source: null,
    url: null,
    loading: false,
    error: false,
    notFound: false,
  });

  useEffect(() => {
    if (!apiPath || !crossOrigin) return;

    let cancelled = false;
    let objectUrl: string | null = null;
    const controller = new AbortController();

    const load = async () => {
      setBlobState({ source: apiPath, url: null, loading: true, error: false, notFound: false });
      try {
        const token = getStoredToken();
        const headers = new Headers();
        if (token) headers.set('Authorization', `Bearer ${token}`);
        const resp = await fetch(buildApiUrl(apiPath), {
          headers,
          credentials: 'include',
          signal: controller.signal,
        });
        if (resp.status === 404) {
          if (!cancelled) {
            setBlobState({ source: apiPath, url: null, loading: false, error: true, notFound: true });
          }
          return;
        }
        if (!resp.ok) {
          if (!cancelled) {
            setBlobState({ source: apiPath, url: null, loading: false, error: true, notFound: false });
          }
          return;
        }
        const blob = await resp.blob();
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobState({ source: apiPath, url: objectUrl, loading: false, error: false, notFound: false });
      } catch {
        if (!cancelled) {
          setBlobState({ source: apiPath, url: null, loading: false, error: true, notFound: false });
        }
      }
    };

    void load();

    return () => {
      cancelled = true;
      controller.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [apiPath, crossOrigin]);

  if (!apiPath) {
    return { url: null, loading: false, error: false, notFound: false };
  }

  if (!crossOrigin) {
    return {
      url: buildApiUrl(apiPath),
      loading: false,
      error: false,
      notFound: false,
    };
  }

  if (blobState.source !== apiPath) {
    return { url: null, loading: true, error: false, notFound: false };
  }

  return {
    url: blobState.url,
    loading: blobState.loading,
    error: blobState.error,
    notFound: blobState.notFound,
  };
}

/**
 * Triggers an authenticated file download for regular attachments (`Content-Disposition: attachment`).
 */
export async function downloadAuthenticatedFile(apiPath: string, filename: string): Promise<void> {
  const sep = apiPath.includes('?') ? '&' : '?';
  const downloadPath = `${apiPath}${sep}download=1`;
  if (!isCrossOriginApi()) {
    const a = document.createElement('a');
    a.href = buildApiUrl(downloadPath);
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }

  const token = getStoredToken();
  const headers = new Headers();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const resp = await fetch(buildApiUrl(downloadPath), {
    headers,
    credentials: 'include',
  });
  if (!resp.ok) {
    throw new Error(`下载失败（HTTP ${resp.status}）`);
  }
  const blob = await resp.blob();
  const blobUrl = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
  }
}
