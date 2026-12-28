import { WebSocketServer, WebSocket } from "ws";
import type { Server } from "http";
import type { AnyWsMessage } from "@audioshelf/shared";
import { listenerEnabled, authEnabled, verifyAccessToken } from '../security/auth.js';

export class WsRouter {
  private wss: WebSocketServer;
  private readonly authorized = new WeakSet<WebSocket>();

  constructor(server: Server) {
    this.wss = new WebSocketServer({ server });
    
    this.wss.on("connection", async (ws, request) => {
      if (listenerEnabled && !authEnabled()) { ws.close(1008, 'Operator only'); return; }
      if(authEnabled()) {
        const url=new URL(request.url??'/', 'http://localhost');
        const token=url.searchParams.get('access_token') ?? request.headers.authorization?.replace(/^Bearer\s+/i,'');
        try {
          if (!token) throw new Error('missing token');
          const principal = await verifyAccessToken(token);
          if (listenerEnabled && principal.role !== 'administrator') throw new Error('Operator only');
        } catch { ws.close(1008,'Authentication required'); return; }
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

      ws.on("close", () => {
        console.log("WebSocket connection closed");
      });
    });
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
