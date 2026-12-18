import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  connectClient,
  matchPair,
  sleep,
  startTestServer,
  TestClient,
  type TestServer
} from "./helpers.js";

describe("WebSocket protocol", () => {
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

  it("rejects non-JSON input and keeps the connection usable", async () => {
    const client = await TestClient.connect(server.wsUrl);
    clients.push(client);

    client.sendRaw("this is not json");
    const error = await client.next("error");
    expect(error.code).toBe("bad_json");

    const ready = await client.hello();
    expect(ready.protocol).toBe(1);
    expect(ready.token.length).toBeGreaterThanOrEqual(32);
  });

  it("requires hello before any other message", async () => {
    const client = await TestClient.connect(server.wsUrl);
    clients.push(client);

    const errors: string[] = [];
    client.send({ type: "find" });
    errors.push((await client.next("error")).code);
    client.send({ type: "send", clientMsgId: "early-msg-01", text: "hi" });
    errors.push((await client.next("error")).code);

    expect(errors).toEqual(["not_ready", "not_ready"]);
  });

  it("rejects a second hello on the same connection", async () => {
    const { client } = await connectClient(server, clients);

    client.send({ type: "hello" });
    const error = await client.next("error");
    expect(error.code).toBe("already_hello");
  });

  it("rejects unknown message types", async () => {
    const { client } = await connectClient(server, clients);

    client.send({ type: "dance" });
    const error = await client.next("error");
    expect(error.code).toBe("unknown_type");
  });

  it("answers ping with the same value", async () => {
    const { client } = await connectClient(server, clients);

    client.send({ type: "ping", t: 1730000000123 });
    const pong = await client.next("pong");
    expect(pong.t).toBe(1730000000123);
  });

  it("validates message text and client message ids", async () => {
    const { a, b } = await matchPair(server, clients);

    a.send({ type: "send", clientMsgId: "bad-text-001", text: "   " });
    const empty = await a.next("error");
    expect(empty.code).toBe("empty_message");
    expect(empty.clientMsgId).toBe("bad-text-001");

    a.send({ type: "send", clientMsgId: "bad-text-002", text: "x".repeat(501) });
    const tooLong = await a.next("error");
    expect(tooLong.code).toBe("message_too_long");
    expect(tooLong.clientMsgId).toBe("bad-text-002");

    a.send({ type: "send", clientMsgId: "short", text: "hello" });
    const badId = await a.next("error");
    expect(badId.code).toBe("bad_message");

    a.send({ type: "send", clientMsgId: "bad-type-003", text: 42 });
    const badText = await a.next("error");
    expect(badText.code).toBe("bad_message");

    await b.expectNo("message", 100);
  });

  it("does not let a client send before it has a partner", async () => {
    const { client } = await connectClient(server, clients);

    client.send({ type: "send", clientMsgId: "no-chat-001", text: "hello?" });
    const error = await client.next("error");
    expect(error.code).toBe("not_in_chat");
    expect(error.clientMsgId).toBe("no-chat-001");
  });

  it("rate limits a session that sends too many messages in a short time", async () => {
    const local = await startTestServer({ rateLimitMax: 2, rateLimitWindowMs: 400 });
    const localClients: TestClient[] = [];

    try {
      const { a } = await matchPair(local, localClients);

      a.send({ type: "send", clientMsgId: "rate-msg-0001", text: "one" });
      await a.next("ack");
      a.send({ type: "send", clientMsgId: "rate-msg-0002", text: "two" });
      await a.next("ack");

      a.send({ type: "send", clientMsgId: "rate-msg-0003", text: "three" });
      const limited = await a.next("error");
      expect(limited.code).toBe("rate_limited");
      expect(limited.clientMsgId).toBe("rate-msg-0003");

      await sleep(450);
      a.send({ type: "send", clientMsgId: "rate-msg-0003", text: "three" });
      const ack = await a.next("ack");
      expect(ack.duplicate).toBe(false);
    } finally {
      for (const client of localClients) await client.close();
      await local.close();
    }
  });
});
