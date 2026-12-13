import { useCallback, useEffect, useRef, useState } from 'react';
import type { WsClientMessage, WsServerEvent } from '@my-agent/shared';
import { api, buildWsUrl, isCrossOriginApi } from './api';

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
    let disposed = false;
    let handshakeTimer: number | undefined;
    let reconnectTimer: number | undefined;
    let pingTimer: number | undefined;
    let ticketController: AbortController | null = null;
    let sessionCheck: AbortController | null = null;
    let handshakeTimeoutMs = 1250;
    let retryDelayMs = 250;

    const scheduleReconnect = (checkSession: boolean) => {
      if (disposed) return;
      window.clearTimeout(handshakeTimer);
      window.clearInterval(pingTimer);
      if (checkSession && authenticatedRef.current && !sessionCheck) {
        const check = new AbortController();
        sessionCheck = check;
        void api.me(check.signal).catch(() => {}).finally(() => {
          if (sessionCheck === check) sessionCheck = null;
        });
      }
      reconnectTimer = window.setTimeout(() => {
        void connect();
      }, retryDelayMs);
      retryDelayMs = Math.min(retryDelayMs * 2, 2500);
      handshakeTimeoutMs = Math.min(handshakeTimeoutMs * 2, 10_000);
    };

    const connect = async () => {
      if (disposed) return;

      let wsUrl: string;
      if (isCrossOriginApi()) {
        // Cross-origin / Capacitor Android WebView cannot attach SameSite=Lax cookies on WS upgrade.
        // Mint a short-lived single-use ticket via authenticated POST instead of placing the
        // long-lived session token in the URL query string.
        ticketController?.abort();
        const controller = new AbortController();
        ticketController = controller;
        try {
          const { ticket } = await api.issueWsTicket(controller.signal);
          if (disposed || ticketController !== controller) return;
          ticketController = null;
          wsUrl = buildWsUrl(ticket);
        } catch {
          if (disposed || ticketController !== controller) return;
          ticketController = null;
          scheduleReconnect(false);
          return;
        }
      } else {
        // Same-origin Web: authenticate purely via the HttpOnly agent_session cookie (no URL token).
        wsUrl = buildWsUrl();
      }

      if (disposed) return;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      const reconnect = (checkSession: boolean) => {
        if (wsRef.current !== ws) return;
        wsRef.current = null;
        setOpenSocket(null);
        scheduleReconnect(checkSession);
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

    void connect();

    return () => {
      disposed = true;
      window.clearTimeout(handshakeTimer);
      window.clearTimeout(reconnectTimer);
      window.clearInterval(pingTimer);
      ticketController?.abort();
      ticketController = null;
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
