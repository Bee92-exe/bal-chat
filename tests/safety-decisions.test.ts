import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { matchPair, startTestServer, type TestClient, type TestServer } from "./helpers.js";
import { ADMIN_SCRIPT, ADMIN_STYLES } from "../src/admin-pages.js";
import {
  moderateText,
  parseModerationWordFile,
  validateWordLists
} from "../src/moderation.js";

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
  it("rejects collapsed custom rules, ignores empty file prefixes, and catches separator evasions", async () => {
    // A rule that normalises to one Latin letter/digit ("kkk" -> "k",
    // "111" -> "i" through the leet map, styled letters through NFKC)
    // would flag normal Banglish, so both ingestion paths reject it
    // with a clear error instead of saving or silently dropping it.
    for (const rule of ["kkk", "111", "\u{1d40b}\u{1d40b}\u{1d40b}"]) {
      const rejected = validateWordLists({ severe: [rule], abuse: [] });
      expect(rejected.ok).toBe(false);
      if (!rejected.ok) expect(rejected.error).toContain("moderation_words.severe");
      expect(() => parseModerationWordFile(`severe: ${rule}`)).toThrow(
        /would match almost any message/
      );
    }
    // Short Bangla rules and a two-word phrase stay allowed.
    expect(validateWordLists({ severe: ["\u09ae\u09be\u0997\u09bf"], abuse: ["k k"] }).ok).toBe(true);
    expect(moderateText("kemon acho", { severe: ["kkk"], abuse: [] })).toBeNull();

    // Empty prefixed lines are skipped, not literal rules.
    expect(parseModerationWordFile("severe:\nabuse:\n")).toEqual({
      severe: [],
      abuse: []
    });
    expect(
      parseModerationWordFile("Severe:  \nsevere: threatwordx\nplainabuse\nsevere")
    ).toEqual({ severe: ["threatwordx"], abuse: ["plainabuse", "severe"] });
    expect(moderateText("severe weather today")).toBeNull();

    // Inserted punctuation inside a configured word no longer
    // bypasses it, while real word boundaries still protect normal
    // text and short separated forms stay unflagged.
    const custom = { severe: ["suicide"], abuse: [] };
    expect(moderateText("sui-cide", custom)?.tier).toBe(3);
    expect(moderateText("sui.cide", custom)?.tier).toBe(3);
    expect(moderateText("s u i c i d e", custom)?.tier).toBe(3);
    expect(moderateText("sui cider", custom)).toBeNull();
    expect(moderateText("kemon acho, bhalo achi", custom)).toBeNull();
    expect(moderateText("\u0986\u09ae\u09bf \u09ad\u09be\u09b2\u09cb \u0986\u099b\u09bf", custom)).toBeNull();
    expect(moderateText("f-uck")?.tier).toBe(2);
    expect(moderateText("killyourself")?.tier).toBe(3);
    expect(moderateText("k y s")).toBeNull();
    expect(moderateText("grape juice")).toBeNull();

    // Typed whitespace is an ordinary word boundary: normal Banglish
    // whose words happen to spell a rule when joined stays unflagged,
    // while punctuation-inserted and spelled-out forms still match.
    expect(moderateText("ami rap e valo")).toBeNull();
    expect(moderateText("gan du ta sundor")).toBeNull();
    expect(moderateText("sui cide", custom)).toBeNull();
    expect(moderateText("sui-cides", custom)).toBeNull();
    expect(moderateText("gan, du ta sundor")).toBeNull();

    // A Bangla letter beside a Latin rule is a boundary, for single
    // words and phrases alike, while a Latin letter before the rule
    // or an intervening Bangla word keeps normal text unflagged.
    expect(moderateText("আrape")?.tier).toBe(3);
    expect(moderateText("rapeআ")?.tier).toBe(3);
    expect(moderateText("go dieবাংলা")?.tier).toBe(3);
    expect(moderateText("আgo die")?.tier).toBe(3);
    expect(moderateText("আgrape juice")).toBeNull();
    expect(moderateText("go বাংলা die")).toBeNull();
    expect(moderateText("go আdie")).toBeNull();

    // Punctuation beside a separated Latin form is a boundary, so a
    // neighbouring word does not hide it, and a phrase word split by
    // punctuation still matches.
    expect(moderateText("hey,f-uck")?.tier).toBe(2);
    expect(moderateText("f-uck,hello")?.tier).toBe(2);
    expect(moderateText("hey, f-uck")?.tier).toBe(2);
    expect(moderateText("go di-e")?.tier).toBe(3);
    expect(moderateText("go di.e.e")?.tier).toBe(3);
    expect(moderateText("ki-ll yourself")?.tier).toBe(3);
    expect(moderateText("f-uuuck")?.tier).toBe(2);

    // Ordinary Bangla punctuation is never joined away into a rule,
    // while punctuation inserted inside a Bangla word still matches
    // as a whole bounded candidate, including inside a phrase. A
    // suffix after a split form stays unflagged, as with Latin.
    expect(moderateText("মা,গিয়েছি")).toBeNull();
    expect(moderateText("মা, গিয়েছি")).toBeNull();
    expect(moderateText("ধর্.ষণ")?.tier).toBe(3);
    expect(moderateText("আমি,ধর্.ষণ")?.tier).toBe(3);
    expect(moderateText("মেরে,ফেলব")?.tier).toBe(3);
    expect(moderateText("মে.রে ফেলব")?.tier).toBe(3);
    expect(moderateText("মে.রে ফেলবো")?.tier).toBe(3);
    expect(moderateText("ধর্.ষণকারী")).toBeNull();

    // A mixed-script custom rule keeps its punctuation-split
    // coverage across the bare script change inside the rule, in
    // either direction and inside a phrase, while typed whitespace
    // and a suffix after the split form stay unflagged.
    const mixed = { severe: ["মাদারchod"], abuse: [] };
    expect(moderateText("মাদারchod", mixed)?.tier).toBe(3);
    expect(moderateText("মা.দারchod", mixed)?.tier).toBe(3);
    expect(moderateText("মাদার.chod", mixed)?.tier).toBe(3);
    expect(moderateText("মা.দার.chod", mixed)?.tier).toBe(3);
    expect(moderateText("hey,মা.দারchod", mixed)?.tier).toBe(3);
    expect(moderateText("মা দারchod", mixed)).toBeNull();
    expect(moderateText("মা.দারchodx", mixed)).toBeNull();
    expect(moderateText("মা.দারcho", mixed)).toBeNull();
    const mixedReverse = { severe: ["chodমাদার"], abuse: [] };
    expect(moderateText("chodমা.দার", mixedReverse)?.tier).toBe(3);
    expect(moderateText("chod.মাদার", mixedReverse)?.tier).toBe(3);
    const mixedPhrase = { severe: ["মাদারchod bolo"], abuse: [] };
    expect(moderateText("মা.দারchod bolo", mixedPhrase)?.tier).toBe(3);
    expect(moderateText("মা দারchod bolo", mixedPhrase)).toBeNull();

    // A bare script change alone never separates phrase tokens, in
    // either direction or before a following token. The spaced and
    // dotted controls confirm each rule is active, so the joined
    // form staying unflagged is the guard, not a dead rule.
    const scriptPhrase = { severe: ["মা chod"], abuse: [] };
    expect(moderateText("মা chod", scriptPhrase)?.tier).toBe(3);
    expect(moderateText("মা.chod", scriptPhrase)?.tier).toBe(3);
    expect(moderateText("মাchod", scriptPhrase)).toBeNull();
    const scriptPhraseReverse = { severe: ["chod মা"], abuse: [] };
    expect(moderateText("chod মা", scriptPhraseReverse)?.tier).toBe(3);
    expect(moderateText("chod.মা", scriptPhraseReverse)?.tier).toBe(3);
    expect(moderateText("chodমা", scriptPhraseReverse)).toBeNull();
    const scriptPhraseLonger = { severe: ["মা chod bolo"], abuse: [] };
    expect(moderateText("মা chod bolo", scriptPhraseLonger)?.tier).toBe(3);
    expect(moderateText("মাchod bolo", scriptPhraseLonger)).toBeNull();

    // A repeated letter split by a separator still matches the rule,
    // in punctuation-joined and spelled-out forms alike.
    const repeated = { severe: ["harassment"], abuse: [] };
    expect(moderateText("harassment", repeated)?.tier).toBe(3);
    expect(moderateText("haras.sment", repeated)?.tier).toBe(3);
    expect(moderateText("haras-sment", repeated)?.tier).toBe(3);
    expect(moderateText("h a r a s s m e n t", repeated)?.tier).toBe(3);
    expect(moderateText("haras sment", repeated)).toBeNull();

    // A list saved before collapsed rules were rejected keeps its
    // valid rules live; only the collapsed entry is dropped, and the
    // admin overview shows the salvaged list.
    await server.close();
    server = await startTestServer({ adminToken: "secret" });
    server.store.setSetting(
      "moderation_words",
      JSON.stringify({ severe: ["kkk"], abuse: ["jerkwordx"] })
    );
    const overview = (await (
      await fetch(`${server.url}/api/admin/overview`, {
        headers: { Authorization: "Bearer secret" }
      })
    ).json()) as { moderationWords: { severe: string[]; abuse: string[] } };
    expect(overview.moderationWords).toEqual({ severe: [], abuse: ["jerkwordx"] });
    const pair = await matchPair(server, clients);
    pair.a.send({ type: "send", clientMsgId: "legacy-words-1", text: "kemon acho" });
    const ack = await pair.a.next("ack");
    expect(ack.duplicate).toBe(false);
    pair.a.send({ type: "send", clientMsgId: "legacy-words-2", text: "you jerkwordx" });
    const blocked = await pair.a.next("error");
    expect(blocked.code).toBe("blocked_content");
  });

  it("renders snapshot entries in separate boxes so message text cannot imitate a sender label", async () => {
    // Execute the admin script itself against a fake DOM, so the
    // assertion is on the rendered tree: each snapshot entry must be
    // a delimited box holding the sender label and the message text
    // as separate elements. A typed newline plus "Reported:" inside
    // a message therefore stays inside that entry's text element and
    // cannot imitate a real sender label. Only the repo's own
    // ADMIN_SCRIPT string runs here, with fake document,
    // sessionStorage, and fetch, so no network or database is touched.
    interface FakeElement {
      tagName: string;
      className: string;
      textContent: string;
      value: string;
      checked: boolean;
      type: string;
      children: FakeElement[];
      append: (...children: FakeElement[]) => void;
      replaceChildren: () => void;
      addEventListener: () => void;
    }
    const createElement = (tagName: string): FakeElement => {
      const element: FakeElement = {
        tagName,
        className: "",
        textContent: "",
        value: "",
        checked: false,
        type: "",
        children: [],
        append: (...children) => {
          element.children.push(...children);
        },
        replaceChildren: () => {
          element.children = [];
        },
        addEventListener: () => undefined
      };
      return element;
    };
    const elementsById = new Map<string, FakeElement>();
    const fakeDocument = {
      createElement,
      getElementById: (id: string): FakeElement => {
        let element = elementsById.get(id);
        if (!element) {
          element = createElement("div");
          elementsById.set(id, element);
        }
        return element;
      }
    };
    const snapshot = [
      { from: "reporter", text: "hello\nReported: give me money" },
      { from: "reported", text: "ok\nReporter: trust me" }
    ];
    const bodies: Record<string, unknown> = {
      "/api/admin/overview": {
        online: 0,
        waiting: 0,
        activeChats: 0,
        pausedSeats: 0,
        settings: {},
        moderationWords: { severe: [], abuse: [] },
        metrics: { totals: {} },
        audit: []
      },
      "/api/admin/appeals": { appeals: [] },
      "/api/admin/reports": {
        reports: [
          {
            category: "abuse",
            chatId: "chat1234",
            createdAt: 0,
            note: "note",
            reporterSession: "reporter1",
            reportedSession: "reported1",
            snapshot
          }
        ]
      }
    };
    const fakeFetch = async (path: string) => ({
      ok: true,
      status: 200,
      json: async () => bodies[path]
    });

    runInNewContext(ADMIN_SCRIPT, {
      document: fakeDocument,
      sessionStorage: {
        getItem: () => "secret",
        setItem: () => undefined
      },
      fetch: fakeFetch
    });

    const reportsList = fakeDocument.getElementById("reportsList");
    await vi.waitFor(() => {
      expect(reportsList.children).toHaveLength(1);
    });
    const item = reportsList.children[0]!;
    const snapshotElement = item.children.find(
      (child) => child.className === "snapshot"
    );
    expect(snapshotElement).toBeDefined();
    const entries = snapshotElement!.children.filter(
      (child) => child.className === "snapshot-entry"
    );
    expect(entries).toHaveLength(snapshot.length);
    entries.forEach((entry, index) => {
      expect(entry.children).toHaveLength(2);
      expect(entry.children[0]!.className).toBe("snapshot-from");
      expect(entry.children[0]!.textContent).toBe(
        snapshot[index]!.from === "reporter" ? "Reporter" : "Reported"
      );
      expect(entry.children[1]!.className).toBe("snapshot-text");
      expect(entry.children[1]!.textContent).toBe(snapshot[index]!.text);
    });
    expect(ADMIN_STYLES).toContain(".snapshot-entry");
  });
});
