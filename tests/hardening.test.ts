import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  TestClient,
  connectClient,
  matchPair,
  solvePow,
  startTestServer,
  type TestServer
} from "./helpers.js";

describe("Phase 5 hardening", () => {
  let server: TestServer | undefined;
  const clients: TestClient[] = [];
  const headers = { Authorization: "Bearer secret" };

  afterEach(async () => {
    for (const client of clients) await client.close();
    clients.length = 0;
    if (server) await server.close();
    server = undefined;
  });

  it("asks a new session for a bot-check answer and rejects a wrong one", async () => {
    server = await startTestServer();
    const client = await TestClient.connect(server.wsUrl);
    clients.push(client);

    client.send({ type: "hello" });
    const challenge = await client.next("challenge");
    expect(challenge.difficulty).toBe(2);

    client.send({ type: "hello", pow: "wrong" });
    const retry = await client.next("challenge");
    expect(retry.challenge).not.toBe(challenge.challenge);

    client.send({ type: "hello", pow: solvePow(retry.challenge, retry.difficulty) });
    const ready = await client.next("ready");
    expect(typeof ready.token).toBe("string");

    // A saved session token resumes without a new challenge.
    const again = await TestClient.connect(server.wsUrl);
    clients.push(again);
    again.send({ type: "hello", token: ready.token });
    await again.next("ready");
    await again.expectNo("challenge", 100);
  });

  it("turns the bot check off at difficulty 0", async () => {
    server = await startTestServer({ botCheckDifficulty: 0 });
    const client = await TestClient.connect(server.wsUrl);
    clients.push(client);
    client.send({ type: "hello" });
    await client.next("ready");
    await client.expectNo("challenge", 100);
  });

  it("counts sessions, messages, blocked messages, and reports in the metrics", async () => {
    server = await startTestServer({ adminToken: "secret" });
    const pair = await matchPair(server, clients);
    pair.a.send({ type: "send", clientMsgId: "metric-msg-01", text: "hello there" });
    await pair.a.next("ack");
    pair.a.send({ type: "send", clientMsgId: "metric-msg-02", text: "you are stupid" });
    await pair.a.next("error");
    pair.b.send({ type: "report", chatId: pair.bMatched.chatId, category: "spam", note: "" });
    await pair.b.next("left");

    const overview = (await (
      await fetch(`${server.url}/api/admin/overview`, { headers })
    ).json()) as { metrics: { days: number; totals: Record<string, number> } };
    expect(overview.metrics.days).toBe(7);
    expect(overview.metrics.totals.sessions).toBe(2);
    expect(overview.metrics.totals.messages).toBe(1);
    expect(overview.metrics.totals.blocked_messages).toBe(1);
    expect(overview.metrics.totals.reports).toBe(1);
  });

  it("backs up the database to a readable file", async () => {
    server = await startTestServer();
    const pair = await matchPair(server, clients);
    pair.a.send({ type: "send", clientMsgId: "backup-msg-01", text: "kept in backup" });
    await pair.a.next("ack");

    const dir = mkdtempSync(join(tmpdir(), "bal-chat-backup-"));
    try {
      const file = join(dir, "backup.db");
      await server.store.db.backup(file);
      const Database = (await import("better-sqlite3")).default;
      const copy = new Database(file, { readonly: true });
      const row = copy.prepare("SELECT body FROM messages LIMIT 1").get() as { body: string };
      const integrity = copy.pragma("integrity_check", { simple: true });
      copy.close();
      expect(row.body).toBe("kept in backup");
      expect(integrity).toBe("ok");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles several matched chats at the same time under load", async () => {
    server = await startTestServer({ botCheckDifficulty: 1 });
    const pairCount = 8;
    const sideA: TestClient[] = [];
    const sideB: TestClient[] = [];

    for (let i = 0; i < pairCount; i += 1) {
      const a = await connectClient(server, clients);
      const b = await connectClient(server, clients);
      sideA.push(a.client);
      sideB.push(b.client);
    }

    const started = Date.now();
    for (let i = 0; i < pairCount; i += 1) {
      sideA[i]!.send({ type: "find" });
      await sideA[i]!.next("searching");
      sideB[i]!.send({ type: "find" });
      await Promise.all([sideA[i]!.next("matched"), sideB[i]!.next("matched")]);
    }

    const deliveries: Array<Promise<unknown>> = [];
    for (let i = 0; i < pairCount; i += 1) {
      for (let m = 0; m < 3; m += 1) {
        sideA[i]!.send({ type: "send", clientMsgId: `load-${i}-${m}-msg`, text: `hello ${m}` });
        deliveries.push(sideB[i]!.next("message"));
      }
    }
    await Promise.all(deliveries);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(10_000);
    await Promise.all(sideA.map((client) => client.next("ack")));
  });
});
