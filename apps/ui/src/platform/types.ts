export interface Platform {
  readonly kind: 'web' | 'android';
  readonly isNative: boolean;
  readonly allowsPasskeys: boolean;
  readonly showLocalLoginHint: boolean;
  defaultBaseUrl(): string;
  onBackButton(handler: () => void): () => void;
  setStatusBarTheme(theme: 'dark' | 'light', color: string): void;
  exitOrMinimize(): void;
}
