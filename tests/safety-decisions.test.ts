import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { matchPair, startTestServer, type TestClient, type TestServer } from "./helpers.js";

const DAY = 24 * 60 * 60 * 1000;

describe("Phase C safety decisions", () => {
  let server: TestServer;
  let clients: TestClient[] = [];
  let tempDirs: string[] = [];

  beforeEach(async () => {
    server = await startTestServer();
    clients = [];
  });

  afterEach(async () => {
    for (const client of clients) await client.close();
    clients = [];
    await server.close();
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
    tempDirs = [];
  });

  it("keeps report snapshots off by default and rejects a non-boolean choice", async () => {
    const pair = await matchPair(server, clients);
    pair.b.send({ type: "send", clientMsgId: "snap-default-1", text: "something rude" });
    await pair.a.next("message");

    pair.a.ws.send(
      JSON.stringify({
        type: "report",
        chatId: pair.aMatched.chatId,
        category: "harassment",
        note: "bad choice",
        includeSnapshot: "yes"
      })
    );
    const bad = await pair.a.next("error");
    expect(bad.code).toBe("bad_message");

    pair.a.send({
      type: "report",
      chatId: pair.aMatched.chatId,
      category: "harassment",
      note: "off",
      includeSnapshot: true
    });
    await pair.a.next("left");
    const row = server.store.db.prepare("SELECT snapshot FROM reports").get() as {
      snapshot: string | null;
    };
    expect(row.snapshot).toBeNull();
  });

  it("attaches the last messages only when the reporter asks and the feature is on", async () => {
    await server.close();
    server = await startTestServer({ reportSnapshotEnabled: true, adminToken: "secret" });
    const pair = await matchPair(server, clients);
    pair.b.send({ type: "send", clientMsgId: "snap-msg-0001", text: "first from them" });
    await pair.a.next("message");
    pair.a.send({ type: "send", clientMsgId: "snap-msg-0002", text: "reply from me" });
    await pair.b.next("message");

    pair.a.send({
      type: "report",
      chatId: pair.aMatched.chatId,
      category: "harassment",
      note: "with snapshot",
      includeSnapshot: true
    });
    await pair.a.next("left");

    const expected = [
      { seq: 1, from: "reported", text: "first from them" },
      { seq: 2, from: "reporter", text: "reply from me" }
    ];
    const response = await fetch(`${server.url}/api/admin/reports`, {
      headers: { Authorization: "Bearer secret" }
    });
    const body = (await response.json()) as { reports: Array<{ snapshot: unknown }> };
    expect(body.reports[0]!.snapshot).toEqual(expected);
  });

  it("does not attach a snapshot when the reporter does not ask", async () => {
    await server.close();
    server = await startTestServer({ reportSnapshotEnabled: true });
    const pair = await matchPair(server, clients);
    pair.b.send({ type: "send", clientMsgId: "snap-no-consent", text: "message" });
    await pair.a.next("message");
    pair.a.send({ type: "report", chatId: pair.aMatched.chatId, category: "spam", note: "no consent" });
    await pair.a.next("left");
    const row = server.store.db.prepare("SELECT snapshot FROM reports").get() as {
      snapshot: string | null;
    };
    expect(row.snapshot).toBeNull();
  });

  it("clears report snapshots after 7 days but keeps the report for 30 days", async () => {
    const now = Date.now();
    const a = server.store.createSession(now).session;
    const b = server.store.createSession(now).session;
    const snapshot = [{ seq: 1, from: "reporter" as const, text: "old message" }];
    server.store.addReportWithBlock(
      {
        chatId: "chat-snap-old",
        reporterSession: a.id,
        reportedSession: b.id,
        category: "spam",
        note: "old",
        snapshot
      },
      a.id,
      b.id,
      now - 8 * DAY
    );
    server.store.addReportWithBlock(
      {
        chatId: "chat-snap-new",
        reporterSession: a.id,
        reportedSession: b.id,
        category: "spam",
        note: "new",
        snapshot
      },
      a.id,
      b.id,
      now - 2 * DAY
    );

    server.store.cleanup(now - DAY);
    const reports = server.store.getReports();
    const old = reports.find((report) => report.note === "old");
    const fresh = reports.find((report) => report.note === "new");
    expect(old?.snapshot).toBeNull();
    expect(fresh?.snapshot).toEqual(snapshot);

    // A corrupt or legacy snapshot value must not break the reports list.
    server.store.db
      .prepare("UPDATE reports SET snapshot = ? WHERE note = 'new'")
      .run(JSON.stringify([{ seq: "x", from: "nobody", text: 42 }, "junk"]));
    const afterCorrupt = server.store.getReports().find((report) => report.note === "new");
    expect(afterCorrupt?.snapshot).toBeNull();
  });

  it("loads custom moderation words from a startup file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bal-words-"));
    tempDirs.push(dir);
    const file = join(dir, "words.txt");
    writeFileSync(
      file,
      ["# custom rules", "", "severe: severewordx", "plainabuse", "abuse: jerkwordx", "x".repeat(101), ""].join("\n")
    );
    await server.close();
    server = await startTestServer({ moderationWordsFile: file });
    const pair = await matchPair(server, clients);

    pair.a.send({ type: "send", clientMsgId: "words-abuse-1", text: "you plainabuse person" });
    const blocked = await pair.a.next("error");
    expect(blocked.code).toBe("blocked_content");
    expect(blocked.message).toContain("Warning 1 of 3");
    const strikes = server.store.db.prepare("SELECT category FROM strikes").all() as Array<{
      category: string;
    }>;
    expect(strikes.map((row) => row.category)).toEqual(["abuse"]);

    pair.a.send({ type: "send", clientMsgId: "words-severe-1", text: "severewordx now" });
    const severe = await pair.a.next("error");
    expect(severe.code).toBe("blocked_content");
    const banned = await pair.a.next("banned");
    expect(banned.until).toBeGreaterThan(Date.now());
  });

  it("lets an admin edit custom moderation words live and rejects bad input", async () => {
    await server.close();
    server = await startTestServer({ adminToken: "secret" });
    const headers = { Authorization: "Bearer secret", "Content-Type": "application/json" };

    const invalid = await fetch(`${server.url}/api/admin/settings`, {
      method: "POST",
      headers,
      body: JSON.stringify({ moderation_words: { severe: "not an array", abuse: [] } })
    });
    expect(invalid.status).toBe(400);
    const invalidBody = (await invalid.json()) as { error: string };
    expect(invalidBody.error).toContain("moderation_words.severe");

    const saved = await fetch(`${server.url}/api/admin/settings`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        moderation_words: { severe: ["threatwordx"], abuse: ["jerkwordx", " jerkwordx "] }
      })
    });
    expect(saved.status).toBe(200);

    const overview = (await (
      await fetch(`${server.url}/api/admin/overview`, { headers })
    ).json()) as { moderationWords: { severe: string[]; abuse: string[] } };
    expect(overview.moderationWords).toEqual({ severe: ["threatwordx"], abuse: ["jerkwordx"] });

    const pair = await matchPair(server, clients);
    pair.a.send({ type: "send", clientMsgId: "live-words-001", text: "you jerkwordx" });
    const blocked = await pair.a.next("error");
    expect(blocked.code).toBe("blocked_content");

    pair.a.send({ type: "send", clientMsgId: "live-words-002", text: "threatwordx" });
    const severe = await pair.a.next("error");
    expect(severe.code).toBe("blocked_content");
    const banned = await pair.a.next("banned");
    expect(banned.until).toBeGreaterThan(Date.now());
  });

  it("keeps admin rules when the startup file already holds 500 per tier", async () => {
    // Distinct rules with no repeated letters, so normalisation cannot
    // collapse two of them into one.
    const syllables = [..."bcdfghjklmnpqrstvwxz"].flatMap((consonant) =>
      [..."aeiou"].map((vowel) => consonant + vowel)
    );
    const rule = (index: number): string =>
      `zx${syllables[index % syllables.length]}${syllables[Math.floor(index / syllables.length)]}qx`;
    const dir = mkdtempSync(join(tmpdir(), "bal-words-full-"));
    tempDirs.push(dir);
    const file = join(dir, "words.txt");
    writeFileSync(
      file,
      [
        ...Array.from({ length: 500 }, (_, index) => `abuse: ${rule(index)}`),
        ...Array.from({ length: 500 }, (_, index) => `severe: ${rule(index)}`)
      ].join("\n")
    );
    await server.close();
    server = await startTestServer({ moderationWordsFile: file, adminToken: "secret" });
    const headers = { Authorization: "Bearer secret", "Content-Type": "application/json" };
    const saved = await fetch(`${server.url}/api/admin/settings`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        moderation_words: { severe: ["threatwordx"], abuse: ["jerkwordx"] }
      })
    });
    expect(saved.status).toBe(200);

    // The validated admin rules must stay active next to the full
    // startup lists, not be discarded by a combined-list cap.
    const pair = await matchPair(server, clients);
    pair.a.send({ type: "send", clientMsgId: "full-words-001", text: "you jerkwordx" });
    const blocked = await pair.a.next("error");
    expect(blocked.code).toBe("blocked_content");
    expect(blocked.message).toContain("Warning 1 of 3");

    pair.a.send({ type: "send", clientMsgId: "full-words-002", text: "threatwordx" });
    const severe = await pair.a.next("error");
    expect(severe.code).toBe("blocked_content");
    const banned = await pair.a.next("banned");
    expect(banned.until).toBeGreaterThan(Date.now());
  });

  it("accepts maximum-size word lists through the settings body limit", async () => {
    await server.close();
    server = await startTestServer({ adminToken: "secret" });
    const headers = { Authorization: "Bearer secret", "Content-Type": "application/json" };
    // 500 rules of 100 codepoints per list, mostly Bangla (3 bytes per
    // codepoint in UTF-8): far past the 64 KiB global body cap, but
    // inside what the validator permits.
    const syllables = [..."bcdfghjklmnpqrstvwxz"].flatMap((consonant) =>
      [..."aeiou"].map((vowel) => consonant + vowel)
    );
    const maxRule = (index: number): string => {
      const prefix = `zx${syllables[index % syllables.length]}${syllables[Math.floor(index / syllables.length)]}qx`;
      return prefix + "অ".repeat(100 - prefix.length);
    };
    const body = JSON.stringify({
      moderation_words: {
        severe: Array.from({ length: 500 }, (_, index) => maxRule(index)),
        abuse: Array.from({ length: 500 }, (_, index) => maxRule(index))
      }
    });
    expect(Buffer.byteLength(body)).toBeGreaterThan(64 * 1024);

    // Auth runs before the larger body is parsed.
    const unauthenticated = await fetch(`${server.url}/api/admin/settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body
    });
    expect(unauthenticated.status).toBe(401);

    const saved = await fetch(`${server.url}/api/admin/settings`, {
      method: "POST",
      headers,
      body
    });
    expect(saved.status).toBe(200);
    const overview = (await (
      await fetch(`${server.url}/api/admin/overview`, { headers })
    ).json()) as { moderationWords: { severe: string[]; abuse: string[] } };
    expect(overview.moderationWords.severe).toHaveLength(500);
    expect(overview.moderationWords.abuse).toHaveLength(500);

    // Other routes keep the smaller global cap.
    const otherRoute = await fetch(`${server.url}/api/admin/appeals/some-id`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "lift", padding: "x".repeat(100_000) })
    });
    expect(otherRoute.status).toBe(413);
  });
});
