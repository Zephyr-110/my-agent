import type { BrainConfig } from '../config.js';

export interface NtfyNotification {
  title: string;
  message: string;
  priority?: 1 | 2 | 3 | 4 | 5;
  tags?: string[];
  clickPath?: string;
}

export class NotifyAdapter {
  constructor(private readonly config: BrainConfig) {}

  async send(input: NtfyNotification): Promise<boolean> {
    if (!this.config.ntfyUrl || !this.config.ntfyTopic) {
      return false;
    }

    const base = this.config.publicBaseUrl.replace(/\/+$/, '');
    const click = input.clickPath
      ? `${base}${input.clickPath.startsWith('/') ? input.clickPath : `/${input.clickPath}`}`
      : base;

    const payload = {
      topic: this.config.ntfyTopic,
      title: input.title,
      message: input.message,
      priority: input.priority ?? 3,
      tags: input.tags ?? ['bell'],
      click,
    };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.config.ntfyToken) {
      headers.Authorization = `Bearer ${this.config.ntfyToken}`;
    }

    try {
      const resp = await fetch(this.config.ntfyUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8_000),
      });
      return resp.ok;
    } catch {
      return false;
    }
  }
}
