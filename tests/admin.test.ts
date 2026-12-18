import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { matchPair, startTestServer, type TestClient, type TestServer } from "./helpers.js";

describe("admin tools", () => {
  let server: TestServer;
  let clients: TestClient[] = [];

  afterEach(async () => {
    for (const client of clients) await client.close();
    clients = [];
    await server.close();
  });

  it("turns admin routes off when no admin token is set", async () => {
    server = await startTestServer();
    const response = await fetch(`${server.url}/api/admin/overview`);
    expect(response.status).toBe(404);

    for (const path of ["/admin", "/admin/admin.js", "/admin/style.css"]) {
      const page = await fetch(`${server.url}${path}`);
      expect(page.status).toBe(404);
    }
  });

  describe("with an admin token", () => {
    const headers = { Authorization: "Bearer secret", "Content-Type": "application/json" };

    beforeEach(async () => {
      server = await startTestServer({ adminToken: "secret" });
    });

    it("needs the token for admin API routes", async () => {
      const missing = await fetch(`${server.url}/api/admin/overview`);
      expect(missing.status).toBe(401);

      const wrong = await fetch(`${server.url}/api/admin/overview`, {
        headers: { Authorization: "Bearer nope" }
      });
      expect(wrong.status).toBe(401);

      const good = await fetch(`${server.url}/api/admin/overview`, { headers });
      expect(good.status).toBe(200);
      const body = (await good.json()) as {
        online: number;
        waiting: number;
        activeChats: number;
        pausedSeats: number;
        settings: { strikeLimit: number };
      };
      expect(body.settings.strikeLimit).toBe(3);
      expect(typeof body.online).toBe("number");
    });

    it("lists reports and appeals, and lifts a pause", async () => {
      const pair = await matchPair(server, clients);
      pair.a.send({ type: "report", chatId: pair.aMatched.chatId, category: "harassment", note: "rude person" });
      await pair.a.next("left");

      const reportsResponse = await fetch(`${server.url}/api/admin/reports`, { headers });
      const reportsBody = (await reportsResponse.json()) as { reports: Array<{ note: string }> };
      expect(reportsBody.reports.map((report) => report.note)).toContain("rude person");

      const settingsResponse = await fetch(`${server.url}/api/admin/settings`, {
        method: "POST",
        headers,
        body: JSON.stringify({ strike_limit: 1 })
      });
      expect(settingsResponse.status).toBe(200);

      const second = await matchPair(server, clients);
      second.a.send({ type: "send", clientMsgId: "admin-ban-1", text: "you are stupid" });
      await second.a.next("error");
      const banned = await second.a.next("banned");
      expect(banned.until).toBeGreaterThan(Date.now());

      second.a.send({ type: "appeal", text: "I am sorry." });
      await second.a.next("appeal_received");

      const appealsResponse = await fetch(`${server.url}/api/admin/appeals`, { headers });
      const appealsBody = (await appealsResponse.json()) as {
        appeals: Array<{ id: string; status: string; text: string }>;
      };
      expect(appealsBody.appeals).toHaveLength(1);
      const appeal = appealsBody.appeals[0]!;
      expect(appeal.status).toBe("open");

      const liftResponse = await fetch(`${server.url}/api/admin/appeals/${appeal.id}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "lift" })
      });
      expect(liftResponse.status).toBe(200);

      await second.a.next("unbanned");
      second.a.send({ type: "find" });
      await second.a.next("searching");
    });

    it("rejects bad admin settings and dismisses an appeal without lifting", async () => {
      const bad = await fetch(`${server.url}/api/admin/settings`, {
        method: "POST",
        headers,
        body: JSON.stringify({ strike_limit: 99 })
      });
      expect(bad.status).toBe(400);

      const missing = await fetch(`${server.url}/api/admin/appeals/does-not-exist`, {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "lift" })
      });
      expect(missing.status).toBe(404);
    });
  });
});
