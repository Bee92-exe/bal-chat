import { afterEach, describe, expect, it } from "vitest";
import {
  TestClient,
  connectClient,
  matchPair,
  sleep,
  solvePow,
  startTestServer,
  type TestServer
} from "./helpers.js";

describe("server reliability and traffic controls", () => {
  let server: TestServer | undefined;
  const clients: TestClient[] = [];

  afterEach(async () => {
    for (const client of clients) await client.close();
    clients.length = 0;
    if (server) await server.close();
    server = undefined;
  });

  it("auto-pauses only after reports from different seats, not sessions on one seat", async () => {
    server = await startTestServer({ autoPauseReports: 3, autoPauseWindowHours: 24 });
    const first = await matchPair(server, clients);
    const victim = first.b;
    const victimSeatId = server.store.getSession(first.bReady.sessionId)?.seatId;
    expect(victimSeatId).toBeTruthy();

    // Seed two older reports against the victim seat from two sessions of one seat.
    const reporterSeat = server.store.createSeat();
    const victimExtra = server.store.createSession().session;
    server.store.setSessionSeat(victimExtra.id, victimSeatId!);
    const seedA = server.store.createSession().session;
    const seedB = server.store.createSession().session;
    server.store.setSessionSeat(seedA.id, reporterSeat.seat.id);
    server.store.setSessionSeat(seedB.id, reporterSeat.seat.id);
    const now = Date.now();
    server.store.addReport(
      { chatId: "seed-1", reporterSession: seedA.id, reportedSession: victimExtra.id, category: "spam", note: "seed" },
      now
    );
    server.store.addReport(
      { chatId: "seed-2", reporterSession: seedB.id, reportedSession: victimExtra.id, category: "spam", note: "seed" },
      now
    );

    // The first live reporter is a second distinct seat. Total is 2, so no pause yet.
    first.a.send({ type: "report", chatId: first.aMatched.chatId, category: "spam", note: "live" });
    await first.a.next("left");
    await victim.next("partner_left");
    expect(server.store.getActiveBan(victimSeatId!)).toBeFalsy();

    victim.send({ type: "find" });
    await victim.next("searching");
    const third = await connectClient(server, clients);
    third.client.send({ type: "find" });
    const [, thirdMatched] = await Promise.all([victim.next("matched"), third.client.next("matched")]);

    // A third distinct seat reports now, so the seat pauses.
    third.client.send({ type: "report", chatId: thirdMatched.chatId, category: "harassment", note: "third" });
    await third.client.next("left");
    await victim.next("partner_left");
    const banned = await victim.next("banned");
    expect(banned.reason).toBe("auto_reports");
  });

  it("adds a penalty after a message rate violation", async () => {
    server = await startTestServer({ rateLimitMax: 2, rateLimitWindowMs: 300 });
    const pair = await matchPair(server, clients);

    pair.a.send({ type: "send", clientMsgId: "flood-msg-1", text: "one" });
    await pair.a.next("ack");
    pair.a.send({ type: "send", clientMsgId: "flood-msg-2", text: "two" });
    await pair.a.next("ack");
    pair.a.send({ type: "send", clientMsgId: "flood-msg-3", text: "three" });
    const limited = await pair.a.next("error");
    expect(limited.code).toBe("rate_limited");

    // After one quiet window only one message fits, because heat halves the bucket.
    await sleep(340);
    pair.a.send({ type: "send", clientMsgId: "flood-msg-4", text: "four" });
    await pair.a.next("ack");
    pair.a.send({ type: "send", clientMsgId: "flood-msg-5", text: "five" });
    const stillLimited = await pair.a.next("error");
    expect(stillLimited.code).toBe("rate_limited");
  });

  it("shares the message bucket across tabs on one seat", async () => {
    server = await startTestServer({ rateLimitMax: 1, rateLimitWindowMs: 60_000 });
    const first = await matchPair(server, clients);

    const secondTab = await TestClient.connect(server.wsUrl);
    clients.push(secondTab);
    const secondReady = await secondTab.hello(undefined, first.aReady.seatToken);
    expect(secondReady.sessionId).not.toBe(first.aReady.sessionId);

    const partner = await connectClient(server, clients);
    secondTab.send({ type: "find" });
    await secondTab.next("searching");
    partner.client.send({ type: "find" });
    await Promise.all([secondTab.next("matched"), partner.client.next("matched")]);

    first.a.send({ type: "send", clientMsgId: "tab-one-1", text: "one" });
    await first.a.next("ack");
    secondTab.send({ type: "send", clientMsgId: "tab-two-1", text: "two" });
    const limited = await secondTab.next("error");
    expect(limited.code).toBe("rate_limited");
  });

  it("holds a reporter out of the queue for the report cooldown", async () => {
    server = await startTestServer({ reportCooldownMs: 200 });
    const pair = await matchPair(server, clients);

    pair.a.send({ type: "report", chatId: pair.aMatched.chatId, category: "spam", note: "" });
    await pair.a.next("left");
    pair.a.send({ type: "find" });
    const cooldown = await pair.a.next("error");
    expect(cooldown.code).toBe("rate_limited");

    await sleep(230);
    pair.a.send({ type: "find" });
    await pair.a.next("searching");
  });

  it("never pairs two tabs of the same seat", async () => {
    server = await startTestServer();
    const first = await connectClient(server, clients);

    const secondTab = await TestClient.connect(server.wsUrl);
    clients.push(secondTab);
    await secondTab.hello(undefined, first.ready.seatToken);

    first.client.send({ type: "find" });
    await first.client.next("searching");
    secondTab.send({ type: "find" });
    await secondTab.next("searching");
    await first.client.expectNo("matched", 120);
    await secondTab.expectNo("matched", 120);

    const other = await connectClient(server, clients);
    other.client.send({ type: "find" });
    await Promise.all([first.client.next("matched"), other.client.next("matched")]);
  });

  it("writes a burst of messages through the bounded write queue", async () => {
    server = await startTestServer({ writeQueueLimit: 2 });
    const pair = await matchPair(server, clients);

    for (let i = 0; i < 12; i += 1) {
      pair.a.send({ type: "send", clientMsgId: `burst-msg-${i}`, text: `message ${i}` });
    }
    for (let i = 0; i < 12; i += 1) {
      await pair.a.next("ack");
      await pair.b.next("message");
    }

    const rows = server.store.db
      .prepare("SELECT body FROM messages ORDER BY seq")
      .all() as Array<{ body: string }>;
    expect(rows.map((row) => row.body)).toEqual(
      Array.from({ length: 12 }, (_, i) => `message ${i}`)
    );
    const batches = server.store.getMetrics(7).totals.write_batches ?? 0;
    expect(batches).toBeGreaterThanOrEqual(1);
  });

  it("caps the waiting queue and frees a slot when someone leaves it", async () => {
    server = await startTestServer({ maxQueueSize: 1 });
    const first = await connectClient(server, clients);
    first.client.send({ type: "find" });
    await first.client.next("searching");

    const second = await connectClient(server, clients);
    second.client.send({ type: "find" });
    const full = await second.client.next("error");
    expect(full.code).toBe("server_busy");
    await second.client.expectNo("searching", 80);

    first.client.send({ type: "cancel_find" });
    await first.client.next("idle");
    second.client.send({ type: "find" });
    await second.client.next("searching");
  });

  it("raises the bot-check cost for an IP that sends wrong answers", async () => {
    server = await startTestServer();
    const client = await TestClient.connect(server.wsUrl);
    clients.push(client);

    client.send({ type: "hello" });
    const first = await client.next("challenge");
    expect(first.difficulty).toBe(2);

    client.send({ type: "hello", pow: "wrong" });
    const second = await client.next("challenge");
    expect(second.difficulty).toBe(2);

    client.send({ type: "hello", pow: "wrong" });
    const third = await client.next("challenge");
    expect(third.difficulty).toBe(3);

    client.send({ type: "hello", pow: solvePow(third.challenge, third.difficulty) });
    const ready = await client.next("ready");
    expect(typeof ready.token).toBe("string");
  });

  it("keeps a backup-code lock across idle session eviction", async () => {
    const localServer = await startTestServer({ reconnectGraceMs: 120, rateLimitWindowMs: 120 });
    try {
      const first = await connectClient(localServer, []);
      first.client.send({ type: "backup_code_create" });
      const code = (await first.client.next("backup_code")).code;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        first.client.send({ type: "backup_redeem", code: "AAAA-BBBB-CCCC-DDDD" });
        await first.client.next("error", (m) => m.code === "bad_code");
      }
      await first.client.close();
      // Idle session state is evicted after max(graceMs, rateLimitWindowMs).
      await sleep(450);

      const again = await connectClient(localServer, [], first.ready.token);
      again.client.send({ type: "backup_redeem", code });
      const locked = await again.client.next("error", (m) => m.code === "bad_code");
      expect(locked.message).toContain("Too many tries");
      await again.client.close();
    } finally {
      await localServer.close();
    }
  });
});
