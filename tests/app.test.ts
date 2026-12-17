import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { connectClient, startTestServer, type TestClient, type TestServer } from "./helpers.js";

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
    expect(body.version).toBe("0.1.0");
  });

  it("serves the public chat settings", async () => {
    const response = await fetch(`${server.url}/api/config`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      protocol: number;
      maxMessageLength: number;
      reconnectGraceMs: number;
      retentionHours: number;
    };
    expect(body).toEqual({
      protocol: 1,
      maxMessageLength: 500,
      reconnectGraceMs: 1500,
      retentionHours: 24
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
});
