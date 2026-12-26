import type WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { sendSocket } from "../src/app.js";
import { startTestServer, type TestServer } from "./helpers.js";

describe("operability", () => {
  let server: TestServer | undefined;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = undefined;
    }
  });

  it("closes a slow socket when its send buffer grows too large", () => {
    const closed: Array<{ code: number; reason: string }> = [];
    let sent = false;
    const fake = {
      OPEN: 1,
      readyState: 1,
      bufferedAmount: 2 * 1024 * 1024,
      send: () => {
        sent = true;
      },
      close: (code: number, reason: string) => {
        closed.push({ code, reason });
      }
    } as unknown as WebSocket;

    expect(sendSocket(fake, { type: "online", count: 1 })).toBe(false);
    expect(sent).toBe(false);
    expect(closed).toEqual([{ code: 4008, reason: "slow_consumer" }]);
  });

  it("reports event-loop lag and memory in the admin overview", async () => {
    server = await startTestServer({ adminToken: "secret" });
    const response = await fetch(`${server.url}/api/admin/overview`, {
      headers: { Authorization: "Bearer secret" }
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      eventLoopLag: { p50Ms: number; p95Ms: number; p99Ms: number; maxMs: number };
      memory: { rssMb: number; heapUsedMb: number };
    };
    for (const key of ["p50Ms", "p95Ms", "p99Ms", "maxMs"] as const) {
      expect(typeof body.eventLoopLag[key]).toBe("number");
      expect(body.eventLoopLag[key]).toBeGreaterThanOrEqual(0);
    }
    expect(body.memory.rssMb).toBeGreaterThan(0);
    expect(body.memory.heapUsedMb).toBeGreaterThan(0);
  });

  it("deletes expired chats in bounded batches", async () => {
    server = await startTestServer();
    const now = Date.now();
    const a = server.store.createSession(now).session;
    const b = server.store.createSession(now).session;
    for (let i = 0; i < 5; i += 1) {
      const chat = server.store.createChat(a.id, b.id, null, null, now - 2_000);
      server.store.endChat(chat.id, "left", now - 1_000);
    }
    const cutoff = now - 500;

    let step = server.store.cleanupStep(cutoff, [], 2);
    expect(step.removed).toBe(2);
    expect(step.done).toBe(false);
    let total = step.removed;
    while (!step.done) {
      step = server.store.cleanupStep(cutoff, [], 2);
      expect(step.removed).toBeLessThanOrEqual(2);
      total += step.removed;
    }
    expect(total).toBe(5);
    const left = server.store.db.prepare("SELECT COUNT(*) AS count FROM chats").get() as {
      count: number;
    };
    expect(left.count).toBe(0);
  });
});
