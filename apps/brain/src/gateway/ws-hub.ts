import type { WsServerEvent } from '@my-agent/shared';

export interface WsClientHandle {
  id: string;
  send(data: string): void;
  close(): void;
}

export class WsHub {
  private readonly clients = new Map<string, WsClientHandle>();
  private readonly clientTopics = new Map<string, Set<string>>();
  private readonly topicSubscribers = new Map<string, Set<string>>();

  addClient<T extends WsClientHandle>(client: T): void {
    if (this.clients.has(client.id)) {
      this.removeClient(client.id);
    }
    this.clients.set(client.id, client);
    this.clientTopics.set(client.id, new Set());
  }

  removeClient(id: string): void {
    this.clients.delete(id);
    const topics = this.clientTopics.get(id);
    if (topics) {
      for (const topic of topics) {
        const members = this.topicSubscribers.get(topic);
        if (members) {
          members.delete(id);
          if (members.size === 0) {
            this.topicSubscribers.delete(topic);
          }
        }
      }
      this.clientTopics.delete(id);
    }
  }

  subscribe(clientOrId: string | WsClientHandle, topic: string): void {
    const id = typeof clientOrId === 'string' ? clientOrId : clientOrId.id;
    if (!this.clients.has(id)) return;

    let topics = this.clientTopics.get(id);
    if (!topics) {
      topics = new Set();
      this.clientTopics.set(id, topics);
    }
    topics.add(topic);

    let members = this.topicSubscribers.get(topic);
    if (!members) {
      members = new Set();
      this.topicSubscribers.set(topic, members);
    }
    members.add(id);
  }

  unsubscribe(clientOrId: string | WsClientHandle, topic: string): void {
    const id = typeof clientOrId === 'string' ? clientOrId : clientOrId.id;
    const topics = this.clientTopics.get(id);
    topics?.delete(topic);

    const members = this.topicSubscribers.get(topic);
    if (members) {
      members.delete(id);
      if (members.size === 0) {
        this.topicSubscribers.delete(topic);
      }
    }
  }

  hasSubscribers(topic: string): boolean {
    const members = this.topicSubscribers.get(topic);
    return members !== undefined && members.size > 0;
  }

  broadcast(event: WsServerEvent): void;
  broadcast(topic: string, event: WsServerEvent): void;
  broadcast(topicOrEvent: string | WsServerEvent, maybeEvent?: WsServerEvent): void {
    if (typeof topicOrEvent === 'string') {
      const members = this.topicSubscribers.get(topicOrEvent);
      if (!members || members.size === 0 || !maybeEvent) return;
      const encoded = JSON.stringify(maybeEvent);
      for (const id of [...members]) {
        const client = this.clients.get(id);
        if (!client) {
          this.removeClient(id);
          continue;
        }
        try {
          client.send(encoded);
        } catch {
          this.removeClient(id);
        }
      }
      return;
    }

    const encoded = JSON.stringify(topicOrEvent);
    for (const client of [...this.clients.values()]) {
      try {
        client.send(encoded);
      } catch {
        this.removeClient(client.id);
      }
    }
  }

  get clientCount(): number {
    return this.clients.size;
  }
}
