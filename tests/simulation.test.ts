import { describe, expect, it } from "vitest";
import { connectClient, startTestServer, type TestClient } from "./helpers.js";
import { runSimulation, seededRng } from "./sim-harness.js";

// Fixed seed set. Add a seed with SIM_SEED=123 to replay or explore one seed:
//   SIM_SEED=123 npx vitest run tests/simulation.test.ts
const FIXED_SEEDS = [1, 2, 3, 4, 5];
const extra = Number(process.env.SIM_SEED);
const SEEDS =
  Number.isInteger(extra) && extra > 0 && !FIXED_SEEDS.includes(extra) ? [...FIXED_SEEDS, extra] : FIXED_SEEDS;

describe("seeded simulation", () => {
  it("holds every core invariant across the fixed seed set", () => {
    for (const seed of SEEDS) {
      const result = runSimulation(seed, { steps: 250 });
      expect(result.error, `seed ${seed}`).toBeNull();
      expect(result.ok, `seed ${seed}`).toBe(true);
      expect(result.chats, `seed ${seed} made no chats`).toBeGreaterThan(0);
      expect(result.messages, `seed ${seed} sent no messages`).toBeGreaterThan(0);
    }
  });

  it("replays the same seed with the same actions and the same failure", () => {
    const first = runSimulation(7, { steps: 60 });
    const second = runSimulation(7, { steps: 60 });
    expect(first.ok).toBe(true);
    expect(second.log).toEqual(first.log);
    expect(second.chats).toBe(first.chats);
    expect(second.messages).toBe(first.messages);

    // Force a failure through the test hook. A failing seed must replay exactly.
    const probe = (step: number): void => {
      if (step === 12) throw new Error("forced failure");
    };
    const failedA = runSimulation(7, { steps: 60, probe });
    const failedB = runSimulation(7, { steps: 60, probe });
    expect(failedA.ok).toBe(false);
    expect(failedA.error).toContain("seed=7 step=12 action=");
    expect(failedA.error).toContain("forced failure");
    expect(failedB.error).toBe(failedA.error);
    expect(failedB.log).toEqual(failedA.log);
    expect(failedA.log).toHaveLength(12);
  });
});

// The in-process simulation above drives ChatService directly so a seed
// replays exactly. This companion run routes seeded actors through a real
// HTTP/WebSocket server instead, so the upgrade, the socket close event
// that detaches a session, and reconnect/resume are exercised for real.
describe("seeded socket simulation", () => {
  it("matches, messages, leaves, drops and resumes over real WebSockets", async () => {
    const server = await startTestServer({
      moderationEnabled: false,
      botCheckDifficulty: 1,
      recentPartnerWindowMs: 0,
      reconnectGraceMs: 5_000
    });
    const bag: TestClient[] = [];
    try {
      const rng = seededRng(42);
      const order = [0, 1, 2, 3, 4, 5].sort(() => rng() - 0.5);
      const actors = [];
      for (const index of order) {
        const { client, ready } = await connectClient(server, bag);
        actors.push({ index, client, ready, chatId: "" });
      }

      for (const actor of actors) actor.client.send({ type: "find" });
      for (const actor of actors) {
        actor.chatId = (await actor.client.next("matched")).chatId;
      }
      const pairs = new Map<string, typeof actors>();
      for (const actor of actors) {
        const pair = pairs.get(actor.chatId) ?? [];
        pair.push(actor);
        pairs.set(actor.chatId, pair);
      }
      expect(pairs.size).toBe(3);
      for (const pair of pairs.values()) expect(pair).toHaveLength(2);

      for (const actor of actors) {
        actor.client.send({
          type: "send",
          clientMsgId: `sock-${actor.index}-1`,
          text: `hello from ${actor.index}`
        });
      }
      for (const actor of actors) {
        const ack = await actor.client.next("ack");
        expect(ack.clientMsgId).toBe(`sock-${actor.index}-1`);
        await actor.client.next("message");
      }

      const [leavePair, resumePair, dropPair] = [...pairs.values()] as [
        typeof actors,
        typeof actors,
        typeof actors
      ];

      // Leave: both sides hear about it over the socket.
      leavePair[0]!.client.send({ type: "leave" });
      await leavePair[0]!.client.next("left");
      await leavePair[1]!.client.next("partner_left");

      // Abrupt drop, then resume inside the grace window on a new socket.
      const dropped = resumePair[0]!;
      await dropped.client.terminate();
      await resumePair[1]!.client.next("partner_away");
      const resumed = await connectClient(server, bag, dropped.ready.token);
      const resumedMessage = await resumed.client.next("resumed");
      expect(resumedMessage.chatId).toBe(dropped.chatId);
      await resumePair[1]!.client.next("partner_back");

      // The third pair stays matched; grace expiry has its own short-grace
      // test below so this resume scenario is not racing a 300 ms deadline.
      expect(dropPair[0]!.chatId).toBe(dropPair[1]!.chatId);

      const counts = server.store.db
        .prepare(
          `SELECT (SELECT COUNT(*) FROM chats) AS chats,
                  (SELECT COUNT(*) FROM chats WHERE ended_at IS NULL) AS openChats,
                  (SELECT COUNT(*) FROM messages) AS messages`
        )
        .get() as { chats: number; openChats: number; messages: number };
      expect(counts).toEqual({ chats: 3, openChats: 2, messages: 6 });
    } finally {
      for (const client of bag) await client.close().catch(() => undefined);
      await server.close();
    }
  });
  it("ends the chat when a dropped partner stays gone past grace", async () => {
    const server = await startTestServer({
      moderationEnabled: false,
      botCheckDifficulty: 1,
      recentPartnerWindowMs: 0,
      reconnectGraceMs: 300
    });
    const bag: TestClient[] = [];
    try {
      const a = await connectClient(server, bag);
      const b = await connectClient(server, bag);
      a.client.send({ type: "find" });
      b.client.send({ type: "find" });
      await a.client.next("matched");
      await b.client.next("matched");
      await a.client.terminate();
      await b.client.next("partner_away");
      await b.client.next("partner_left", undefined, 3_000);
    } finally {
      for (const client of bag) await client.close().catch(() => undefined);
      await server.close();
    }
  });
});
