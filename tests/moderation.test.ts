import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  TestClient as SocketClient,
  connectClient,
  matchPair,
  startTestServer,
  type TestClient,
  type TestServer
} from "./helpers.js";

describe("safety and moderation", () => {
  let server: TestServer;
  let clients: TestClient[];

  beforeEach(async () => {
    server = await startTestServer();
    clients = [];
  });

  afterEach(async () => {
    for (const client of clients) await client.close();
    await server.close();
  });

  it("blocks contact details without a strike and keeps the chat usable", async () => {
    const { a, b } = await matchPair(server, clients);

    a.send({ type: "send", clientMsgId: "contact-001", text: "call me 01712345678" });
    const error = await a.next("error");
    expect(error.code).toBe("blocked_content");
    expect(error.clientMsgId).toBe("contact-001");
    expect(error.message).toContain("phone numbers");
    await b.expectNo("message", 100);

    const strikes = server.store.db
      .prepare("SELECT COUNT(*) AS count FROM strikes")
      .get() as { count: number };
    expect(strikes.count).toBe(0);

    a.send({ type: "send", clientMsgId: "clean-0001", text: "Nice to meet you" });
    const ack = await a.next("ack");
    expect(ack.duplicate).toBe(false);
    await b.next("message", (message) => message.message.text === "Nice to meet you");
  });

  it("blocks links, email addresses, and social handles", async () => {
    const { a } = await matchPair(server, clients);
    const samples = [
      ["link-00001", "visit https://example.com now"],
      ["email-0001", "mail me at person@example.com"],
      ["social-001", "add me on whatsapp"]
    ];

    for (const [clientMsgId, text] of samples) {
      a.send({ type: "send", clientMsgId, text });
      const error = await a.next("error", (message) => message.clientMsgId === clientMsgId);
      expect(error.code).toBe("blocked_content");
    }
  });

  it("gives warnings, then pauses the seat after the strike limit", async () => {
    const { a, b } = await matchPair(server, clients);

    a.send({ type: "send", clientMsgId: "abuse-0001", text: "you are stupid" });
    const first = await a.next("error");
    expect(first.code).toBe("blocked_content");
    expect(first.message).toContain("Warning 1 of 3");

    a.send({ type: "send", clientMsgId: "abuse-0002", text: "you are an idiot" });
    const second = await a.next("error");
    expect(second.code).toBe("blocked_content");
    expect(second.message).toContain("Warning 2 of 3");

    a.send({ type: "send", clientMsgId: "abuse-0003", text: "fuck you" });
    const third = await a.next("error");
    expect(third.code).toBe("blocked_content");

    const banned = await a.next("banned");
    expect(banned.until).toBeGreaterThan(Date.now());

    const partnerLeft = await b.next("partner_left");
    expect(partnerLeft.reason).toBe("left");

    a.send({ type: "find" });
    const findError = await a.next("error");
    expect(findError.code).toBe("banned");

    a.send({ type: "send", clientMsgId: "abuse-0004", text: "hello" });
    const sendError = await a.next("error", (message) => message.clientMsgId === "abuse-0004");
    expect(sendError.code).toBe("banned");
  });

  it("filters Bangla and Banglish abuse", async () => {
    const { a, b } = await matchPair(server, clients);

    a.send({ type: "send", clientMsgId: "bangla-0001", text: "তুই খানকি" });
    const first = await a.next("error");
    expect(first.code).toBe("blocked_content");

    a.send({ type: "send", clientMsgId: "banglish-01", text: "tui ekta madarchod" });
    const second = await a.next("error");
    expect(second.code).toBe("blocked_content");
    expect(second.message).toContain("Warning 2 of 3");

    await b.expectNo("message", 100);
  });

  it("pauses immediately on a severe threat", async () => {
    const { a, b } = await matchPair(server, clients);

    a.send({ type: "send", clientMsgId: "severe-0001", text: "kill yourself" });
    const error = await a.next("error");
    expect(error.code).toBe("blocked_content");

    const banned = await a.next("banned");
    expect(banned.until).toBeGreaterThan(Date.now());
    await b.next("partner_left");

    await a.expectNo("partner_left", 80);
  });

  it("reads moderation settings live from the settings table", async () => {
    server.store.setSetting("strike_limit", "1");
    const { a, b } = await matchPair(server, clients);

    a.send({ type: "send", clientMsgId: "live-limit-1", text: "you are stupid" });
    await a.next("error");
    const banned = await a.next("banned");
    expect(banned.until).toBeGreaterThan(Date.now());
    await b.next("partner_left");

    server.store.setSetting("moderation_enabled", "false");
    const { client: c } = await connectClient(server, clients);
    const { client: d } = await connectClient(server, clients);
    c.send({ type: "find" });
    await c.next("searching");
    d.send({ type: "find" });
    await Promise.all([c.next("matched"), d.next("matched")]);

    c.send({ type: "send", clientMsgId: "mod-off-0001", text: "fuck" });
    const ack = await c.next("ack");
    expect(ack.duplicate).toBe(false);
    await d.next("message");
  });

  it("keeps a pause on a new tab of the same seat", async () => {
    server.store.setSetting("strike_limit", "1");
    const { a, b, aReady } = await matchPair(server, clients);

    a.send({ type: "send", clientMsgId: "seat-pause-1", text: "you are stupid" });
    await a.next("error");
    await a.next("banned");
    await b.next("partner_left");

    // New tab: new session token, same seat token.
    const secondTab = await SocketClient.connect(server.wsUrl);
    clients.push(secondTab);
    const ready = await secondTab.hello(undefined, aReady.seatToken);
    expect(ready.sessionId).not.toBe(aReady.sessionId);
    expect(ready.bannedUntil).toBeGreaterThan(Date.now());

    secondTab.send({ type: "find" });
    const error = await secondTab.next("error");
    expect(error.code).toBe("banned");
  });

  it("counts strikes across tabs of the same seat", async () => {
    const { a, b, aReady } = await matchPair(server, clients);

    a.send({ type: "send", clientMsgId: "seat-strike-1", text: "you are stupid" });
    await a.next("error");
    a.send({ type: "send", clientMsgId: "seat-strike-2", text: "you are an idiot" });
    await a.next("error");
    await b.close();
    await a.close();

    const secondTab = await SocketClient.connect(server.wsUrl);
    clients.push(secondTab);
    await secondTab.hello(undefined, aReady.seatToken);
    const other = await connectClient(server, clients);

    secondTab.send({ type: "find" });
    await secondTab.next("searching");
    other.client.send({ type: "find" });
    await Promise.all([secondTab.next("matched"), other.client.next("matched")]);

    secondTab.send({ type: "send", clientMsgId: "seat-strike-3", text: "fuck you" });
    await secondTab.next("error");
    const banned = await secondTab.next("banned");
    expect(banned.until).toBeGreaterThan(Date.now());
  });

  it("keeps a block across tabs of the same seat", async () => {
    const { a, b, aReady, bReady, aMatched } = await matchPair(server, clients);

    a.send({ type: "block", chatId: aMatched.chatId });
    await a.next("left");
    await b.next("partner_left");

    const aTab = await SocketClient.connect(server.wsUrl);
    const bTab = await SocketClient.connect(server.wsUrl);
    clients.push(aTab, bTab);
    const aReady2 = await aTab.hello(undefined, aReady.seatToken);
    await bTab.hello(undefined, bReady.seatToken);
    expect(aReady2.sessionId).not.toBe(aReady.sessionId);

    aTab.send({ type: "find" });
    await aTab.next("searching");
    bTab.send({ type: "find" });
    await bTab.next("searching");
    await aTab.expectNo("matched", 150);
    await bTab.expectNo("matched", 150);
  });

  it("returns the active pause on reconnect", async () => {
    server.store.setSetting("strike_limit", "1");
    const { a, b, aReady } = await matchPair(server, clients);

    a.send({ type: "send", clientMsgId: "pause-0001", text: "you are stupid" });
    await a.next("error");
    await a.next("banned");
    await b.next("partner_left");

    const again = await connectClient(server, clients, aReady.token);
    expect(again.ready.bannedUntil).toBeGreaterThan(Date.now());
  });

  it("accepts one appeal per pause, even if sent twice", async () => {
    server.store.setSetting("strike_limit", "1");
    const { a } = await matchPair(server, clients);

    a.send({ type: "send", clientMsgId: "appeal-0001", text: "you are stupid" });
    await a.next("error");
    await a.next("banned");

    a.send({ type: "appeal", text: "   " });
    const bad = await a.next("error");
    expect(bad.code).toBe("bad_appeal");

    a.send({ type: "appeal", text: "I was upset. I am sorry." });
    await a.next("appeal_received");
    a.send({ type: "appeal", text: "Sending the same appeal again." });
    await a.next("appeal_received");

    const appeals = server.store.db
      .prepare("SELECT text, status FROM appeals")
      .all() as Array<{ text: string; status: string }>;
    expect(appeals).toEqual([{ text: "I was upset. I am sorry.", status: "open" }]);
  });

  it("rejects an appeal when the seat is not paused", async () => {
    const { client } = await connectClient(server, clients);

    client.send({ type: "appeal", text: "Please lift this." });
    const error = await client.next("error");
    expect(error.code).toBe("not_banned");
  });

  it("stores a report, ends the chat, and stops the two people from meeting again", async () => {
    const { a, b, aReady, bReady, aMatched } = await matchPair(server, clients);

    b.send({ type: "send", clientMsgId: "report-message", text: "Something rude" });
    await a.next("message");

    a.send({ type: "report", chatId: aMatched.chatId, category: "harassment", note: "  They were rude  " });
    const left = await a.next("left");
    expect(left.reason).toBe("reported");

    const partnerLeft = await b.next("partner_left");
    expect(partnerLeft.reason).toBe("left");

    const reports = server.store.db
      .prepare("SELECT chat_id, reporter_session, reported_session, category, note FROM reports")
      .all() as Array<Record<string, string>>;
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      reporter_session: aReady.sessionId,
      reported_session: bReady.sessionId,
      category: "harassment",
      note: "They were rude"
    });
    expect(server.store.isBlockedEither(aReady.sessionId, bReady.sessionId)).toBe(true);

    a.send({ type: "find" });
    await a.next("searching");
    b.send({ type: "find" });
    await b.next("searching");
    await a.expectNo("matched", 150);
    await b.expectNo("matched", 150);
  });

  it("rejects a report with an unknown category", async () => {
    const { a, aMatched } = await matchPair(server, clients);

    a.send({ type: "report", chatId: aMatched.chatId, category: "dance", note: "" });
    const error = await a.next("error");
    expect(error.code).toBe("bad_message");
  });

  it("ends the chat on block, keeps the pair apart, and still matches each with someone new", async () => {
    const { a, b, aReady, bReady, aMatched } = await matchPair(server, clients);

    a.send({ type: "block", chatId: aMatched.chatId });
    const left = await a.next("left");
    expect(left.reason).toBe("blocked");
    const partnerLeft = await b.next("partner_left");
    expect(partnerLeft.reason).toBe("left");
    expect(server.store.isBlockedEither(aReady.sessionId, bReady.sessionId)).toBe(true);

    a.send({ type: "find" });
    await a.next("searching");
    b.send({ type: "find" });
    await b.next("searching");
    await a.expectNo("matched", 150);
    await b.expectNo("matched", 150);

    const cSide = await connectClient(server, clients);
    cSide.client.send({ type: "find" });
    const cMatched = await cSide.client.next("matched");

    const aMatchedPromise = a.next("matched").then((message) => ({ side: "a" as const, message }));
    const bMatchedPromise = b.next("matched").then((message) => ({ side: "b" as const, message }));
    const firstMatched = await Promise.race([aMatchedPromise, bMatchedPromise]);
    expect(firstMatched.message.chatId).toBe(cMatched.chatId);

    const otherPromise = firstMatched.side === "a" ? bMatchedPromise : aMatchedPromise;
    const dSide = await connectClient(server, clients);
    dSide.client.send({ type: "find" });
    const otherMatched = (await otherPromise).message;
    const dMatched = await dSide.client.next("matched");
    expect(otherMatched.chatId).toBe(dMatched.chatId);
    expect(otherMatched.chatId).not.toBe(firstMatched.message.chatId);
  });

  it("rejects block and report when the sender is not in a chat", async () => {
    const { client } = await connectClient(server, clients);

    client.send({ type: "block", chatId: "no-chat" });
    expect((await client.next("error")).code).toBe("not_in_chat");

    client.send({ type: "report", chatId: "no-chat", category: "spam", note: "" });
    expect((await client.next("error")).code).toBe("not_in_chat");
  });

  it("lets the remaining person report after the partner leaves", async () => {
    const { a, b, aReady, bReady, aMatched } = await matchPair(server, clients);

    b.send({ type: "leave" });
    await b.next("left");
    await a.next("partner_left");

    a.send({ type: "report", chatId: aMatched.chatId, category: "harassment", note: "left right after" });
    const left = await a.next("left");
    expect(left.reason).toBe("reported");

    const reports = server.store.db
      .prepare("SELECT chat_id, reported_session, note FROM reports")
      .all() as Array<Record<string, string>>;
    expect(reports).toEqual([
      { chat_id: aMatched.chatId, reported_session: bReady.sessionId, note: "left right after" }
    ]);
    expect(server.store.isBlockedEither(aReady.sessionId, bReady.sessionId)).toBe(true);
  });

  it("lets the remaining person block after the partner leaves", async () => {
    const { a, b, aReady, bReady, aMatched } = await matchPair(server, clients);

    b.send({ type: "leave" });
    await b.next("left");
    await a.next("partner_left");

    a.send({ type: "block", chatId: aMatched.chatId });
    const left = await a.next("left");
    expect(left.reason).toBe("blocked");
    expect(server.store.isBlockedEither(aReady.sessionId, bReady.sessionId)).toBe(true);
  });

  it("rejects a report aimed at an older chat after matching someone new", async () => {
    const { a, b, aMatched } = await matchPair(server, clients);

    b.send({ type: "leave" });
    await b.next("left");
    await a.next("partner_left");

    const other = await connectClient(server, clients);
    a.send({ type: "find" });
    await a.next("searching");
    other.client.send({ type: "find" });
    const [aNext, otherMatched] = await Promise.all([a.next("matched"), other.client.next("matched")]);
    expect(aNext.chatId).toBe(otherMatched.chatId);

    a.send({ type: "report", chatId: aMatched.chatId, category: "spam", note: "wrong chat" });
    const error = await a.next("error");
    expect(error.code).toBe("stale_chat");
    await other.client.expectNo("partner_left", 100);

    const reports = server.store.db
      .prepare("SELECT COUNT(*) AS count FROM reports WHERE note = ?")
      .get("wrong chat") as { count: number };
    expect(reports.count).toBe(0);
  });

  it("does not add another strike when a blocked message is retried with the same id", async () => {
    const { a } = await matchPair(server, clients);

    a.send({ type: "send", clientMsgId: "abuse-retry-1", text: "you are stupid" });
    const first = await a.next("error", (message) => message.clientMsgId === "abuse-retry-1");
    expect(first.code).toBe("blocked_content");
    expect(first.message).toContain("Warning 1 of 3");

    a.send({ type: "send", clientMsgId: "abuse-retry-1", text: "you are stupid" });
    const second = await a.next("error", (message) => message.clientMsgId === "abuse-retry-1");
    expect(second.code).toBe("blocked_content");
    expect(second.message).toBe(first.message);

    const strikes = server.store.db
      .prepare("SELECT COUNT(*) AS count FROM strikes")
      .get() as { count: number };
    expect(strikes.count).toBe(1);
  });

  it("acknowledges an accepted retry even after the seat is paused", async () => {
    const { a } = await matchPair(server, clients);

    a.send({ type: "send", clientMsgId: "clean-retry-1", text: "Nice to meet you" });
    const ack = await a.next("ack");
    expect(ack.duplicate).toBe(false);

    a.send({ type: "send", clientMsgId: "severe-retry-1", text: "kill yourself" });
    await a.next("error", (message) => message.clientMsgId === "severe-retry-1");
    await a.next("banned");

    a.send({ type: "send", clientMsgId: "clean-retry-1", text: "Nice to meet you" });
    const retried = await a.next("ack");
    expect(retried.duplicate).toBe(true);
    expect(retried.messageId).toBe(ack.messageId);
  });

  it("pauses every live tab on the seat and clears its queue spot", async () => {
    server.store.setSetting("strike_limit", "1");
    const { a, b, aReady } = await matchPair(server, clients);

    const otherTab = await SocketClient.connect(server.wsUrl);
    clients.push(otherTab);
    await otherTab.hello(undefined, aReady.seatToken);
    otherTab.send({ type: "find" });
    await otherTab.next("searching");

    a.send({ type: "send", clientMsgId: "all-tabs-1", text: "you are stupid" });
    await a.next("error");
    await a.next("banned");
    const otherBanned = await otherTab.next("banned");
    expect(otherBanned.until).toBeGreaterThan(Date.now());
    await b.next("partner_left");

    otherTab.send({ type: "find" });
    const findError = await otherTab.next("error");
    expect(findError.code).toBe("banned");
  });
});
