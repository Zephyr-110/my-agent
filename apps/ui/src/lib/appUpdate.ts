import type { ApkDownload, AppVersion } from '../platform/types';

export interface AppUpdate extends AppVersion, ApkDownload {
  notes: string;
}

function isApkUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const url = new URL(value);
  return url.origin === 'https://coco.zephyr110.com' && !url.username && !url.password &&
    url.pathname.startsWith('/downloads/') && url.pathname.endsWith('.apk');
}

export function availableUpdate(current: AppVersion, manifest: unknown): AppUpdate | null {
  if (!manifest || typeof manifest !== 'object') throw new Error('Invalid update manifest');
  const { versionCode, versionName, notes, apkUrl, sha256 } = manifest as Record<string, unknown>;
  if (typeof versionCode !== 'number' || !Number.isSafeInteger(versionCode) || versionCode < 1 ||
      typeof versionName !== 'string' || !versionName.trim() || typeof notes !== 'string' ||
      !isApkUrl(apkUrl) ||
      (sha256 !== undefined && (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)))) {
    throw new Error('Invalid update manifest');
  }
  if (versionCode <= current.versionCode) return null;
  return { versionCode, versionName, notes, apkUrl, sha256 };
}
