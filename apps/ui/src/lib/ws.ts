import { useCallback, useEffect, useRef, useState } from 'react';
import type { WsClientMessage, WsServerEvent } from '@my-agent/shared';
import { api, buildWsUrl } from './api';

export type WsEventListener = (event: WsServerEvent) => void;
export type WsSubscribeFn = (listener: WsEventListener) => () => void;

export function useAgentWebSocket(enabled: boolean, onEvent?: WsEventListener) {
  const [connected, setConnected] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const listenersRef = useRef(new Set<WsEventListener>());
  const onEventRef = useRef(onEvent);

  useEffect(() => {
    onEventRef.current = onEvent;
  }, [onEvent]);

  const subscribe = useCallback<WsSubscribeFn>((listener) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;

    const connect = () => {
      if (disposed) return;
      const ws = new WebSocket(buildWsUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        setConnected(true);
        pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' } satisfies WsClientMessage));
          }
        }, 25_000);
      };

      ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as WsServerEvent;
          onEventRef.current?.(parsed);
          for (const listener of listenersRef.current) {
            listener(parsed);
          }
        } catch {
          // ignore invalid frames
        }
      };

      ws.onclose = (event) => {
        if (disposed) return;
        setConnected(false);
        if (pingTimer) window.clearInterval(pingTimer);
        if (event.code === 1008 || event.code === 1006) void api.me().catch(() => {});
        reconnectTimer = window.setTimeout(connect, 2500);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (pingTimer) window.clearInterval(pingTimer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [enabled]);

  const send = useCallback((msg: WsClientMessage) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
    }
  }, []);

  return { connected, send, subscribe };
}
