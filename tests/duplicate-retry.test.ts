import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  connectClient,
  matchPair,
  startTestServer,
  type TestClient,
  type TestServer
} from "./helpers.js";

describe("duplicate-message retry", () => {
  let server: TestServer;
  let clients: TestClient[];

  beforeEach(async () => {
    server = await startTestServer({ reconnectGraceMs: 2000 });
    clients = [];
  });

  afterEach(async () => {
    for (const client of clients) await client.close();
    await server.close();
  });

  it("stores and delivers a message once when the sender retries with the same client message id", async () => {
    const { a, b } = await matchPair(server, clients);

    a.send({ type: "send", clientMsgId: "retry-msg-0001", text: "Hello once" });
    const [firstAck, incoming] = await Promise.all([
      a.next("ack"),
      b.next("message", (message) => message.message.text === "Hello once")
    ]);
    expect(firstAck.duplicate).toBe(false);
    expect(firstAck.delivered).toBe(true);
    expect(incoming.message.id).toBe(firstAck.messageId);

    a.send({ type: "send", clientMsgId: "retry-msg-0001", text: "Hello once" });
    const secondAck = await a.next("ack");
    expect(secondAck.messageId).toBe(firstAck.messageId);
    expect(secondAck.seq).toBe(firstAck.seq);
    expect(secondAck.duplicate).toBe(true);
    expect(secondAck.delivered).toBe(true);

    await b.expectNo("message", 120);
  });

  it("keeps the retry idempotent after the sender reconnects", async () => {
    const { a, b, aReady } = await matchPair(server, clients);

    a.send({ type: "send", clientMsgId: "reconnect-retry-1", text: "Kept once" });
    const firstAck = await a.next("ack");
    await b.next("message", (message) => message.message.text === "Kept once");

    await a.terminate();
    await b.next("partner_away");

    const resumedA = await connectClient(server, clients, aReady.token);
    const resumed = await resumedA.client.next("resumed");
    expect(resumed.messages.filter((message) => message.text === "Kept once")).toHaveLength(1);

    resumedA.client.send({ type: "send", clientMsgId: "reconnect-retry-1", text: "Kept once" });
    const retryAck = await resumedA.client.next("ack");
    expect(retryAck.messageId).toBe(firstAck.messageId);
    expect(retryAck.duplicate).toBe(true);

    await b.next("partner_back");
    await b.expectNo("message", 120);
  });

  it("handles a retry of a message that was stored while the partner was away", async () => {
    const { a, b, aReady, bReady } = await matchPair(server, clients);

    await b.terminate();
    await a.next("partner_away");

    a.send({ type: "send", clientMsgId: "offline-note-001", text: "A note for later" });
    const offlineAck = await a.next("ack");
    expect(offlineAck.delivered).toBe(false);

    await a.terminate();

    const resumedB = await connectClient(server, clients, bReady.token);
    const bHistory = await resumedB.client.next("resumed");
    expect(bHistory.partnerPresent).toBe(false);
    expect(bHistory.messages).toHaveLength(1);
    expect(bHistory.messages[0]).toMatchObject({ from: "them", text: "A note for later" });

    const resumedA = await connectClient(server, clients, aReady.token);
    const aHistory = await resumedA.client.next("resumed");
    expect(aHistory.partnerPresent).toBe(true);
    expect(aHistory.messages[0]).toMatchObject({
      from: "you",
      text: "A note for later",
      clientMsgId: "offline-note-001"
    });

    await resumedB.client.next("partner_back");

    resumedA.client.send({ type: "send", clientMsgId: "offline-note-001", text: "A note for later" });
    const retryAck = await resumedA.client.next("ack");
    expect(retryAck.messageId).toBe(offlineAck.messageId);
    expect(retryAck.duplicate).toBe(true);
    expect(retryAck.delivered).toBe(true);

    await resumedB.client.expectNo("message", 120);
  });

  it("delivers a queued message before a pipelined leave ends the chat", async () => {
    const { a, b } = await matchPair(server, clients);

    a.send({ type: "send", clientMsgId: "pipe-leave-1", text: "before I go" });
    a.send({ type: "leave" });

    const received = await b.next("message", (m) => m.message.text === "before I go");
    expect(received.message.from).toBe("them");
    const left = await b.next("partner_left");
    expect(left.reason).toBe("left");
  });
});
