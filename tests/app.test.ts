import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  TestClient,
  connectClient,
  sleep,
  startTestServer,
  type TestServer
} from "./helpers.js";

describe("HTTP app", () => {
  let server: TestServer;
  let clients: TestClient[] = [];

  beforeEach(async () => {
    server = await startTestServer();
  });

  afterEach(async () => {
    for (const client of clients) await client.close();
    clients = [];
    await server.close();
  });

  it("serves a health check with the service name and version", async () => {
    const response = await fetch(`${server.url}/api/health`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; name: string; version: string };
    expect(body.ok).toBe(true);
    expect(body.name).toBe("BAL-Chat");
    expect(body.version).toBe("0.2.0");
  });

  it("serves the public chat settings", async () => {
    const response = await fetch(`${server.url}/api/config`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      protocol: number;
      maxMessageLength: number;
      maxRawMessageLength: number;
      reconnectGraceMs: number;
      retentionHours: number;
      reportSnapshotEnabled: boolean;
    };
    expect(body).toEqual({
      protocol: 1,
      maxMessageLength: 500,
      maxRawMessageLength: 16 * 1024,
      reconnectGraceMs: 1500,
      retentionHours: 24,
      reportSnapshotEnabled: false
    });
  });

  it("sends conservative security headers", async () => {
    const response = await fetch(`${server.url}/api/health`);
    const csp = response.headers.get("content-security-policy");
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("rejects a WebSocket upgrade from another origin and accepts the same host", async () => {
    const rejected = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(server.wsUrl, { origin: "https://evil.example" });
      const timer = setTimeout(() => resolve(false), 1000);
      const done = () => {
        clearTimeout(timer);
        resolve(true);
      };
      ws.on("close", done);
      ws.on("error", done);
    });
    expect(rejected).toBe(true);

    const { client } = await connectClient(server, clients);
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
  });

  it("serves shareable safety and privacy pages with the shared stylesheet", async () => {
    const safety = await fetch(`${server.url}/safety`);
    expect(safety.status).toBe(200);
    expect(safety.headers.get("content-type")).toContain("text/html");
    expect(safety.headers.get("content-security-policy")).toContain("default-src 'self'");
    const safetyHtml = await safety.text();
    expect(safetyHtml).toContain("Staying safe with a stranger");
    expect(safetyHtml).toContain('href="/safety/style.css"');
    expect(safetyHtml).toContain('href="/safety/privacy"');

    const privacy = await fetch(`${server.url}/safety/privacy`);
    expect(privacy.status).toBe(200);
    const privacyHtml = await privacy.text();
    expect(privacyHtml).toContain("What we keep");
    expect(privacyHtml).toContain('href="/safety"');

    const styles = await fetch(`${server.url}/safety/style.css`);
    expect(styles.status).toBe(200);
    expect(styles.headers.get("content-type")).toContain("text/css");
  });

  it("closes promptly while a WebSocket client is still connected", async () => {
    await connectClient(server, clients);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const closed = await Promise.race([
      server.close().then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), 1500);
      })
    ]);
    if (timer) clearTimeout(timer);
    expect(closed).toBe(true);
  });

  it("reclaims in-memory session state after a socket disconnects", async () => {
    const fast = await startTestServer({ reconnectGraceMs: 150, rateLimitWindowMs: 100 });
    try {
      const first = await TestClient.connect(fast.wsUrl);
      const ready = await first.hello();
      await first.close();
      await sleep(500);

      const sessions = (fast.service as unknown as { sessions: Map<string, unknown> }).sessions;
      expect(sessions.size).toBe(0);

      const again = await TestClient.connect(fast.wsUrl);
      const secondReady = await again.hello(ready.token);
      expect(secondReady.sessionId).toBe(ready.sessionId);
      await again.close();
    } finally {
      await fast.close();
    }
  });
});
