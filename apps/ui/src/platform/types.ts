export interface AppVersion {
  versionCode: number;
  versionName: string;
}

export interface ApkDownload {
  apkUrl: string;
  versionCode: number;
  sha256?: string;
}

export interface Platform {
  readonly kind: 'web' | 'android';
  readonly isNative: boolean;
  readonly allowsPasskeys: boolean;
  readonly allowsAutoFocus: boolean;
  readonly showLocalLoginHint: boolean;
  getAppVersion(): Promise<AppVersion | null>;
  getUpdateManifest(): Promise<unknown>;
  downloadApk(options: ApkDownload): Promise<void>;
  installApk(): Promise<void>;
  defaultBaseUrl(): string;
  onBackButton(handler: () => void): () => void;
  setStatusBarTheme(theme: 'dark' | 'light', color: string): void;
  selectionFeedback?(): void;
  exitOrMinimize(): void;
}
