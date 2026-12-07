import type { WsServerEvent } from '@my-agent/shared';

export interface WsClientHandle {
  id: string;
  subscribedOps: boolean;
  send(data: string): void;
  close(): void;
}

export class WsHub {
  private readonly clients = new Map<string, WsClientHandle>();

  addClient(client: WsClientHandle): void {
    this.clients.set(client.id, client);
  }

  removeClient(id: string): void {
    this.clients.delete(id);
  }

  setOpsSubscription(id: string, enabled: boolean): void {
    const client = this.clients.get(id);
    if (client) {
      client.subscribedOps = enabled;
    }
  }

  hasOpsSubscribers(): boolean {
    for (const c of this.clients.values()) {
      if (c.subscribedOps) return true;
    }
    return false;
  }

  broadcast(event: WsServerEvent, opts: { onlyOpsSubscribers?: boolean } = {}): void {
    const encoded = JSON.stringify(event);
    for (const client of this.clients.values()) {
      if (opts.onlyOpsSubscribers && !client.subscribedOps) continue;
      try {
        client.send(encoded);
      } catch {
        this.clients.delete(client.id);
      }
    }
  }

  get clientCount(): number {
    return this.clients.size;
  }
}
