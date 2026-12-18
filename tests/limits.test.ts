import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { TestClient, connectClient, sleep, solvePow, startTestServer, type TestServer } from "./helpers.js";

function connectRaw(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

describe("per-IP limits", () => {
  let server: TestServer | undefined;
  const clients: TestClient[] = [];

  afterEach(async () => {
    for (const client of clients) await client.close();
    clients.length = 0;
    if (server) await server.close();
    server = undefined;
  });

  it("rejects a connection over the per-IP connection cap", async () => {
    server = await startTestServer({ perIpMaxConnections: 2 });
    const first = await connectClient(server, clients);
    const second = await connectClient(server, clients);
    expect(first.ready.sessionId).not.toBe(second.ready.sessionId);

    const blocked = await new Promise<"blocked" | "opened" | "timeout">((resolve) => {
      const ws = new WebSocket(server!.wsUrl);
      const timer = setTimeout(() => resolve("timeout"), 1500);
      ws.once("error", () => {
        clearTimeout(timer);
        resolve("blocked");
      });
      ws.once("close", () => {
        clearTimeout(timer);
        resolve("blocked");
      });
      ws.once("open", () => {
        clearTimeout(timer);
        ws.close();
        resolve("opened");
      });
    });
    expect(blocked).toBe("blocked");

    // Closing one socket frees a slot for the same address.
    await first.client.close();
    await sleep(80);
    const raw = await connectRaw(server.wsUrl);
    raw.close();
  });

  it("limits new sessions from one IP inside the time window", async () => {
    server = await startTestServer({ perIpSessionLimit: 2, perIpSessionWindowMs: 60_000 });
    const first = await connectClient(server, clients);
    await connectClient(server, clients);

    const third = await TestClient.connect(server.wsUrl);
    clients.push(third);
    third.send({ type: "hello" });
    const challenge = await third.next("challenge");
    third.send({ type: "hello", pow: solvePow(challenge.challenge, challenge.difficulty) });
    const error = await third.next("error");
    expect(error.code).toBe("rate_limited");
    const closed = await third.waitClose();
    expect(closed.code).toBe(4029);

    // Reusing an existing session token is not a new session and still works.
    const again = await connectClient(server, clients, first.ready.token);
    expect(again.ready.sessionId).toBe(first.ready.sessionId);
  });
});
