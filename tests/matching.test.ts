import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  connectClient,
  matchPair,
  startTestServer,
  type TestClient,
  type TestServer
} from "./helpers.js";

describe("matching", () => {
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

  it("matches two waiting clients and gives them opposite roles", async () => {
    const { a, b, aMatched, bMatched } = await matchPair(server, clients);

    expect(aMatched.chatId).toBe(bMatched.chatId);
    expect(new Set([aMatched.role, bMatched.role])).toEqual(new Set(["a", "b"]));
    expect(aMatched.partner.label).toBe("Stranger");
    expect(bMatched.partner.label).toBe("Stranger");

    a.send({ type: "send", clientMsgId: "hello-0001", text: "Hi there" });
    const [ack, incoming] = await Promise.all([
      a.next("ack"),
      b.next("message", (message) => message.message.text === "Hi there")
    ]);

    expect(ack.clientMsgId).toBe("hello-0001");
    expect(ack.duplicate).toBe(false);
    expect(incoming.message.from).toBe("them");
  });

  it("does not match a client with itself when find is sent twice", async () => {
    const { client: a } = await connectClient(server, clients);

    a.send({ type: "find" });
    await a.next("searching");
    a.send({ type: "find" });
    await a.next("searching");
    await a.expectNo("matched", 100);

    const { client: b } = await connectClient(server, clients);
    b.send({ type: "find" });
    const [aMatched, bMatched] = await Promise.all([a.next("matched"), b.next("matched")]);

    expect(aMatched.chatId).toBe(bMatched.chatId);
  });

  it("removes a client from the queue when it cancels the search", async () => {
    const { client: a } = await connectClient(server, clients);
    const { client: b } = await connectClient(server, clients);
    const { client: c } = await connectClient(server, clients);

    a.send({ type: "find" });
    await a.next("searching");
    a.send({ type: "cancel_find" });
    await a.next("idle");

    b.send({ type: "find" });
    await b.next("searching");
    c.send({ type: "find" });
    const [bMatched, cMatched] = await Promise.all([b.next("matched"), c.next("matched")]);

    expect(bMatched.chatId).toBe(cMatched.chatId);
    await a.expectNo("matched", 100);
  });

  it("removes a disconnected client from the queue", async () => {
    const { client: a } = await connectClient(server, clients);
    const { client: b } = await connectClient(server, clients);

    a.send({ type: "find" });
    await a.next("searching");
    await a.terminate();
    await b.next("online", (message) => message.count === 1);

    b.send({ type: "find" });
    await b.next("searching");

    const { client: c } = await connectClient(server, clients);
    c.send({ type: "find" });
    const [bMatched, cMatched] = await Promise.all([b.next("matched"), c.next("matched")]);

    expect(bMatched.chatId).toBe(cMatched.chatId);
  });

  it("ends the chat for both people when one leaves and lets both search again", async () => {
    const { a, b } = await matchPair(server, clients);

    a.send({ type: "leave" });
    const left = await a.next("left");
    const partnerLeft = await b.next("partner_left");
    expect(left.reason).toBe("you_left");
    expect(partnerLeft.reason).toBe("left");

    b.send({ type: "send", clientMsgId: "after-leave-1", text: "Still there?" });
    const error = await b.next("error");
    expect(error.code).toBe("not_in_chat");
    expect(error.clientMsgId).toBe("after-leave-1");

    a.send({ type: "find" });
    await a.next("searching");
    a.send({ type: "cancel_find" });
    await a.next("idle");

    b.send({ type: "find" });
    await b.next("searching");
    const { client: c } = await connectClient(server, clients);
    c.send({ type: "find" });
    const [bMatched, cMatched] = await Promise.all([b.next("matched"), c.next("matched")]);

    expect(bMatched.chatId).toBe(cMatched.chatId);
  });
});
