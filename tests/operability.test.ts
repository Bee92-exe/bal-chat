import WebSocket, { WebSocketServer } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { sendSocket } from "../src/app.js";
import { startTestServer, type TestServer } from "./helpers.js";

describe("operability", () => {
  let server: TestServer | undefined;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = undefined;
    }
  });

  it("closes a slow socket when its send buffer grows too large", async () => {
    // Real HTTP/WebSocket pair: the client stops reading, the server send
    // buffer fills past the guard, and the actual socket teardown (close
    // code 4008 at the client) is what gets asserted.
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => wss.once("listening", resolve));
    const address = wss.address();
    if (!address || typeof address === "string") throw new Error("No test port.");
    const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
    try {
      const serverSocket = await new Promise<WebSocket>((resolve) => {
        wss.once("connection", (ws) => resolve(ws));
      });
      await new Promise<void>((resolve) => client.once("open", resolve));
      // Stop reading so frames pile up in the server's send buffer. Corking
      // the server socket keeps the pile-up in its writable queue instead of
      // depending on how much the kernel loopback buffer happens to absorb.
      (client as unknown as { _socket: { pause(): void } })._socket.pause();
      (serverSocket as unknown as { _socket: { cork(): void } })._socket.cork();

      const filler = "x".repeat(16 * 1024);
      let accepted = true;
      for (let i = 0; i < 2000 && accepted; i += 1) {
        accepted = sendSocket(serverSocket, {
          type: "error",
          code: "bad_message",
          message: filler
        });
      }
      expect(accepted).toBe(false);
      expect(serverSocket.bufferedAmount).toBeGreaterThan(1024 * 1024);

      const closed = new Promise<{ code: number; reason: string }>((resolve) => {
        client.once("close", (code, reason) => resolve({ code, reason: reason.toString() }));
      });
      (serverSocket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      (client as unknown as { _socket: { resume(): void } })._socket.resume();
      await expect(closed).resolves.toEqual({ code: 4008, reason: "slow_consumer" });
    } finally {
      client.terminate();
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  }, 30_000);

  it("reports event-loop lag and memory in the admin overview", async () => {
    server = await startTestServer({ adminToken: "secret" });
    const response = await fetch(`${server.url}/api/admin/overview`, {
      headers: { Authorization: "Bearer secret" }
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      eventLoopLag: { p50Ms: number; p95Ms: number; p99Ms: number; maxMs: number };
      memory: { rssMb: number; heapUsedMb: number };
    };
    for (const key of ["p50Ms", "p95Ms", "p99Ms", "maxMs"] as const) {
      expect(typeof body.eventLoopLag[key]).toBe("number");
      expect(body.eventLoopLag[key]).toBeGreaterThanOrEqual(0);
    }
    expect(body.memory.rssMb).toBeGreaterThan(0);
    expect(body.memory.heapUsedMb).toBeGreaterThan(0);
  });

  it("deletes expired chats in bounded batches", async () => {
    server = await startTestServer();
    const now = Date.now();
    const a = server.store.createSession(now).session;
    const b = server.store.createSession(now).session;
    for (let i = 0; i < 5; i += 1) {
      const chat = server.store.createChat(a.id, b.id, null, null, now - 2_000);
      server.store.endChat(chat.id, "left", now - 1_000);
    }
    const cutoff = now - 500;

    let step = server.store.cleanupStep(cutoff, [], 2);
    expect(step.removed).toBe(2);
    expect(step.done).toBe(false);
    let total = step.removed;
    while (!step.done) {
      step = server.store.cleanupStep(cutoff, [], 2);
      expect(step.removed).toBeLessThanOrEqual(2);
      total += step.removed;
    }
    expect(total).toBe(5);
    const left = server.store.db.prepare("SELECT COUNT(*) AS count FROM chats").get() as {
      count: number;
    };
    expect(left.count).toBe(0);
  });

  it("walks past retained sessions in cleanup instead of rescanning them", async () => {
    server = await startTestServer();
    const now = Date.now();
    // Protected sessions sort first (oldest): each is referenced by a strike,
    // so cleanup must retain it. Eligible sessions sit behind them.
    const protectedIds: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const session = server.store.createSession(now - 10_000 + i).session;
      protectedIds.push(session.id);
      server.store.db
        .prepare(
          "INSERT INTO strikes (id, session_id, seat_id, tier, category, created_at) VALUES (?, ?, NULL, 1, 'test', ?)"
        )
        .run(`strike-${i}`, session.id, now - 10_000 + i);
    }
    const eligibleIds: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const session = server.store.createSession(now - 5_000 + i).session;
      eligibleIds.push(session.id);
    }

    // Batch of 2: the first steps only examine retained rows and delete
    // nothing, but must report not-done and keep making progress until the
    // eligible rows behind them are reached. Count those idle steps: a
    // single-DELETE implementation that filters retained rows in SQL
    // would report done with no idle walk, and a rescan would never
    // finish. Three idle steps walk the six retained sessions, then the
    // verification pass (required because the first pass deleted rows)
    // walks them again: one restart step plus three retained steps.
    const countSessions = (): number =>
      (server!.store.db.prepare("SELECT COUNT(*) AS n FROM sessions").get() as { n: number }).n;
    let idleSteps = 0;
    let guard = 0;
    let step: { removed: number; done: boolean };
    do {
      const before = countSessions();
      step = server.store.cleanupStep(now, [], 2);
      if (!step.done && countSessions() === before) idleSteps += 1;
      guard += 1;
    } while (!step.done && guard < 50);
    expect(step.done).toBe(true);
    expect(idleSteps).toBe(7);

    const remaining = (
      server.store.db.prepare("SELECT id FROM sessions").all() as Array<{ id: string }>
    ).map((row) => row.id);
    for (const id of protectedIds) expect(remaining).toContain(id);
    for (const id of eligibleIds) expect(remaining).not.toContain(id);
  });

  it("revisits candidates whose referencing chat is deleted later in the pass", async () => {
    server = await startTestServer();
    const now = Date.now();
    // A and B sort first and are referenced by the third expired chat.
    // C and D sit behind them and are protected by strikes.
    const a = server.store.createSession(now - 10_000).session;
    const b = server.store.createSession(now - 9_999).session;
    const c = server.store.createSession(now - 9_998).session;
    const d = server.store.createSession(now - 9_997).session;
    for (const [index, session] of [c, d].entries()) {
      server.store.db
        .prepare(
          "INSERT INTO strikes (id, session_id, seat_id, tier, category, created_at) VALUES (?, ?, NULL, 1, 'test', ?)"
        )
        .run(`revisit-strike-${index}`, session.id, now - 9_000);
    }
    // Two filler expired chats are deleted in the first batch of 2, while
    // A and B are examined and retained. Their referencing chat is only
    // deleted in the second batch, after the cursor has passed them.
    for (let i = 0; i < 2; i += 1) {
      const filler = server.store.createChat(c.id, d.id, null, null, now - 2_000);
      server.store.endChat(filler.id, "left", now - 1_000);
    }
    const referencing = server.store.createChat(a.id, b.id, null, null, now - 2_000);
    server.store.endChat(referencing.id, "left", now - 1_000);

    let step = server.store.cleanupStep(now - 500, [], 2);
    let guard = 0;
    while (!step.done && guard < 50) {
      step = server.store.cleanupStep(now - 500, [], 2);
      guard += 1;
    }
    expect(step.done).toBe(true);
    const remaining = (
      server.store.db.prepare("SELECT id FROM sessions").all() as Array<{ id: string }>
    ).map((row) => row.id);
    expect(remaining).not.toContain(a.id);
    expect(remaining).not.toContain(b.id);
    expect(remaining).toContain(c.id);
    expect(remaining).toContain(d.id);
  });

  it("bounds the message rows removed by each chat cleanup step", async () => {
    server = await startTestServer();
    const now = Date.now();
    const a = server.store.createSession(now).session;
    const b = server.store.createSession(now).session;
    const chat = server.store.createChat(a.id, b.id, null, null, now - 2_000);
    for (let i = 0; i < 5; i += 1) {
      server.store.db
        .prepare(
          "INSERT INTO messages (id, chat_id, sender_session, client_msg_id, body, seq, created_at) VALUES (?, ?, ?, ?, 'hi', ?, ?)"
        )
        .run(`msg-${i}`, chat.id, a.id, `client-${i}`, i + 1, now - 1_500);
    }
    server.store.endChat(chat.id, "left", now - 1_000);
    const countMessages = (): number =>
      (server!.store.db.prepare("SELECT COUNT(*) AS n FROM messages").get() as { n: number }).n;

    // Batch of 2: messages drain two at a time and the chat itself is
    // only removed once none remain, so the ON DELETE CASCADE never
    // removes more than the batch bound in one step.
    let previous = countMessages();
    let step = server.store.cleanupStep(now - 500, [], 2);
    let guard = 0;
    while (!step.done && guard < 50) {
      expect(previous - countMessages()).toBeLessThanOrEqual(2);
      previous = countMessages();
      step = server.store.cleanupStep(now - 500, [], 2);
      guard += 1;
    }
    expect(step.done).toBe(true);
    expect(countMessages()).toBe(0);
    const chatsLeft = (
      server.store.db.prepare("SELECT COUNT(*) AS n FROM chats").get() as { n: number }
    ).n;
    expect(chatsLeft).toBe(0);
  });

  it("does not advance cleanup progress when a step rolls back", async () => {
    server = await startTestServer();
    const now = Date.now();
    const first = server.store.createSession(now - 10_000).session;
    const second = server.store.createSession(now - 9_999).session;
    // Force the session delete inside the step to throw, rolling the
    // whole transaction back after the cursor would have advanced.
    server.store.db.exec(
      "CREATE TRIGGER fail_session_delete BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'forced'); END"
    );
    expect(() => server!.store.cleanupStep(now - 500, [], 2)).toThrow();
    server.store.db.exec("DROP TRIGGER fail_session_delete");

    // The retry with the same cutoff must still see both candidates and
    // remove them in that first step; a cursor advanced by the rolled
    // back step would skip them until a later pass.
    let step = server.store.cleanupStep(now - 500, [], 2);
    const afterRetry = (
      server.store.db.prepare("SELECT id FROM sessions").all() as Array<{ id: string }>
    ).map((row) => row.id);
    expect(afterRetry).not.toContain(first.id);
    expect(afterRetry).not.toContain(second.id);
    let guard = 0;
    while (!step.done && guard < 50) {
      step = server.store.cleanupStep(now - 500, [], 2);
      guard += 1;
    }
    expect(step.done).toBe(true);
    const remaining = (
      server.store.db.prepare("SELECT id FROM sessions").all() as Array<{ id: string }>
    ).map((row) => row.id);
    expect(remaining).not.toContain(first.id);
    expect(remaining).not.toContain(second.id);
  });

  it("catches a seat released by a rebind between cleanup steps", async () => {
    server = await startTestServer();
    const now = Date.now();
    const oldSeat = server.store.createSeat(now - 10_000).seat;
    const newSeat = server.store.createSeat(now - 9_000).seat;
    const session = server.store.createSession(now - 10_000).session;
    server.store.setSessionSeat(session.id, oldSeat.id);
    const cutoff = now - 500;

    // One step examines the old seat while the live session still
    // references it, so it is retained and the cursor passes it.
    let step = server.store.cleanupStep(cutoff, [session.id], 1);
    expect(step.done).toBe(false);
    // The session rebinds to the other seat between steps, releasing
    // the old seat during an otherwise deletion-free pass.
    server.store.setSessionSeat(session.id, newSeat.id);

    let guard = 0;
    while (!step.done && guard < 50) {
      step = server.store.cleanupStep(cutoff, [session.id], 1);
      guard += 1;
    }
    expect(step.done).toBe(true);
    const remainingSeats = (
      server.store.db.prepare("SELECT id FROM seats").all() as Array<{ id: string }>
    ).map((row) => row.id);
    expect(remainingSeats).not.toContain(oldSeat.id);
    expect(remainingSeats).toContain(newSeat.id);
  });

  it("delivers a credential reply queued behind a slow-consumer backlog", async () => {
    // Real socket pair again: fill the server send buffer past the guard,
    // then check the one-time seat credential is still queued (and arrives
    // before the slow-consumer close) instead of being discarded after
    // the server already committed the recovered seat.
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => wss.once("listening", resolve));
    const address = wss.address();
    if (!address || typeof address === "string") throw new Error("No test port.");
    const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
    try {
      const serverSocket = await new Promise<WebSocket>((resolve) => {
        wss.once("connection", (ws) => resolve(ws));
      });
      await new Promise<void>((resolve) => client.once("open", resolve));
      (client as unknown as { _socket: { pause(): void } })._socket.pause();
      (serverSocket as unknown as { _socket: { cork(): void } })._socket.cork();
      const filler = JSON.stringify({
        type: "error",
        code: "bad_message",
        message: "x".repeat(16 * 1024)
      });
      for (let i = 0; i < 2000 && serverSocket.bufferedAmount <= 1024 * 1024; i += 1) {
        serverSocket.send(filler);
      }
      expect(serverSocket.bufferedAmount).toBeGreaterThan(1024 * 1024);
      expect(
        sendSocket(serverSocket, { type: "seat_restored", seatToken: "recovered-token" })
      ).toBe(true);
      // Ordinary traffic still trips the slow-consumer guard.
      expect(
        sendSocket(serverSocket, { type: "error", code: "bad_message", message: "late" })
      ).toBe(false);

      const received: string[] = [];
      client.on("message", (data) => {
        try {
          received.push((JSON.parse(data.toString()) as { type: string }).type);
        } catch {
          // Ignore unparseable frames; only the credential matters here.
        }
      });
      const closed = new Promise<{ code: number; reason: string }>((resolve) => {
        client.once("close", (code, reason) => resolve({ code, reason: reason.toString() }));
      });
      (serverSocket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      (client as unknown as { _socket: { resume(): void } })._socket.resume();
      await expect(closed).resolves.toEqual({ code: 4008, reason: "slow_consumer" });
      expect(received).toContain("seat_restored");
    } finally {
      client.terminate();
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  }, 30_000);
});
