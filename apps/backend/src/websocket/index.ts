import { WebSocketServer, WebSocket } from "ws";
import type { Server } from "http";
import type { AnyWsMessage } from "@audioshelf/shared";
import {
  authEnabled,
  isSameOriginWebSocketUpgrade,
  listenerEnabled,
  verifyAccessToken,
  verifyRootSession,
} from '../security/auth.js';
import { readListenerCookie } from '../security/listenerSessions.js';

export class WsRouter {
  private wss: WebSocketServer;
  private readonly authorized = new WeakSet<WebSocket>();
  private readonly sessionSockets = new Map<string, Set<WebSocket>>();

  constructor(server: Server) {
    this.wss = new WebSocketServer({ server });
    
    this.wss.on("connection", async (ws, request) => {
      let boundSessionKey: string | null = null;
      let closed = false;
      const untrackSessionSocket = () => {
        if (!boundSessionKey) return;
        const group = this.sessionSockets.get(boundSessionKey);
        if (group) {
          group.delete(ws);
          if (group.size === 0) this.sessionSockets.delete(boundSessionKey);
        }
      };

      // Attach close listener BEFORE awaiting auth so early disconnects never
      // leak closed sockets or raw session keys inside sessionSockets.
      ws.on("close", () => {
        closed = true;
        untrackSessionSocket();
        console.log("WebSocket connection closed");
      });

      if (listenerEnabled) {
        const url = new URL(request.url ?? '/', 'http://localhost');
        const token = url.searchParams.get('access_token') ?? request.headers.authorization?.replace(/^Bearer\s+/i, '');
        let ok = false;
        if (authEnabled() && token) {
          try {
            const principal = await verifyAccessToken(token);
            ok = principal.role === 'administrator';
          } catch {
            ok = false;
          }
        }
        if (!ok && !closed) {
          const cookieKey = readListenerCookie(request.headers.cookie);
          if (cookieKey && isSameOriginWebSocketUpgrade(request.headers)) {
            // Register as pending BEFORE awaiting verifyRootSession so a concurrent
            // disconnectSession() closes and removes this socket immediately.
            boundSessionKey = cookieKey;
            const pending = this.sessionSockets.get(cookieKey) ?? new Set<WebSocket>();
            pending.add(ws);
            this.sessionSockets.set(cookieKey, pending);

            const rootUser = await verifyRootSession(request.headers.cookie, { force: true });
            const stillTracked = this.sessionSockets.get(cookieKey)?.has(ws) ?? false;
            if (rootUser && stillTracked && !closed && ws.readyState === WebSocket.OPEN) {
              ok = true;
            } else {
              untrackSessionSocket();
              boundSessionKey = null;
            }
          }
        }
        if (!ok || closed || ws.readyState !== WebSocket.OPEN) {
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close(1008, 'Operator only');
          }
          return;
        }
      } else if (authEnabled()) {
        const url = new URL(request.url ?? '/', 'http://localhost');
        const token = url.searchParams.get('access_token') ?? request.headers.authorization?.replace(/^Bearer\s+/i, '');
        try {
          if (!token) throw new Error('missing token');
          await verifyAccessToken(token);
        } catch {
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close(1008, 'Authentication required');
          }
          return;
        }
        if (closed || ws.readyState !== WebSocket.OPEN) return;
      }
      this.authorized.add(ws);
      console.log("New WebSocket connection established");
      
      ws.on("message", (data) => {
        try {
          // Parsed purely to reject malformed frames; the server does not
          // act on client-sent messages today.
          JSON.parse(data.toString());
        } catch (e) {
          console.error("Failed to parse incoming WS message", e);
        }
      });
    });
  }

  /** Disconnect every socket authenticated by a revoked ABS root session. */
  public disconnectSession(sessionKey: string): void {
    const group = this.sessionSockets.get(sessionKey);
    if (!group) return;
    this.sessionSockets.delete(sessionKey);
    for (const client of group) {
      if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) {
        client.close(1008, 'Signed out');
      }
    }
  }

  /** Broadcast a strictly-typed message to all connected clients */
  public broadcast(message: AnyWsMessage): void {
    const data = JSON.stringify(message);
    for (const client of this.wss.clients) {
      if (this.authorized.has(client) && client.readyState === WebSocket.OPEN) {
        client.send(data);
      }
    }
  }

  /** Disconnect every client so the HTTP server can finish closing. */
  public close(): void {
    for (const client of this.wss.clients) client.terminate();
    this.wss.close();
  }
}

export function attachWebSocket(server: Server): WsRouter {
  return new WsRouter(server);
}
