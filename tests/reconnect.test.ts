import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  connectClient,
  matchPair,
  startTestServer,
  type TestClient,
  type TestServer
} from "./helpers.js";

describe("reconnect", () => {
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

  it("resumes the same chat after a short disconnect and replays missed messages", async () => {
    const { a, b, aReady, aMatched } = await matchPair(server, clients);

    a.send({ type: "send", clientMsgId: "before-drop-1", text: "Before the drop" });
    await a.next("ack");
    await b.next("message", (message) => message.message.text === "Before the drop");

    await a.terminate();
    const away = await b.next("partner_away");
    expect(away.graceMs).toBe(2000);

    b.send({ type: "send", clientMsgId: "while-away-01", text: "While you were away" });
    const offlineAck = await b.next("ack");
    expect(offlineAck.delivered).toBe(false);

    const resumedA = await connectClient(server, clients, aReady.token);
    const resumed = await resumedA.client.next("resumed");

    expect(resumed.chatId).toBe(aMatched.chatId);
    expect(resumed.partnerPresent).toBe(true);
    expect(resumed.messages.map((message) => [message.from, message.text])).toEqual([
      ["you", "Before the drop"],
      ["them", "While you were away"]
    ]);

    await b.next("partner_back");

    resumedA.client.send({ type: "send", clientMsgId: "after-return-1", text: "Good to be back" });
    const [ack, incoming] = await Promise.all([
      resumedA.client.next("ack"),
      b.next("message", (message) => message.message.text === "Good to be back")
    ]);
    expect(ack.duplicate).toBe(false);
    expect(incoming.message.from).toBe("them");
  });

  it("ends the chat when the partner does not return in time, and both can search again", async () => {
    const local = await startTestServer({ reconnectGraceMs: 150 });
    const localClients: TestClient[] = [];

    try {
      const { a, b, aReady } = await matchPair(local, localClients);

      await a.terminate();
      const away = await b.next("partner_away");
      expect(away.graceMs).toBe(150);

      const ended = await b.next("partner_left", undefined, 1500);
      expect(ended.reason).toBe("timeout");

      const resumedA = await connectClient(local, localClients, aReady.token);
      expect(resumedA.ready.activeChat).toBe(false);
      await resumedA.client.expectNo("resumed", 80);

      b.send({ type: "send", clientMsgId: "after-timeout-1", text: "Anyone there?" });
      const error = await b.next("error");
      expect(error.code).toBe("not_in_chat");

      b.send({ type: "find" });
      await b.next("searching");
      resumedA.client.send({ type: "find" });
      await resumedA.client.next("searching");
      const [bMatched, aMatched] = await Promise.all([
        b.next("matched"),
        resumedA.client.next("matched")
      ]);
      expect(aMatched.chatId).toBe(bMatched.chatId);
    } finally {
      for (const client of localClients) await client.close();
      await local.close();
    }
  });

  it("replaces an old connection for the same session without marking the partner away", async () => {
    const { a, b, aReady, aMatched } = await matchPair(server, clients);

    const second = await connectClient(server, clients, aReady.token);
    const closed = await a.waitClose();
    expect(closed.code).toBe(4001);

    const resumed = await second.client.next("resumed");
    expect(resumed.chatId).toBe(aMatched.chatId);
    expect(resumed.partnerPresent).toBe(true);

    await b.expectNo("partner_away", 100);

    second.client.send({ type: "send", clientMsgId: "takeover-msg-1", text: "New tab, same seat" });
    const incoming = await b.next("message", (message) => message.message.text === "New tab, same seat");
    expect(incoming.message.from).toBe("them");
  });
});
