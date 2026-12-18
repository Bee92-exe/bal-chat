import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { resolve } from "node:path";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { WebSocketServer, type WebSocket } from "ws";
import { ChatService, type Connection, type ConnectionState } from "./chat-service.js";
import { loadConfig, type Config } from "./config.js";
import { MAX_RAW_MESSAGE_LENGTH, PROTOCOL_VERSION, type ServerMessage } from "./protocol.js";
import { Store } from "./store.js";

export const APP_NAME = "BAL-Chat";
export const APP_VERSION = "0.1.0";

export interface BuildAppOptions {
  config?: Config;
  logger?: boolean | { level: string };
}

export interface BuiltApp {
  app: FastifyInstance;
  store: Store;
  service: ChatService;
  config: Config;
}

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join("; ");

export async function buildApp(options: BuildAppOptions = {}): Promise<BuiltApp> {
  const config = options.config ?? loadConfig();
  const app = Fastify({
    logger: options.logger ?? { level: config.logLevel },
    bodyLimit: 64 * 1024
  });

  const store = new Store(config.dbPath);
  // Single-process deployment: any chat still open from a crash cannot be resumed in memory.
  store.endAllActiveChats("server_restart");

  const service = new ChatService(store, {
    graceMs: config.reconnectGraceMs,
    maxMessageLength: config.messageMaxLength,
    rateLimitWindowMs: config.rateLimitWindowMs,
    rateLimitMax: config.rateLimitMax,
    moderation: {
      enabled: config.moderationEnabled,
      strikeLimit: config.strikeLimit,
      strikeWindowHours: config.strikeWindowHours
    }
  });

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("Content-Security-Policy", CSP);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");

    if (request.url.startsWith("/api/")) {
      reply.header("Cache-Control", "no-store");
    } else if (request.url.startsWith("/assets/")) {
      reply.header("Cache-Control", "public, max-age=31536000, immutable");
    } else {
      reply.header("Cache-Control", "no-cache");
    }
    return payload;
  });

  app.get("/api/health", async () => ({
    ok: true,
    name: APP_NAME,
    version: APP_VERSION
  }));

  app.get("/api/config", async () => ({
    protocol: PROTOCOL_VERSION,
    maxMessageLength: config.messageMaxLength,
    maxRawMessageLength: MAX_RAW_MESSAGE_LENGTH,
    reconnectGraceMs: config.reconnectGraceMs,
    retentionHours: config.retentionHours
  }));

  const publicDir = resolve(config.publicDir);
  if (existsSync(publicDir)) {
    await app.register(fastifyStatic, {
      root: publicDir,
      prefix: "/",
      cacheControl: false
    });
  }

  // --- WebSocket endpoint: /ws ---------------------------------------------
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const alive = new WeakMap<WebSocket, boolean>();
  let heartbeat: ReturnType<typeof setInterval> | undefined;

  const sendSocket = (ws: WebSocket, payload: ServerMessage): boolean => {
    if (ws.readyState !== ws.OPEN) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  };

  const upgradeHandler = (request: IncomingMessage, socket: import("node:stream").Duplex, head: Buffer) => {
    let pathname = "";
    try {
      pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    } catch {
      pathname = "";
    }

    if (pathname !== "/ws") {
      socket.destroy();
      return;
    }

    // Browsers always send Origin. Reject a page from another site that opens our socket.
    const origin = request.headers.origin;
    if (origin) {
      let originHost = "";
      try {
        originHost = new URL(origin).host;
      } catch {
        originHost = "";
      }
      if (!originHost || originHost !== request.headers.host) {
        socket.destroy();
        return;
      }
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request);
    });
  };
  app.server.on("upgrade", upgradeHandler);

  wss.on("connection", (ws: WebSocket) => {
    alive.set(ws, true);
    ws.on("pong", () => alive.set(ws, true));

    const connection: Connection = {
      id: randomUUID(),
      send: (payload) => sendSocket(ws, payload),
      close: (code, reason) => {
        try {
          ws.close(code, reason);
        } catch {
          // The socket may already be closed.
        }
      }
    };

    const state: ConnectionState = service.attach(connection);

    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        sendSocket(ws, {
          type: "error",
          code: "bad_message",
          message: "Send text JSON messages only."
        });
        return;
      }
      service.handleRaw(state, data.toString());
    });

    ws.on("close", () => service.detach(state));
    ws.on("error", () => {
      // A close event follows and runs detach.
    });
  });

  heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }
  }, 30_000);
  heartbeat.unref?.();

  // preClose runs before Fastify waits for open connections. Upgraded
  // WebSockets are not tracked by the HTTP server, so they must be ended here
  // or app.close() would wait on them forever.
  app.addHook("preClose", async () => {
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = undefined;
    }
    app.server.off("upgrade", upgradeHandler);
    for (const ws of wss.clients) {
      try {
        ws.terminate();
      } catch {
        // Already closed.
      }
    }
    wss.close();
    service.shutdown();
  });

  app.addHook("onClose", async () => {
    app.server.closeAllConnections?.();
    store.close();
  });

  return { app, store, service, config };
}
