import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { connectClient, matchPair, startTestServer, type TestClient, type TestServer } from "./helpers.js";

describe("Phase 4 operations", () => {
  let server: TestServer;
  let clients: TestClient[] = [];
  const headers = { Authorization: "Bearer secret", "Content-Type": "application/json" };

  beforeEach(async () => {
    server = await startTestServer({ adminToken: "secret" });
  });

  afterEach(async () => {
    for (const client of clients) await client.close();
    clients = [];
    await server.close();
  });

  async function setSettings(body: Record<string, unknown>): Promise<void> {
    const response = await fetch(`${server.url}/api/admin/settings`, {
      method: "POST",
      headers,
      body: JSON.stringify(body)
    });
    expect(response.status).toBe(200);
  }

  it("pauses and resumes the matching queue from live settings", async () => {
    const first = await connectClient(server, clients);
    first.client.send({ type: "find" });
    await first.client.next("searching");

    await setSettings({ queue_paused: true });
    await first.client.next("idle");

    const second = await connectClient(server, clients);
    second.client.send({ type: "find" });
    const error = await second.client.next("error");
    expect(error.code).toBe("queue_paused");

    const overview = (await (
      await fetch(`${server.url}/api/admin/overview`, { headers })
    ).json()) as { queuePaused: boolean; settings: { queuePaused: boolean } };
    expect(overview.queuePaused).toBe(true);
    expect(overview.settings.queuePaused).toBe(true);

    await setSettings({ queue_paused: false });
    second.client.send({ type: "find" });
    await second.client.next("searching");
    first.client.send({ type: "find" });
    await Promise.all([first.client.next("matched"), second.client.next("matched")]);
  });

  it("auto-pauses a seat after reports from enough different seats", async () => {
    await server.close();
    server = await startTestServer({
      adminToken: "secret",
      autoPauseReports: 2,
      autoPauseWindowHours: 24
    });

    const first = await matchPair(server, clients);
    first.a.send({ type: "report", chatId: first.aMatched.chatId, category: "spam", note: "one" });
    await first.a.next("left");
    const victim = first.b;
    await victim.next("partner_left");

    victim.send({ type: "find" });
    await victim.next("searching");
    const second = await connectClient(server, clients);
    second.client.send({ type: "find" });
    const [victimMatched, secondMatched] = await Promise.all([
      victim.next("matched"),
      second.client.next("matched")
    ]);
    const chatId = secondMatched.chatId;
    expect(victimMatched.chatId).toBe(chatId);

    second.client.send({ type: "report", chatId, category: "harassment", note: "two" });
    await second.client.next("left");
    await victim.next("partner_left");
    const banned = await victim.next("banned");
    expect(banned.reason).toBe("auto_reports");
    expect(banned.until).toBeGreaterThan(Date.now());

    const overview = (await (
      await fetch(`${server.url}/api/admin/overview`, { headers })
    ).json()) as {
      audit: Array<{ action: string; actor: string }>;
      metrics: { totals: Record<string, number> };
    };
    expect(overview.audit.some((entry) => entry.action === "auto_pause" && entry.actor === "system")).toBe(true);
    expect(overview.metrics.totals.reports).toBeGreaterThanOrEqual(2);
    expect(overview.metrics.totals.bans).toBeGreaterThanOrEqual(1);
  });

  it("applies live speed controls to message sending", async () => {
    await setSettings({ rate_limit_max: 1, rate_limit_window_ms: 60_000 });
    const pair = await matchPair(server, clients);

    pair.a.send({ type: "send", clientMsgId: "speed-msg-01", text: "one" });
    await pair.a.next("ack");
    pair.a.send({ type: "send", clientMsgId: "speed-msg-02", text: "two" });
    const limited = await pair.a.next("error");
    expect(limited.code).toBe("rate_limited");

    await setSettings({ rate_limit_max: 50 });
    pair.a.send({ type: "send", clientMsgId: "speed-msg-02", text: "two" });
    await pair.a.next("ack");
  });

  it("writes structured audit entries for admin actions", async () => {
    await setSettings({ strike_limit: 2, queue_paused: true });
    const overview = (await (
      await fetch(`${server.url}/api/admin/overview`, { headers })
    ).json()) as {
      audit: Array<{ action: string; actor: string; detail: Record<string, unknown>; at: number }>;
    };
    const entry = overview.audit.find((item) => item.action === "settings.update");
    expect(entry).toBeDefined();
    expect(entry?.actor).toBe("admin");
    expect(entry?.detail.strike_limit).toBe("2");
    expect(entry?.detail.queue_paused).toBe("true");
    expect(typeof entry?.at).toBe("number");
  });

  it("rejects bad values for the new live settings", async () => {
    for (const body of [
      { queue_paused: "yes" },
      { auto_pause_reports: 21 },
      { auto_pause_window_hours: 0 },
      { rate_limit_max: 0 },
      { rate_limit_window_ms: 500 }
    ]) {
      const response = await fetch(`${server.url}/api/admin/settings`, {
        method: "POST",
        headers,
        body: JSON.stringify(body)
      });
      expect(response.status).toBe(400);
    }
  });
});
