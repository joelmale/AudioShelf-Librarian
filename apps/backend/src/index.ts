import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";
import { loadConfig } from "./config/index.js";
import { attachWebSocket } from "./websocket/index.js";
import { createLibrarianRouter } from "./modules/librarian/index.js";
import { createSystemRouter } from "./modules/system/index.js";
import { createCuratorRouter, createCuratorServices } from "./modules/curator/index.js";
import { createMcpRouter, type McpRouterHandle } from "./modules/curator/mcp/server.js";
import { ListenerScheduler } from "./modules/curator/core/feedback/listenerScheduler.js";
import { listenerSyncKey } from "./security/listenerOffline.js";
import { listenerRouter } from "./modules/curator/api/listener.js";
import {
  listenerEnabled,
  verifyAccessToken,
  authenticate,
  authEnabled,
  authorizeApi,
  setRootSessionVerifier,
  verifyRootSession,
} from "./security/auth.js";
import {
  ListenerSessions,
  normalizeAbsListenerServer,
  readListenerCookie,
} from "./security/listenerSessions.js";

const mcpEnabled = process.env.MCP_ENABLED?.toLowerCase() === "true";

const APP_VERSION = process.env.npm_package_version ?? "1.1.0";

async function main() {
  const config = loadConfig();
  
  const app = express();
  // createApp() in curator/api/server.ts disables this, but that app is only
  // used by tests — the process that actually serves traffic builds its own
  // express instance here, so the header was still going out in production.
  // Confirmed by the DAST baseline scan (ZAP rule 10037).
  app.disable('x-powered-by');
  // Explicit approval includes every selected relative track path. Large
  // multipart collections exceed the default JSON limit even in one batch.
  app.post("/api/librarian/collections/:id", express.json({ limit: "1mb" }));
  app.get('/api/listener/mode', async (req, res) => {
    const token = req.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    let operator = false;
    let authSource: 'oidc' | 'abs-root' | 'none' = 'none';
    if (listenerEnabled && authEnabled() && token) {
      try {
        if ((await verifyAccessToken(token)).role === 'administrator') {
          operator = true;
          authSource = 'oidc';
        }
      } catch { /* A missing or invalid operator identity only gets the sign-in page. */ }
    }
    if (!operator && listenerEnabled && req.get('sec-fetch-site')?.toLowerCase() !== 'cross-site') {
      const rootUser = await verifyRootSession(req.headers.cookie, { force: true });
      if (rootUser) {
        operator = true;
        authSource = 'abs-root';
      }
    }
    res.set('Cache-Control', 'private, no-store').json({ enabled: listenerEnabled, operator, authSource });
  });
  // Mount before the generic JSON parser so a malformed login is handled
  // privately. Do not let stale sign-in forms fall through to management.
  const personal = express.Router();
  app.use('/api/listener', personal, (_req, res) => { res.sendStatus(404); });
  app.use(express.json());

  // Mount unified API
  const api = express.Router();
  api.use(authenticate);
  api.use(authorizeApi);
  if (!authEnabled() && !listenerEnabled) console.warn("AUTH_ENABLED=false: API access is unrestricted; use only on a trusted internal network");

  // Unified HTTP Server
  const server = app.listen(config.PORT, () => {
    console.log(`Unified Backend running on port ${config.PORT}`);
  });

  // Attach WebSocket
  const ws = attachWebSocket(server);

  // Setup console interceptor for debug logging
  const originalLog = console.log;
  const originalWarn = console.warn;
  const originalError = console.error;

  const logHistory: { level: string, message: string, timestamp: string }[] = [];

  const broadcastLog = async (level: "info"|"warn"|"error", args: unknown[]) => {
    try {
      const { SettingsStore } = await import("./config/settings.js");
      const sysSettings = SettingsStore.getInstance().getSettings();
      if (sysSettings.debugLogs) {
        const { redactSecrets } = await import("./security/redact.js");
        const message = args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(" ");
        const logEntry = {
          level,
          // This buffer is served by GET /api/system/logs and broadcast to every
          // connected socket, so nothing secret may survive into it.
          message: redactSecrets(message),
          timestamp: new Date().toISOString()
        };
        
        logHistory.push(logEntry);
        if (logHistory.length > 1500) {
          logHistory.shift();
        }
        
        ws.broadcast({
          type: "system:log",
          payload: logEntry
        });
      }
    } catch (e) {
      // Ignore errors in logging interceptor
    }
  };

  console.log = (...args) => {
    originalLog(...args);
    broadcastLog("info", args);
  };
  console.warn = (...args) => {
    originalWarn(...args);
    broadcastLog("warn", args);
  };
  console.error = (...args) => {
    originalError(...args);
    broadcastLog("error", args);
  };

  // Mount modules
  api.get("/system/logs", (req, res) => {
    res.json(logHistory);
  });
  
  // Built once: the bundle owns a SQLite connection and a running encode worker,
  // so the MCP mount below shares it rather than constructing a second one.
  const shutdownHooks: Array<() => Promise<void>> = [];
  const curatorServices = createCuratorServices();
  if (listenerEnabled) {
    const listenerSessions = new ListenerSessions(
      normalizeAbsListenerServer(curatorServices.config.absUrl),
      fetch,
      { onLogout: (key) => ws.disconnectSession(key) },
    );
    setRootSessionVerifier((cookieHeader, opts) => {
      const key = readListenerCookie(cookieHeader);
      return key ? listenerSessions.verifyRoot(key, opts) : Promise.resolve(null);
    });
    const syncKey = listenerSyncKey(process.env.ABS_LISTENER_SYNC_KEY);
    if (process.env.ABS_LISTENER_SYNC_KEY && !syncKey) {
      console.warn("Invalid listener sync key. Scheduled listening history imports are paused.");
    }
    const scheduler = new ListenerScheduler(curatorServices.db, curatorServices.config.absUrl, syncKey);
    personal.use(listenerRouter(curatorServices, fetch, listenerSessions, undefined, scheduler));
    scheduler.start();
    shutdownHooks.push(() => scheduler.stop());
  }

  api.use("/librarian", createLibrarianRouter(config, ws, {
    curatorDb: curatorServices.db,
    onShutdown: (hook) => shutdownHooks.push(hook),
  }));
  api.use("/system", createSystemRouter());
  api.use("/", createCuratorRouter(curatorServices));

  app.use("/api", api);

  // MCP is mounted outside the /api router on purpose. It gets `authenticate`
  // (so an unauthenticated caller is rejected when AUTH_ENABLED=true) but not
  // `authorizeApi`, whose role is derived from HTTP path and method: every MCP
  // call is one POST to one path, so that rule would both demand `curator` for
  // read-only tools and permit `curator` to reach the librarian- and
  // administrator-gated ones. Authorization is per-tool instead — see
  // modules/curator/mcp/authorization.ts.
  let mcp: McpRouterHandle | null = null;
  if (mcpEnabled) {
    mcp = createMcpRouter(curatorServices, curatorServices.logger);
    app.use("/mcp", authenticate, mcp.router);
    console.log("MCP server enabled at /mcp (14 tools, per-tool role checks)");
  }

  app.get("/health", async (req, res) => {
    const { SettingsStore } = await import("./config/settings.js");
    const sysSettings = SettingsStore.getInstance().getSettings();
    let absConnected = false;
    
    if (sysSettings.absUrl && sysSettings.absToken) {
      try {
        let baseUrl = sysSettings.absUrl.trim().replace(/\/+$/, '');
        if (!/^https?:\/\//i.test(baseUrl)) {
          baseUrl = 'https://' + baseUrl;
        }
        const absRes = await fetch(`${baseUrl}/api/users`, {
          headers: { "Authorization": `Bearer ${sysSettings.absToken}` },
          // The container HEALTHCHECK has a 5s timeout and runs every 30s; an
          // unbounded probe against a hung ABS would stall it every time.
          signal: AbortSignal.timeout(3_000)
        });
        if (absRes.ok) absConnected = true;
      } catch (e) {
        absConnected = false;
      }
    }
    
    // A container that reports healthy while its database or media mounts are
    // gone looks fine right up until imports quietly stop. ABS reachability is
    // informational only: it is a separate service with its own health.
    const dataDir = path.dirname(process.env.DB_PATH ?? path.join(process.env.DATA_DIR ?? path.join(process.cwd(), "data"), "curator.db"));
    const isWritableDir = async (dir: string) => {
      try {
        if (!(await fs.promises.stat(dir)).isDirectory()) return false;
        await fs.promises.access(dir, fs.constants.W_OK);
        return true;
      } catch {
        return false;
      }
    };
    const checks = {
      database: curatorServices.db.isWritable() && await isWritableDir(dataDir),
      library: await isWritableDir(sysSettings.libraryDir),
      inbox: await isWritableDir(sysSettings.inboxDir),
    };
    const healthy = Object.values(checks).every(Boolean);

    res.status(healthy ? 200 : 503).json({
      status: healthy ? "ok" : "degraded",
      version: APP_VERSION,
      absConnected,
      dbWritable: checks.database,
      checks
    });
  });

  // Serve Frontend statically in production
  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  const frontendDist = path.join(__dirname, "../../../apps/frontend/dist");
  
  if (fs.existsSync(frontendDist)) {
    console.log("Serving frontend from", frontendDist);
    app.use(express.static(frontendDist));
    app.get(/.*/, (req, res) => {
      res.sendFile(path.join(frontendDist, "index.html"));
    });
  } else {
    console.log("Frontend build not found at", frontendDist, "(skip if in dev mode)");
  }

  // Graceful shutdown
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log("Shutting down...");
    // Stop background jobs and let an in-flight move finish (bounded) before
    // the process goes; Docker's SIGKILL follows 10s after SIGTERM.
    void Promise.allSettled(shutdownHooks.map((hook) => hook()))
      // Close MCP transports first: an open Streamable HTTP session holds a
      // response stream, which would keep server.close() waiting.
      .then(() => Promise.resolve(mcp?.close()).catch(() => undefined))
      .then(() => {
        // Open WebSockets and keep-alive sockets would otherwise hold
        // server.close() open until the container is killed.
        ws.close();
        server.close(() => process.exit(0));
        server.closeAllConnections();
      });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error("Fatal startup error", err);
  process.exit(1);
});
