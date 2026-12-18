import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { connectClient, startTestServer, type TestClient, type TestServer } from "./helpers.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("retention cleanup", () => {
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

  it("keeps reports for their own 30-day window, not the chat window", () => {
    const now = Date.now();
    const a = server.store.createSession(now).session;
    const b = server.store.createSession(now).session;

    server.store.addReportWithBlock(
      { chatId: "chat-old", reporterSession: a.id, reportedSession: b.id, category: "spam", note: "kept" },
      a.id,
      b.id,
      now - 2 * DAY
    );
    server.store.addReportWithBlock(
      { chatId: "chat-ancient", reporterSession: a.id, reportedSession: b.id, category: "spam", note: "dropped" },
      a.id,
      b.id,
      now - 31 * DAY
    );

    server.store.cleanup(now - 24 * HOUR);

    const notes = server.store.db.prepare("SELECT note FROM reports ORDER BY note").all() as Array<{
      note: string;
    }>;
    expect(notes.map((row) => row.note)).toEqual(["kept"]);
  });

  it("keeps pause history for the 30-day escalation window", () => {
    const now = Date.now();
    const { session } = server.store.createSession(now);
    // Expired 25 days ago: outside chat retention, inside the escalation lookback.
    server.store.createBan(session.id, session.id, "abuse", now - 25 * DAY + 30 * 60 * 1000, now - 25 * DAY);
    // Expired 31 days ago: outside the escalation lookback.
    server.store.createBan(session.id, session.id, "abuse", now - 31 * DAY, now - 31 * DAY - 60_000);

    server.store.cleanup(now - 24 * HOUR);

    const bans = server.store.db.prepare("SELECT COUNT(*) AS count FROM bans").get() as { count: number };
    expect(bans.count).toBe(1);
  });

  it("never deletes a session that still has a live socket", async () => {
    const connected = await connectClient(server, clients);
    const sessionId = connected.ready.sessionId;
    const future = Date.now() + 48 * HOUR;

    server.store.cleanup(future, server.service.getConnectedSessionIds());
    let row = server.store.db.prepare("SELECT id FROM sessions WHERE id = ?").get(sessionId);
    expect(row).toBeDefined();

    server.store.cleanup(future);
    row = server.store.db.prepare("SELECT id FROM sessions WHERE id = ?").get(sessionId);
    expect(row).toBeUndefined();
  });
});
