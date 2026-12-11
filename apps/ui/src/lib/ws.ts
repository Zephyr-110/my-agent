import { useCallback, useEffect, useRef, useState } from 'react';
import type { WsClientMessage, WsServerEvent } from '@my-agent/shared';
import { api, buildWsUrl } from './api';

export type WsEventListener = (event: WsServerEvent) => void;
export type WsSubscribeFn = (listener: WsEventListener) => () => void;

export type AgentConnection = ReturnType<typeof useAgentWebSocket>;

export function useAgentWebSocket(enabled: boolean, authenticated: boolean) {
  const [openSocket, setOpenSocket] = useState<WebSocket | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const listenersRef = useRef(new Set<WsEventListener>());
  const authenticatedRef = useRef(authenticated);

  useEffect(() => {
    authenticatedRef.current = authenticated;
  }, [authenticated]);

  const subscribe = useCallback<WsSubscribeFn>((listener) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let handshakeTimer: number | undefined;
    let reconnectTimer: number | undefined;
    let pingTimer: number | undefined;
    let sessionCheck: AbortController | null = null;
    let handshakeTimeoutMs = 1250;
    let retryDelayMs = 250;

    const connect = () => {
      const ws = new WebSocket(buildWsUrl());
      wsRef.current = ws;

      const reconnect = (checkSession: boolean) => {
        if (wsRef.current !== ws) return;
        wsRef.current = null;
        setOpenSocket(null);
        window.clearTimeout(handshakeTimer);
        window.clearInterval(pingTimer);
        if (checkSession && authenticatedRef.current && !sessionCheck) {
          const check = new AbortController();
          sessionCheck = check;
          void api.me(check.signal).catch(() => {}).finally(() => {
            if (sessionCheck === check) sessionCheck = null;
          });
        }
        reconnectTimer = window.setTimeout(connect, retryDelayMs);
        retryDelayMs = Math.min(retryDelayMs * 2, 2500);
        handshakeTimeoutMs = Math.min(handshakeTimeoutMs * 2, 10_000);
      };

      handshakeTimer = window.setTimeout(() => {
        if (wsRef.current !== ws || ws.readyState !== WebSocket.CONNECTING) return;
        reconnect(false);
        ws.close();
      }, handshakeTimeoutMs);

      ws.onopen = () => {
        if (wsRef.current !== ws) return;
        window.clearTimeout(handshakeTimer);
        sessionCheck?.abort();
        sessionCheck = null;
        handshakeTimeoutMs = 1250;
        retryDelayMs = 250;
        setOpenSocket(ws);
        pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' } satisfies WsClientMessage));
          }
        }, 25_000);
      };

      ws.onmessage = (ev) => {
        if (wsRef.current !== ws) return;
        try {
          const parsed = JSON.parse(String(ev.data)) as WsServerEvent;
          for (const listener of listenersRef.current) {
            listener(parsed);
          }
        } catch {
          // ignore invalid frames
        }
      };

      ws.onclose = (event) => {
        reconnect(event.code === 1008 || event.code === 1006);
      };
    };

    connect();

    return () => {
      window.clearTimeout(handshakeTimer);
      window.clearTimeout(reconnectTimer);
      window.clearInterval(pingTimer);
      sessionCheck?.abort();
      const ws = wsRef.current;
      wsRef.current = null;
      ws?.close();
    };
  }, [enabled]);

  const send = useCallback((msg: WsClientMessage) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
    }
  }, []);

  const connected = enabled && openSocket?.readyState === WebSocket.OPEN;
  return { connected, send, subscribe };
}
