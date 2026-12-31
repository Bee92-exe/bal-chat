import WebSocket, { WebSocketServer } from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasOversizedFrameAllowance,
  hasPendingCredentialClose,
  isSocketClosing,
  sendSocket,
  socketCanQueue
} from "../src/app.js";
import {
  connectClient,
  matchPair,
  sleep,
  startTestServer,
  TestClient,
  type TestServer
} from "./helpers.js";

/**
 * Establish a real backlog synchronously inside the first resumed send
 * for `chunk`, before that send returns. Corking only after the client
 * receives the chunk races the server's next-chunk timer (10 ms, no
 * acknowledgement wait): a continuation can legitimately be handed to
 * the socket before the backlog exists, which makes assertions about
 * later chunks (ended flags, seat changes) flaky. With the backlog in
 * place first, every later chunk attempt waits behind it.
 */
function corkAfterFirstResumed(
  socket: WebSocket,
  corked: WebSocket[],
  chunk = 0
): () => boolean {
  const originalSend = socket.send.bind(socket);
  let backlogEstablished = false;
  socket.send = ((...args: Parameters<WebSocket["send"]>) => {
    originalSend(...args);
    if (backlogEstablished || typeof args[0] !== "string") return;
    let frame: { type?: unknown; chunk?: unknown };
    try {
      frame = JSON.parse(args[0]) as { type?: unknown; chunk?: unknown };
    } catch {
      return;
    }
    if (frame.type !== "resumed" || frame.chunk !== chunk) return;
    backlogEstablished = true;
    (socket as unknown as { _socket: { cork(): void } })._socket.cork();
    corked.push(socket);
    expect(
      sendSocket(socket, {
        type: "error",
        code: "bad_message",
        message: "x".repeat(1_200_000)
      })
    ).toBe(true);
  }) as WebSocket["send"];
  return () => backlogEstablished;
}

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
    // A and B are examined and retained. The referencing chat ends
    // later than both fillers (but still before the cutoff), so the
    // (ended_at, id) order deterministically puts it in the second
    // batch: with a shared ended_at, the random-id tie-break could
    // delete it first and this test would pass without any revisit.
    for (let i = 0; i < 2; i += 1) {
      const filler = server.store.createChat(c.id, d.id, null, null, now - 2_000);
      server.store.endChat(filler.id, "left", now - 1_000);
    }
    const referencing = server.store.createChat(a.id, b.id, null, null, now - 2_000);
    server.store.endChat(referencing.id, "left", now - 900);

    let step = server.store.cleanupStep(now - 500, [], 2);
    // After the first step the referencing chat and both sessions it
    // protects must still be there: A and B were examined and
    // retained, and only a later pass can release them.
    const afterFirst = (
      server.store.db.prepare("SELECT id FROM sessions").all() as Array<{ id: string }>
    ).map((row) => row.id);
    expect(afterFirst).toContain(a.id);
    expect(afterFirst).toContain(b.id);
    const chatsAfterFirst = (
      server.store.db.prepare("SELECT id FROM chats").all() as Array<{ id: string }>
    ).map((row) => row.id);
    expect(chatsAfterFirst).toEqual([referencing.id]);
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

  it("catches a seat released by a rebind during the verification pass", async () => {
    server = await startTestServer();
    const now = Date.now();
    const oldSeat = server.store.createSeat(now - 10_000).seat;
    // The new seat is recent, so it is never a cleanup candidate and
    // cannot be deleted before the rebind releases the old seat.
    const newSeat = server.store.createSeat(now).seat;
    const session = server.store.createSession(now - 10_000).session;
    server.store.setSessionSeat(session.id, oldSeat.id);
    const cutoff = now - 500;

    // Batch of 1, deterministic trace: step 1 examines the live
    // session and the old seat (retained, still referenced); step 2
    // finds both scans complete and restarts into the verification
    // pass; step 3 is verification examining the session and the
    // old seat again, so the verification cursor has passed it.
    let step = server.store.cleanupStep(cutoff, [session.id], 1);
    expect(step.done).toBe(false);
    step = server.store.cleanupStep(cutoff, [session.id], 1);
    expect(step.done).toBe(false);
    step = server.store.cleanupStep(cutoff, [session.id], 1);
    expect(step.done).toBe(false);
    const beforeRebind = (
      server.store.db.prepare("SELECT id FROM seats").all() as Array<{ id: string }>
    ).map((row) => row.id);
    expect(beforeRebind).toContain(oldSeat.id);
    // Rebind during verification, after its cursor passed the old
    // seat. Only the rebind invalidation can restart verification
    // and delete the old seat now; without it the next step would
    // report done with the old seat still present.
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
      // The credential send alone schedules the slow-consumer close, but
      // does not start it while the backlog is still stuck: starting the
      // close now would arm the ws close timer, and a drain slower than
      // that timer would destroy the socket with the credential still
      // queued. No ordinary send is needed (or allowed) to trigger it.
      expect(serverSocket.readyState).toBe(WebSocket.OPEN);
      expect(hasPendingCredentialClose(serverSocket)).toBe(true);
      expect(
        sendSocket(serverSocket, { type: "error", code: "bad_message", message: "late" })
      ).toBe(false);
      expect(
        sendSocket(serverSocket, { type: "backup_code", code: "another-code" })
      ).toBe(false);
      expect(serverSocket.readyState).toBe(WebSocket.OPEN);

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
      expect(hasPendingCredentialClose(serverSocket)).toBe(false);
    } finally {
      client.terminate();
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  }, 30_000);

  it("closes a credential backlog at its deadline even if it never drains", async () => {
    // Real socket pair with reads paused and the server socket corked,
    // so the backlog never empties and only the bounded deadline can
    // close it. A close started on the first poll would also pass a
    // plain closure check, so assert the socket is still open, with
    // the close still pending, after several polls before the deadline.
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
        sendSocket(serverSocket, { type: "backup_code", code: "only-copy" }, {
          credentialClosePollMs: 5,
          credentialCloseDeadlineMs: 200
        })
      ).toBe(true);
      expect(hasPendingCredentialClose(serverSocket)).toBe(true);

      let clientClosed = false;
      const closed = new Promise<{ code: number; reason: string }>((resolve) => {
        client.once("close", (code, reason) => {
          clientClosed = true;
          resolve({ code, reason: reason.toString() });
        });
      });
      // Several 5 ms polls pass with the backlog still blocked, well
      // before the 200 ms deadline: no close may start yet.
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(serverSocket.readyState).toBe(WebSocket.OPEN);
      expect(hasPendingCredentialClose(serverSocket)).toBe(true);
      expect(clientClosed).toBe(false);

      // Past the deadline the close starts even though nothing drained.
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(hasPendingCredentialClose(serverSocket)).toBe(false);
      expect(serverSocket.readyState).not.toBe(WebSocket.OPEN);
      (serverSocket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      (client as unknown as { _socket: { resume(): void } })._socket.resume();
      await expect(closed).resolves.toEqual({ code: 4008, reason: "slow_consumer" });
    } finally {
      client.terminate();
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  }, 30_000);

  it("refuses inbound frames while a credential close is pending, except protective actions", async () => {
    // A draining socket can queue no reply, so routing its frames could
    // commit state the client never learns about: a different-seat
    // backup redemption would create a token whose seat_restored is
    // refused, and a find could match a healthy peer to this socket.
    // Drive real application connections into that state and send the
    // frames through the app's own message handler, so restoring a
    // handler that forwards text straight to the service fails here:
    // the redemption would move the session to the owner's seat and
    // mint a token, and the find would queue it for matching.
    //
    // The find refusal is checked on an idle draining client: on a
    // matched client the service would reject find anyway, so the
    // assertions would pass even with the guard removed. A second,
    // matched draining client checks the protective actions that must
    // still route (leave, report, seat_logout_others), and a flood of
    // repeats must neither close the socket early nor lose the queued
    // credential behind its backlog.
    server = await startTestServer();
    const srv = server;
    const clients: TestClient[] = [];
    const corked: WebSocket[] = [];
    try {
      const owner = await connectClient(srv, clients);
      owner.client.send({ type: "backup_code_create" });
      const created = await owner.client.next("backup_code");

      const tokenCount = (): number =>
        (
          srv.store.db
            .prepare("SELECT COUNT(*) AS count FROM seat_tokens")
            .get() as { count: number }
        ).count;
      const reportCount = (): number =>
        (
          srv.store.db
            .prepare("SELECT COUNT(*) AS count FROM reports")
            .get() as { count: number }
        ).count;

      const connectWithSocket = async () => {
        const socketsBefore = new Set(srv.sockets);
        const connected = await connectClient(srv, clients);
        const socket = [...srv.sockets].find((ws) => !socketsBefore.has(ws));
        if (!socket) throw new Error("No server socket for the new client.");
        return { ...connected, socket };
      };

      // Cork the server socket so its send backlog piles up past the
      // slow-consumer guard, then queue a credential behind it: that
      // is what puts the connection into the pending-close state.
      const drainSocket = (socket: WebSocket): void => {
        (socket as unknown as { _socket: { cork(): void } })._socket.cork();
        corked.push(socket);
        const filler = JSON.stringify({
          type: "error",
          code: "bad_message",
          message: "x".repeat(16 * 1024)
        });
        for (let i = 0; i < 2000 && socket.bufferedAmount <= 1024 * 1024; i += 1) {
          socket.send(filler);
        }
        expect(socket.bufferedAmount).toBeGreaterThan(1024 * 1024);
        expect(
          sendSocket(socket, { type: "seat_restored", seatToken: "queued-token" })
        ).toBe(true);
        expect(hasPendingCredentialClose(socket)).toBe(true);
      };

      // Observe the server socket's message events, registered after
      // the application handler, so each observed frame has already
      // been through that handler. A fixed sleep could assert before
      // the frames were processed and pass with the guard removed.
      const observeInbound = (socket: WebSocket) => {
        let seen = 0;
        let waiters: Array<() => void> = [];
        socket.on("message", () => {
          seen += 1;
          const pending = waiters;
          waiters = [];
          for (const wake of pending) wake();
        });
        return {
          wait: async (count: number): Promise<void> => {
            const deadline = Date.now() + 5_000;
            while (seen < count) {
              if (Date.now() > deadline) {
                throw new Error(`Only ${seen} of ${count} inbound frames arrived.`);
              }
              await new Promise<void>((resolve) => {
                waiters.push(resolve);
                setTimeout(resolve, 50);
              });
            }
          }
        };
      };

      // Idle draining client: a forwarded find would queue it and a
      // healthy peer would match it, so both are observable here.
      const idle = await connectWithSocket();
      const idleSeat = srv.store.getSeatIdForSession(idle.ready.sessionId);
      expect(idleSeat).toBeTruthy();
      expect(idleSeat).not.toBe(srv.store.getSeatIdForSession(owner.ready.sessionId));
      const idleTokensBefore = tokenCount();
      drainSocket(idle.socket);
      const idleInbound = observeInbound(idle.socket);

      idle.client.send({ type: "backup_redeem", code: created.code });
      idle.client.send({ type: "find" });
      idle.client.ws.send(Buffer.from("binary"));
      await idleInbound.wait(3);

      expect(srv.store.getSeatIdForSession(idle.ready.sessionId)).toBe(idleSeat);
      expect(tokenCount()).toBe(idleTokensBefore);
      expect(srv.service.getLiveStats().waiting).toBe(0);
      expect(idle.socket.readyState).toBe(WebSocket.OPEN);
      expect(hasPendingCredentialClose(idle.socket)).toBe(true);

      const peer = await connectClient(srv, clients);
      peer.client.send({ type: "find" });
      await peer.client.next("searching");
      await peer.client.expectNo("matched", 150);
      expect(srv.service.getLiveStats().waiting).toBe(1);
      peer.client.send({ type: "cancel_find" });
      await peer.client.next("idle");
      expect(srv.service.getLiveStats().waiting).toBe(0);

      // Matched draining client: leave, report, and signing out other
      // devices are protective writes that must not be silently
      // dropped just because their acknowledgements cannot be queued
      // behind the backlog.
      const draining = await connectWithSocket();
      draining.client.send({ type: "find" });
      await draining.client.next("searching");
      const partner = await connectClient(srv, clients);
      partner.client.send({ type: "find" });
      const [drainingMatched] = await Promise.all([
        draining.client.next("matched"),
        partner.client.next("matched")
      ]);
      const seatBefore = srv.store.getSeatIdForSession(draining.ready.sessionId);
      expect(seatBefore).toBeTruthy();

      // Another device on the same seat, with its own seat token, so
      // seat_logout_others has access to revoke and a socket to close.
      const otherToken = srv.store.addSeatToken(seatBefore!);
      const other = await TestClient.connect(srv.wsUrl);
      clients.push(other);
      const otherReady = await other.hello(undefined, otherToken);
      expect(srv.store.getSeatIdForSession(otherReady.sessionId)).toBe(seatBefore);
      expect(srv.store.findSeatByToken(otherToken)?.id).toBe(seatBefore);

      const tokensBefore = tokenCount();
      // Count report frames that actually route into the service,
      // calling through to the real handler. The flood below must be
      // stopped by the draining-frame budget in the adapter: repeat
      // reports write nothing and the service frame bucket keeps a
      // draining socket open, so socket state alone cannot tell a
      // bounded flood from 400 routed parses.
      let routedReports = 0;
      const realHandleRaw = srv.service.handleRaw.bind(srv.service);
      srv.service.handleRaw = (state, raw) => {
        if (raw.includes('"report"')) routedReports += 1;
        realHandleRaw(state, raw);
      };
      const drainStartedAt = Date.now();
      drainSocket(draining.socket);
      const inbound = observeInbound(draining.socket);

      draining.client.send({ type: "backup_redeem", code: created.code });
      draining.client.send({ type: "find" });
      draining.client.ws.send(Buffer.from("binary"));
      await inbound.wait(3);
      expect(srv.store.getSeatIdForSession(draining.ready.sessionId)).toBe(seatBefore);
      expect(tokenCount()).toBe(tokensBefore);
      expect(srv.service.getLiveStats().waiting).toBe(0);
      expect(draining.socket.readyState).toBe(WebSocket.OPEN);
      expect(hasPendingCredentialClose(draining.socket)).toBe(true);

      // Refused traffic already in flight must not starve the
      // protective actions behind it: a burst of find frames spends
      // the general drain budget, and leave, report, and sign-out
      // still route from their own reserve.
      for (let i = 0; i < 100; i += 1) {
        draining.client.send({ type: "find" });
      }
      await inbound.wait(103);
      expect(srv.service.getLiveStats().waiting).toBe(0);
      expect(hasPendingCredentialClose(draining.socket)).toBe(true);

      // Non-protective frames that merely mention a protective
      // word -- a chat message whose text is "report", a nested
      // "type", a duplicate key whose last value wins, an invalid
      // frame with a protective-looking prefix -- must spend from
      // the general budget, never the protective reserve. Thirty
      // of them would exhaust the 12-frame reserve several times
      // over if the classifier charged it before confirming the
      // actual top-level type, and the leave, report, and sign-out
      // below would then be silently dropped.
      for (let i = 0; i < 10; i += 1) {
        draining.client.send({
          type: "send",
          clientMsgId: `falsecandidate${i}`,
          text: "report"
        });
        draining.client.ws.send(
          '{"type":"seat_logout_others","type":"find"}'
        );
        draining.client.ws.send('{"type":"leave",}');
      }
      await inbound.wait(133);
      expect(srv.service.getLiveStats().waiting).toBe(0);
      expect(reportCount()).toBe(0);
      expect(srv.store.findSeatByToken(otherToken)?.id).toBe(seatBefore);
      expect(hasPendingCredentialClose(draining.socket)).toBe(true);

      // Leave routes: the chat ends and the partner can see it, even
      // though the draining client cannot be told yet. Refusing leave
      // would let the chat resume on reconnect. The frame uses an
      // escaped property name, a representation the shared parser
      // accepts, so the drain classifier must accept it too instead
      // of requiring the literal type marker.
      draining.client.ws.send('{"t\\u0079pe":"leave"}');
      await inbound.wait(134);
      await partner.client.next("partner_left");
      expect(hasPendingCredentialClose(draining.socket)).toBe(true);

      // Report still commits from the post-chat safety window, even
      // padded with legal leading whitespace past the old candidate
      // length ceiling, while staying within the protocol limit.
      expect(reportCount()).toBe(0);
      draining.client.ws.send(
        " ".repeat(8_200) +
          JSON.stringify({
            type: "report",
            chatId: drainingMatched.chatId,
            category: "spam",
            note: ""
          })
      );
      await inbound.wait(135);
      expect(reportCount()).toBe(1);
      expect(hasPendingCredentialClose(draining.socket)).toBe(true);

      // Signing out other devices routes: the other device's token is
      // revoked and its socket closed, instead of the request being
      // silently dropped while that access stays live.
      draining.client.send({ type: "seat_logout_others" });
      await inbound.wait(136);
      await expect(other.waitClose()).resolves.toEqual({
        code: 4003,
        reason: "seat_signed_out"
      });
      expect(srv.store.findSeatByToken(otherToken)).toBeUndefined();
      expect(hasPendingCredentialClose(draining.socket)).toBe(true);

      // A flood on the draining socket is bounded before parsing and
      // refused without closing: hundreds of repeat reports (which
      // would exhaust the service frame bucket and close the socket
      // if they all routed) and large find frames leave the socket
      // open, the credential still pending, and nothing else changed.
      for (let i = 0; i < 400; i += 1) {
        draining.client.send({
          type: "report",
          chatId: drainingMatched.chatId,
          category: "spam",
          note: ""
        });
      }
      for (let i = 0; i < 100; i += 1) {
        draining.client.ws.send(
          JSON.stringify({ type: "find", pad: "x".repeat(15_000) })
        );
      }
      await inbound.wait(636);
      srv.service.handleRaw = realHandleRaw;
      expect(draining.socket.readyState).toBe(WebSocket.OPEN);
      expect(hasPendingCredentialClose(draining.socket)).toBe(true);
      expect(reportCount()).toBe(1);
      expect(srv.service.getLiveStats().waiting).toBe(0);
      // Reports spend from the protective reserve: 12 frames
      // refilling at 2 per second, and leave, the first report, and
      // sign-out already spent from it, so routed reports stay
      // inside that bound however long the test took. With the
      // reserve removed all 401 reports would route.
      const routedBound =
        12 + Math.ceil((Date.now() - drainStartedAt) * 0.002) + 1;
      expect(routedReports).toBeGreaterThan(1);
      expect(routedReports).toBeLessThanOrEqual(routedBound);

      // A healthy peer searching now must not be matched to either
      // draining socket.
      peer.client.send({ type: "find" });
      await peer.client.next("searching");
      await peer.client.expectNo("matched", 150);
      expect(srv.service.getLiveStats().waiting).toBe(1);
      peer.client.send({ type: "cancel_find" });
      await peer.client.next("idle");
      expect(srv.service.getLiveStats().waiting).toBe(0);

      // A client already queued when its credential starts draining
      // must drop out of matching: it cannot receive the matched
      // frame behind its backlog, so the healthy peer stays waiting
      // instead of being committed to a chat it cannot be told about.
      const queued = await connectWithSocket();
      queued.client.send({ type: "find" });
      await queued.client.next("searching");
      expect(srv.service.getLiveStats().waiting).toBe(1);
      drainSocket(queued.socket);
      peer.client.send({ type: "find" });
      await peer.client.next("searching");
      await peer.client.expectNo("matched", 150);
      expect(srv.service.getLiveStats().waiting).toBe(1);
    } finally {
      for (const socket of corked) {
        (socket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      }
      for (const client of clients) await client.terminate();
    }
  }, 30_000);

  it("keeps the intended close code when a draining socket is replaced or signed out", async () => {
    // The deferred credential close must not collapse every ending
    // into a retryable slow-consumer 4008. A replaced session ends
    // 4001, so its browser does not reconnect and undo the takeover;
    // a signed-out device ends 4003, the documented signal. Both
    // closes wait for the backlog, so the queued credential is not
    // destroyed by an early close either.
    server = await startTestServer();
    const srv = server;
    const clients: TestClient[] = [];
    const corked: WebSocket[] = [];
    try {
      const connectWithSocket = async () => {
        const socketsBefore = new Set(srv.sockets);
        const connected = await connectClient(srv, clients);
        const socket = [...srv.sockets].find((ws) => !socketsBefore.has(ws));
        if (!socket) throw new Error("No server socket for the new client.");
        return { ...connected, socket };
      };
      const drainSocket = (socket: WebSocket): void => {
        (socket as unknown as { _socket: { cork(): void } })._socket.cork();
        corked.push(socket);
        const filler = JSON.stringify({
          type: "error",
          code: "bad_message",
          message: "x".repeat(16 * 1024)
        });
        for (let i = 0; i < 2000 && socket.bufferedAmount <= 1024 * 1024; i += 1) {
          socket.send(filler);
        }
        expect(socket.bufferedAmount).toBeGreaterThan(1024 * 1024);
        expect(
          sendSocket(socket, { type: "seat_restored", seatToken: "queued-token" })
        ).toBe(true);
        expect(hasPendingCredentialClose(socket)).toBe(true);
      };
      const uncork = (socket: WebSocket): void => {
        (socket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      };

      // Takeover: a second socket resumes the draining session. The
      // old socket stays open while its backlog is stuck, then ends
      // 4001 once it drains, not 4008.
      const replaced = await connectWithSocket();
      drainSocket(replaced.socket);
      const successor = await connectClient(srv, clients, replaced.ready.token);
      expect(successor.ready.sessionId).toBe(replaced.ready.sessionId);
      expect(replaced.socket.readyState).toBe(WebSocket.OPEN);
      expect(hasPendingCredentialClose(replaced.socket)).toBe(true);
      uncork(replaced.socket);
      await expect(replaced.client.waitClose(5_000)).resolves.toEqual({
        code: 4001,
        reason: "session_resumed"
      });

      // Sign-out: another device on the seat signs out a draining
      // device. Its token is revoked at once and its socket ends
      // 4003 once the backlog drains, not 4008.
      const owner = await connectWithSocket();
      const ownerSeat = srv.store.getSeatIdForSession(owner.ready.sessionId);
      expect(ownerSeat).toBeTruthy();
      const otherToken = srv.store.addSeatToken(ownerSeat!);
      const otherSocketsBefore = new Set(srv.sockets);
      const other = await TestClient.connect(srv.wsUrl);
      clients.push(other);
      const otherReady = await other.hello(undefined, otherToken);
      expect(srv.store.getSeatIdForSession(otherReady.sessionId)).toBe(ownerSeat);
      const otherSocket = [...srv.sockets].find(
        (ws) => !otherSocketsBefore.has(ws)
      );
      if (!otherSocket) throw new Error("No server socket for the other device.");
      drainSocket(otherSocket);
      owner.client.send({ type: "seat_logout_others" });
      await owner.client.next("seat_logout_done");
      expect(srv.store.findSeatByToken(otherToken)).toBeUndefined();
      expect(otherSocket.readyState).toBe(WebSocket.OPEN);
      expect(hasPendingCredentialClose(otherSocket)).toBe(true);
      uncork(otherSocket);
      await expect(other.waitClose(5_000)).resolves.toEqual({
        code: 4003,
        reason: "seat_signed_out"
      });

      // Invitation: an inviter who starts draining after sending the
      // invite cannot receive the matched frame, so accepting must
      // not start the chat.
      const socketsBeforePair = new Set(srv.sockets);
      const pair = await matchPair(srv, clients);
      // matchPair connects its first client, then its second, so the
      // new server sockets in order are the inviter's and acceptor's.
      const pairSockets = [...srv.sockets].filter(
        (ws) => !socketsBeforePair.has(ws)
      );
      expect(pairSockets).toHaveLength(2);
      const inviterSocket = pairSockets[0]!;
      pair.a.send({ type: "friend_request", chatId: pair.aMatched.chatId });
      await pair.a.next("friends", (m) => m.outgoing.length === 1);
      const bIncoming = await pair.b.next(
        "friends",
        (m) => m.incoming.length === 1
      );
      pair.b.send({
        type: "friend_respond",
        seatId: bIncoming.incoming[0]!.seatId,
        accept: true
      });
      const aFriends = await pair.a.next("friends", (m) => m.friends.length === 1);
      await pair.b.next("friends", (m) => m.friends.length === 1);
      const aSeat = bIncoming.incoming[0]!.seatId;
      const bSeat = aFriends.friends[0]!.seatId;
      pair.a.send({ type: "leave" });
      await pair.a.next("left");
      await pair.b.next("partner_left");
      pair.a.send({ type: "friend_invite", seatId: bSeat });
      await pair.b.next("friends", (m) => m.invites.length === 1);

      drainSocket(inviterSocket);
      pair.b.send({ type: "friend_invite_respond", seatId: aSeat, accept: true });
      const busy = await pair.b.next(
        "error",
        (m) => m.code === "friend_error"
      );
      expect(busy.message).toContain("busy");
      await pair.b.expectNo("matched", 150);
      expect(srv.service.getLiveStats().activeChats).toBe(0);
    } finally {
      for (const socket of corked) {
        (socket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      }
      for (const client of clients) await client.terminate();
    }
  }, 30_000);

  it("gives a promoted backup-code lock its own counter", async () => {
    // When the primary lock map has room again, a session whose
    // failures were counted in a shared overflow bucket is promoted
    // to its own entry. That entry must be a copy: if it shared the
    // overflow object, this session's later failures would also move
    // the bucket counter and could lock the sessions still sharing it.
    server = await startTestServer();
    const clients: TestClient[] = [];
    try {
      const { client, ready } = await connectClient(server, clients);
      type LockEntry = { failures: number; resetAt: number; last: number };
      const locks = server.service as unknown as {
        codeLocks: Map<string, LockEntry>;
        codeLockOverflow: Map<number, LockEntry>;
      };
      // Seed every overflow bucket, so this session reads shared state
      // whichever bucket its id hashes to, while the primary map is
      // empty and the next failure promotes it.
      const now = Date.now();
      for (let bucket = 0; bucket < 1024; bucket += 1) {
        locks.codeLockOverflow.set(bucket, { failures: 2, resetAt: 0, last: now });
      }

      client.send({ type: "backup_redeem", code: "AAAA-BBBB-CCCC-DDDD" });
      await client.next("error", (m) => m.code === "bad_code");
      expect(locks.codeLocks.get(ready.sessionId)?.failures).toBe(3);
      for (const entry of locks.codeLockOverflow.values()) {
        expect(entry.failures).toBe(2);
      }

      // A further failure moves only the promoted entry.
      client.send({ type: "backup_redeem", code: "AAAA-BBBB-CCCC-DDDD" });
      await client.next("error", (m) => m.code === "bad_code");
      expect(locks.codeLocks.get(ready.sessionId)?.failures).toBe(4);
      for (const entry of locks.codeLockOverflow.values()) {
        expect(entry.failures).toBe(2);
      }
    } finally {
      for (const client of clients) await client.terminate();
    }
  });

  it("does not restart cleanup verification for an initial seat assignment", async () => {
    server = await startTestServer();
    const now = Date.now();
    // A retained seat (referenced by its session) keeps the seat scan
    // busy; a second session has no seat yet, as a fresh hello leaves it.
    const retainedSeat = server.store.createSeat(now - 10_000).seat;
    const holder = server.store.createSession(now - 10_000).session;
    server.store.setSessionSeat(holder.id, retainedSeat.id);
    const fresh = server.store.createSession(now - 9_000).session;
    // Recent, so cleanup does not delete it before the assignment.
    const freshSeat = server.store.createSeat(now).seat;
    const cutoff = now - 500;

    // Walk into the verification pass first (batch of 1 over two
    // sessions and two seats, then the restart step), so the assignment
    // lands where an invalidation would force another whole walk.
    let step = server.store.cleanupStep(cutoff, [holder.id, fresh.id], 1);
    step = server.store.cleanupStep(cutoff, [holder.id, fresh.id], 1);
    step = server.store.cleanupStep(cutoff, [holder.id, fresh.id], 1);
    // First assignment releases no old seat, so it must not invalidate
    // the pass. If it did, verification would restart and cleanup would
    // need extra steps beyond the bounded walks below.
    server.store.setSessionSeat(fresh.id, freshSeat.id);
    let steps = 3;
    let guard = 0;
    while (!step.done && guard < 50) {
      step = server.store.cleanupStep(cutoff, [holder.id, fresh.id], 1);
      steps += 1;
      guard += 1;
    }
    expect(step.done).toBe(true);
    const remainingSeats = (
      server.store.db.prepare("SELECT id FROM seats").all() as Array<{ id: string }>
    ).map((row) => row.id);
    expect(remainingSeats).toContain(retainedSeat.id);
    expect(remainingSeats).toContain(freshSeat.id);
    // Record the step count so a reverted invalidation (extra restarted
    // verification walk) fails here instead of passing silently.
    expect(steps).toBe(6);
  });

  it("bounds cleanup verification restarts under continual seat rebinds", async () => {
    server = await startTestServer();
    const now = Date.now();
    // Both seats are retained by strikes, so no pass deletes anything;
    // the only reason to restart verification is the session rebinding
    // between steps. Without a bound that restarts for ever and the
    // cutoff never finishes, blocking every later cleanup run.
    const seatA = server.store.createSeat(now - 10_000).seat;
    const seatB = server.store.createSeat(now - 9_000).seat;
    const session = server.store.createSession(now - 10_000).session;
    for (const [index, seat] of [seatA, seatB].entries()) {
      server.store.db
        .prepare(
          "INSERT INTO strikes (id, session_id, seat_id, tier, category, created_at) VALUES (?, ?, ?, 1, 'test', ?)"
        )
        .run(`rebind-strike-${index}`, session.id, seat.id, now - 9_000);
    }
    server.store.setSessionSeat(session.id, seatA.id);
    const cutoff = now - 500;

    let step = server.store.cleanupStep(cutoff, [session.id], 1);
    let steps = 1;
    let onA = true;
    while (!step.done && steps < 100) {
      onA = !onA;
      server.store.setSessionSeat(session.id, onA ? seatA.id : seatB.id);
      step = server.store.cleanupStep(cutoff, [session.id], 1);
      steps += 1;
    }
    expect(step.done).toBe(true);
    // Initial pass plus a bounded number of verification restarts, each
    // a few bounded steps over one session and two seats.
    expect(steps).toBeLessThanOrEqual(24);

    // The next run, with a fresh cutoff and no rebinds, proceeds and
    // finishes instead of inheriting the interrupted verification.
    step = server.store.cleanupStep(now, [session.id], 1);
    let guard = 0;
    while (!step.done && guard < 50) {
      step = server.store.cleanupStep(now, [session.id], 1);
      guard += 1;
    }
    expect(step.done).toBe(true);
  });

  it("drains expired messages oldest chat first when chats share an end time", async () => {
    server = await startTestServer();
    const now = Date.now();
    const a = server.store.createSession(now).session;
    const b = server.store.createSession(now).session;
    // Same ended_at for both chats, as endAllActiveChats produces. The
    // bounded candidate walk must still drain in (ended_at, id) order.
    const chatIds: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const chat = server.store.createChat(a.id, b.id, null, null, now - 2_000);
      chatIds.push(chat.id);
      for (let seq = 1; seq <= 3; seq += 1) {
        server.store.db
          .prepare(
            "INSERT INTO messages (id, chat_id, sender_session, client_msg_id, body, seq, created_at) VALUES (?, ?, ?, ?, 'hi', ?, ?)"
          )
          .run(`shared-${i}-${seq}`, chat.id, a.id, `shared-client-${i}-${seq}`, seq, now - 1_500);
      }
      server.store.endChat(chat.id, "left", now - 1_000);
    }
    const [oldestChatId] = [...chatIds].sort();
    const countFor = (chatId: string): number =>
      (
        server!.store.db
          .prepare("SELECT COUNT(*) AS n FROM messages WHERE chat_id = ?")
          .get(chatId) as { n: number }
      ).n;

    // Batch of 2 drains the oldest candidate chat's messages first.
    server.store.cleanupStep(now - 500, [], 2);
    expect(countFor(oldestChatId!)).toBe(1);
    for (const chatId of chatIds) {
      if (chatId !== oldestChatId) expect(countFor(chatId)).toBe(3);
    }
    let step = server.store.cleanupStep(now - 500, [], 2);
    let guard = 0;
    while (!step.done && guard < 50) {
      step = server.store.cleanupStep(now - 500, [], 2);
      guard += 1;
    }
    expect(step.done).toBe(true);
    expect(countFor(chatIds[0]!)).toBe(0);
    expect(countFor(chatIds[1]!)).toBe(0);
  });

  it("lets small frames follow one oversized frame within a bounded allowance", async () => {
    // A single legitimate frame (a long resumed history) can exceed
    // the backlog limit on its own. The next small frame must not
    // close a client that is reading normally; only queueing beyond
    // the bounded allowance makes it a slow consumer.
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

      expect(
        sendSocket(serverSocket, {
          type: "error",
          code: "bad_message",
          message: "x".repeat(1_200_000)
        })
      ).toBe(true);
      expect(serverSocket.bufferedAmount).toBeGreaterThan(1024 * 1024);
      expect(isSocketClosing(serverSocket)).toBe(false);

      // A typing-sized frame behind the oversized one still queues.
      expect(
        sendSocket(serverSocket, { type: "typing", on: true })
      ).toBe(true);
      expect(isSocketClosing(serverSocket)).toBe(false);

      // Filling past the allowance is a genuine slow consumer.
      let accepted = true;
      for (let i = 0; i < 20 && accepted; i += 1) {
        accepted = sendSocket(serverSocket, {
          type: "error",
          code: "bad_message",
          message: "x".repeat(16 * 1024)
        });
      }
      expect(accepted).toBe(false);
      expect(isSocketClosing(serverSocket)).toBe(true);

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

  it("withdraws presence at terminal transition and invites a healthy device", async () => {
    server = await startTestServer();
    const srv = server;
    const clients: TestClient[] = [];
    const corked: WebSocket[] = [];
    try {
      const connectWithSocket = async () => {
        const socketsBefore = new Set(srv.sockets);
        const connected = await connectClient(srv, clients);
        const socket = [...srv.sockets].find((ws) => !socketsBefore.has(ws));
        if (!socket) throw new Error("No server socket for the new client.");
        return { ...connected, socket };
      };
      const drainSocket = (socket: WebSocket): void => {
        (socket as unknown as { _socket: { cork(): void } })._socket.cork();
        corked.push(socket);
        const filler = JSON.stringify({
          type: "error",
          code: "bad_message",
          message: "x".repeat(16 * 1024)
        });
        for (let i = 0; i < 2000 && socket.bufferedAmount <= 1024 * 1024; i += 1) {
          socket.send(filler);
        }
        expect(socket.bufferedAmount).toBeGreaterThan(1024 * 1024);
        expect(
          sendSocket(socket, { type: "seat_restored", seatToken: "queued-token" })
        ).toBe(true);
        expect(hasPendingCredentialClose(socket)).toBe(true);
        expect(isSocketClosing(socket)).toBe(true);
      };

      // Invitation: the friend's first device is draining, but a
      // second healthy device on the same seat can still receive
      // the invite, so the friend is not offline.
      const socketsBeforePair = new Set(srv.sockets);
      const pair = await matchPair(srv, clients);
      const pairSockets = [...srv.sockets].filter(
        (ws) => !socketsBeforePair.has(ws)
      );
      expect(pairSockets).toHaveLength(2);
      const friendSocket = pairSockets[1]!;
      pair.a.send({ type: "friend_request", chatId: pair.aMatched.chatId });
      await pair.a.next("friends", (m) => m.outgoing.length === 1);
      const bIncoming = await pair.b.next(
        "friends",
        (m) => m.incoming.length === 1
      );
      pair.b.send({
        type: "friend_respond",
        seatId: bIncoming.incoming[0]!.seatId,
        accept: true
      });
      const aFriends = await pair.a.next("friends", (m) => m.friends.length === 1);
      await pair.b.next("friends", (m) => m.friends.length === 1);
      const bSeat = aFriends.friends[0]!.seatId;
      pair.a.send({ type: "leave" });
      await pair.a.next("left");
      await pair.b.next("partner_left");

      const secondToken = srv.store.addSeatToken(bSeat);
      const secondDevice = await TestClient.connect(srv.wsUrl);
      clients.push(secondDevice);
      await secondDevice.hello(undefined, secondToken);

      drainSocket(friendSocket);
      pair.a.send({ type: "friend_invite", seatId: bSeat });
      await secondDevice.next("friends", (m) => m.invites.length === 1);
      await pair.a.expectNo("error", 100);

      // Partner presence: a matched client that starts draining is
      // away at once, not minutes later when its socket detaches.
      const socketsBeforePair2 = new Set(srv.sockets);
      const pair2 = await matchPair(srv, clients);
      const pair2Sockets = [...srv.sockets].filter(
        (ws) => !socketsBeforePair2.has(ws)
      );
      expect(pair2Sockets).toHaveLength(2);
      drainSocket(pair2Sockets[0]!);
      await pair2.b.next("partner_away");
      expect(pair2Sockets[0]!.readyState).toBe(WebSocket.OPEN);
      expect(hasPendingCredentialClose(pair2Sockets[0]!)).toBe(true);

      // Closing handshake: once the drain deadline passes and the
      // close is sent, the session stays terminal. An in-flight
      // find during the handshake must not make it matchable again.
      const queued = await connectWithSocket();
      queued.client.send({ type: "find" });
      await queued.client.next("searching");
      (queued.socket as unknown as { _socket: { cork(): void } })._socket.cork();
      corked.push(queued.socket);
      const filler = JSON.stringify({
        type: "error",
        code: "bad_message",
        message: "x".repeat(16 * 1024)
      });
      for (let i = 0; i < 2000 && queued.socket.bufferedAmount <= 1024 * 1024; i += 1) {
        queued.socket.send(filler);
      }
      expect(
        sendSocket(
          queued.socket,
          { type: "seat_restored", seatToken: "queued-token" },
          { credentialClosePollMs: 10, credentialCloseDeadlineMs: 10 }
        )
      ).toBe(true);
      const deadline = Date.now() + 5_000;
      while (hasPendingCredentialClose(queued.socket)) {
        if (Date.now() > deadline) throw new Error("Drain close never fired.");
        await sleep(20);
      }
      expect(isSocketClosing(queued.socket)).toBe(true);
      expect(queued.socket.readyState).not.toBe(WebSocket.OPEN);

      // Observe the server socket after the application handler,
      // so the assertion below cannot pass before the in-flight
      // find was actually processed.
      let inboundSeen = 0;
      let wakeInbound: (() => void) | undefined;
      queued.socket.on("message", () => {
        inboundSeen += 1;
        wakeInbound?.();
      });
      expect(queued.client.ws.readyState).toBe(WebSocket.OPEN);
      queued.client.send({ type: "find" });
      const inboundDeadline = Date.now() + 5_000;
      while (inboundSeen < 1) {
        if (Date.now() > inboundDeadline) {
          throw new Error("In-flight find never reached the server.");
        }
        await new Promise<void>((resolve) => {
          wakeInbound = resolve;
          setTimeout(resolve, 50);
        });
      }
      const peer = await connectClient(srv, clients);
      peer.client.send({ type: "find" });
      await peer.client.next("searching");
      await peer.client.expectNo("matched", 200);
      expect(srv.service.getLiveStats().waiting).toBe(1);
    } finally {
      for (const socket of corked) {
        (socket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      }
      for (const client of clients) await client.terminate();
    }
  }, 30_000);


  it("closes an oversized-frame allowance at its deadline without another send", async () => {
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

      expect(
        sendSocket(
          serverSocket,
          { type: "error", code: "bad_message", message: "x".repeat(1_200_000) },
          { oversizedFrameGraceMs: 60 }
        )
      ).toBe(true);
      // A small follow-up queues within the allowance, then no
      // further application traffic arrives. The deadline alone
      // must close the stalled socket.
      expect(sendSocket(serverSocket, { type: "typing", on: true })).toBe(true);
      expect(isSocketClosing(serverSocket)).toBe(false);
      await sleep(200);
      expect(isSocketClosing(serverSocket)).toBe(true);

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

  it("orders match delivery, rolls back a refused match, and coalesces online counts over real sockets", async () => {
    // Real HTTP/WebSocket server with a temporary database. The
    // only instrumentation is call-through wrapping of a real
    // server socket's send, so transport capacity checks, terminal
    // listeners, and socket teardown all run for real.
    const patchSend = (
      socket: WebSocket,
      intercept: (message: { type?: string }) => boolean | void
    ): void => {
      const original = socket.send.bind(socket);
      socket.send = ((data: unknown, ...rest: unknown[]) => {
        let parsed: { type?: string } = {};
        try {
          parsed = JSON.parse(String(data)) as { type?: string };
        } catch {
          parsed = {};
        }
        if (intercept(parsed) === false) return;
        (original as (...args: unknown[]) => void)(data, ...rest);
      }) as typeof socket.send;
    };
    const cork = (socket: WebSocket, bag: WebSocket[]): void => {
      (socket as unknown as { _socket: { cork(): void } })._socket.cork();
      bag.push(socket);
    };
    const uncorkAll = (bag: WebSocket[]): void => {
      for (const socket of bag) {
        (socket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      }
    };
    // Queue a credential behind a real over-limit backlog, which
    // starts the credential drain and marks the socket terminal
    // synchronously, exactly as a slow consumer would.
    const startCredentialDrain = (socket: WebSocket, bag: WebSocket[]): void => {
      cork(socket, bag);
      socket.send(
        JSON.stringify({
          type: "error",
          code: "bad_message",
          message: "x".repeat(1_200_000)
        })
      );
      expect(socket.bufferedAmount).toBeGreaterThan(1024 * 1024);
      expect(
        sendSocket(socket, { type: "seat_restored", seatToken: "queued-token" })
      ).toBe(true);
      expect(hasPendingCredentialClose(socket)).toBe(true);
      expect(isSocketClosing(socket)).toBe(true);
    };
    const connectWithSocket = async (srv: TestServer, clients: TestClient[]) => {
      const socketsBefore = new Set(srv.sockets);
      const connected = await connectClient(srv, clients);
      const socket = [...srv.sockets].find((ws) => !socketsBefore.has(ws));
      if (!socket) throw new Error("No server socket for the new client.");
      return { ...connected, socket };
    };
    const observeTypes = (client: TestClient): string[] => {
      const types: string[] = [];
      client.ws.on("message", (data) => {
        try {
          types.push((JSON.parse(data.toString()) as { type: string }).type);
        } catch {
          // Ignore non-JSON frames; the assertions below use types.
        }
      });
      return types;
    };

    // Matched before partner_away: A turns terminal while its
    // matched frame is being delivered; B must still see matched
    // first, then the early away notice with no grace countdown.
    {
      server = await startTestServer();
      const srv = server;
      const clients: TestClient[] = [];
      const corked: WebSocket[] = [];
      try {
        const a = await connectWithSocket(srv, clients);
        const b = await connectWithSocket(srv, clients);
        const bTypes = observeTypes(b.client);
        let drained = false;
        patchSend(a.socket, (message) => {
          if (message.type === "matched" && !drained) {
            drained = true;
            startCredentialDrain(a.socket, corked);
          }
        });
        a.client.send({ type: "find" });
        await a.client.next("searching");
        bTypes.length = 0;
        b.client.send({ type: "find" });
        await b.client.next("matched");
        const away = await b.client.next("partner_away");
        expect(away.graceStarted).toBe(false);
        expect(bTypes.indexOf("matched")).toBeGreaterThanOrEqual(0);
        expect(bTypes.indexOf("partner_away")).toBeGreaterThan(
          bTypes.indexOf("matched")
        );
      } finally {
        uncorkAll(corked);
        for (const client of clients) await client.terminate();
        await srv.close();
        server = undefined;
      }
    }

    // Refused matched frame: the real socket send throws, the chat
    // rolls back, and the healthy side keeps its queue place. Its
    // recovery searching frame names the rolled-back chat so the
    // browser clears that chat before showing the searching view.
    {
      server = await startTestServer();
      const srv = server;
      const clients: TestClient[] = [];
      try {
        const a = await connectWithSocket(srv, clients);
        const b = await connectWithSocket(srv, clients);
        const bTypes = observeTypes(b.client);
        patchSend(a.socket, (message) => {
          if (message.type === "matched") {
            throw new Error("matched frame refused by the transport");
          }
        });
        a.client.send({ type: "find" });
        await a.client.next("searching");
        bTypes.length = 0;
        b.client.send({ type: "find" });
        const rolledBack = await b.client.next("matched");
        await b.client.next("partner_left");
        const recovery = await b.client.next(
          "searching",
          (message) => message.recoveredChatId !== undefined
        );
        expect(recovery.recoveredChatId).toBe(rolledBack.chatId);
        expect(bTypes.indexOf("matched")).toBeLessThan(
          bTypes.indexOf("partner_left")
        );
        expect(srv.service.getLiveStats().waiting).toBe(1);

        const c = await connectClient(srv, clients);
        c.client.send({ type: "find" });
        const cMatched = await c.client.next("matched");
        const bMatched = await b.client.next("matched");
        expect(bMatched.chatId).toBe(cMatched.chatId);
        expect(bMatched.chatId).not.toBe(rolledBack.chatId);
      } finally {
        for (const client of clients) await client.terminate();
        await srv.close();
        server = undefined;
      }
    }

    // Nested online broadcast: A turns terminal during a broadcast
    // pass; the last count a later client sees excludes A.
    {
      server = await startTestServer();
      const srv = server;
      const clients: TestClient[] = [];
      const corked: WebSocket[] = [];
      try {
        const a = await connectWithSocket(srv, clients);
        const b = await connectClient(srv, clients);
        const d = await connectClient(srv, clients);
        const counts: number[] = [];
        d.client.ws.on("message", (data) => {
          try {
            const message = JSON.parse(data.toString()) as {
              type: string;
              count?: number;
            };
            if (message.type === "online" && typeof message.count === "number") {
              counts.push(message.count);
            }
          } catch {
            // Ignore non-JSON frames.
          }
        });
        let armed = true;
        patchSend(a.socket, (message) => {
          if (armed && message.type === "online") {
            armed = false;
            startCredentialDrain(a.socket, corked);
          }
        });
        counts.length = 0;
        // Detaching B triggers a broadcast to A and D.
        await b.client.terminate();
        const deadline = Date.now() + 5_000;
        while (counts[counts.length - 1] !== 1) {
          if (Date.now() > deadline) {
            throw new Error(`Online counts never settled: ${counts.join(",")}`);
          }
          await sleep(20);
        }
        expect(counts[0]).toBe(2);
        expect(counts[counts.length - 1]).toBe(1);
      } finally {
        uncorkAll(corked);
        for (const client of clients) await client.terminate();
        await srv.close();
        server = undefined;
      }
    }
  }, 30_000);

  it("keeps a temporarily backpressured searcher queued and matches after the backlog drains", async () => {
    server = await startTestServer();
    const srv = server;
    const clients: TestClient[] = [];
    const corked: WebSocket[] = [];
    try {
      const socketsBefore = new Set(srv.sockets);
      const a = await connectClient(srv, clients);
      const aSocket = [...srv.sockets].find((ws) => !socketsBefore.has(ws));
      if (!aSocket) throw new Error("No server socket for the searcher.");
      a.client.send({ type: "find" });
      await a.client.next("searching");

      // A real over-limit backlog whose oversized-frame allowance
      // is nearly spent: small frames (the online count when B
      // connects) still queue, so the socket stays open and
      // nonterminal, but a matched frame no longer fits.
      (aSocket as unknown as { _socket: { cork(): void } })._socket.cork();
      corked.push(aSocket);
      expect(
        sendSocket(aSocket, {
          type: "error",
          code: "bad_message",
          message: "x".repeat(1_200_000)
        })
      ).toBe(true);
      expect(
        sendSocket(aSocket, {
          type: "error",
          code: "bad_message",
          message: "x".repeat(65_400)
        })
      ).toBe(true);
      expect(aSocket.bufferedAmount).toBeGreaterThan(1024 * 1024);
      expect(socketCanQueue(aSocket, 256)).toBe(false);
      expect(isSocketClosing(aSocket)).toBe(false);
      expect(hasPendingCredentialClose(aSocket)).toBe(false);

      const b = await connectClient(srv, clients);
      expect(isSocketClosing(aSocket)).toBe(false);
      b.client.send({ type: "find" });
      await b.client.next("searching");
      // No match while A cannot receive one, and A's search is not
      // silently discarded: both stay queued.
      await b.client.expectNo("matched", 300);
      expect(srv.service.getLiveStats().waiting).toBe(2);

      // Capacity returns; matching retries without a new find.
      (aSocket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      const aMatched = await a.client.next("matched", undefined, 5_000);
      const bMatched = await b.client.next("matched", undefined, 5_000);
      expect(aMatched.chatId).toBe(bMatched.chatId);
      expect(srv.service.getLiveStats().waiting).toBe(0);
    } finally {
      for (const socket of corked) {
        (socket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      }
      for (const client of clients) await client.terminate();
    }
  }, 30_000);

  it("completes a captured history replay after the partner leaves, and keeps single-frame replay for clients that do not declare chunks", async () => {
    server = await startTestServer();
    const srv = server;
    const clients: TestClient[] = [];
    const corked: WebSocket[] = [];
    try {
      const pair = await matchPair(srv, clients);
      const body = "\u0001".repeat(500);
      const insertedIds: string[] = [];
      for (let i = 0; i < 499; i += 1) {
        insertedIds.push(
          srv.store.insertMessage(
            pair.aMatched.chatId,
            pair.aReady.sessionId,
            `replay-${i}`,
            body
          ).message.id
        );
      }
      insertedIds.push(
        srv.store.insertMessage(
          pair.aMatched.chatId,
          pair.aReady.sessionId,
          "replay-latest",
          "latest-replay"
        ).message.id
      );
      await pair.b.terminate();

      // A client that never declares historyChunks keeps the
      // original contract: the whole window in one resumed frame,
      // so a replace-on-resume client loses nothing.
      const oldClient = await TestClient.connect(srv.wsUrl);
      clients.push(oldClient);
      oldClient.send({ type: "hello", token: pair.bReady.token });
      await oldClient.next("ready");
      const single = await oldClient.next("resumed", undefined, 5_000);
      expect(single.moreHistory).toBe(false);
      expect(single.continuation).toBe(false);
      expect(single.messages).toHaveLength(500);
      expect(single.messages.map((message) => message.id)).toEqual(insertedIds);
      expect(single.messages[single.messages.length - 1]!.text).toBe(
        "latest-replay"
      );
      await oldClient.terminate();

      // A chunked client: hold the replay behind a real backlog
      // after the first chunk, let the partner leave, then drain.
      // The remaining chunks must still complete the captured
      // history even though the chat has ended.
      const socketsBefore = new Set(srv.sockets);
      const chunked = await TestClient.connect(srv.wsUrl);
      clients.push(chunked);
      const chunkedSocket = [...srv.sockets].find(
        (ws) => !socketsBefore.has(ws)
      );
      if (!chunkedSocket) throw new Error("No server socket for the resume.");
      await chunked.hello(pair.bReady.token);
      const first = await chunked.next("resumed", undefined, 5_000);
      expect(first.moreHistory).toBe(true);
      expect(first.continuation).toBe(false);
      expect(first.chunk).toBe(0);
      chunked.send({
        type: "history_ack",
        chatId: first.chatId,
        chunk: first.chunk
      });
      const replayed: string[] = first.messages.map((message) => message.text);
      const replayedIds: string[] = first.messages.map((message) => message.id);

      (chunkedSocket as unknown as { _socket: { cork(): void } })._socket.cork();
      corked.push(chunkedSocket);
      expect(
        sendSocket(chunkedSocket, {
          type: "error",
          code: "bad_message",
          message: "x".repeat(1_200_000)
        })
      ).toBe(true);
      expect(chunkedSocket.bufferedAmount).toBeGreaterThan(1024 * 1024);
      // Let the next chunk attempt run into the backlog and wait.
      await sleep(100);

      pair.a.send({ type: "leave" });
      await pair.a.next("left");
      (chunkedSocket as unknown as { _socket: { uncork(): void } })._socket.uncork();

      await chunked.next("partner_left", undefined, 5_000);
      for (;;) {
        const chunk = await chunked.next("resumed", undefined, 5_000);
        expect(chunk.continuation).toBe(true);
        expect(chunk.chatId).toBe(pair.aMatched.chatId);
        chunked.send({
          type: "history_ack",
          chatId: chunk.chatId,
          chunk: chunk.chunk
        });
        replayed.push(...chunk.messages.map((message) => message.text));
        replayedIds.push(...chunk.messages.map((message) => message.id));
        if (!chunk.moreHistory) break;
      }
      expect(replayed).toHaveLength(500);
      expect(replayedIds).toEqual(insertedIds);
      expect(replayed[replayed.length - 1]).toBe("latest-replay");
    } finally {
      for (const socket of corked) {
        (socket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      }
      for (const client of clients) await client.terminate();
    }
  }, 30_000);

  it("finishes an ended chat's replay after a reconnect, and after the recipient reports", async () => {
    server = await startTestServer();
    const srv = server;
    const clients: TestClient[] = [];
    const corked: WebSocket[] = [];
    const seedHistory = (chatId: string, senderId: string): string[] => {
      const body = "\u0001".repeat(500);
      const insertedIds: string[] = [];
      for (let i = 0; i < 499; i += 1) {
        insertedIds.push(
          srv.store.insertMessage(chatId, senderId, `ended-${i}`, body).message.id
        );
      }
      insertedIds.push(
        srv.store.insertMessage(chatId, senderId, "ended-latest", "latest-ended")
          .message.id
      );
      return insertedIds;
    };
    // Reconnect the recipient as a chunked client, read the first
    // chunk, then hold the rest behind a real backlog.
    const heldReplay = async (
      token: string
    ): Promise<{ client: TestClient; replayed: string[]; replayedIds: string[] }> => {
      const socketsBefore = new Set(srv.sockets);
      const client = await TestClient.connect(srv.wsUrl);
      clients.push(client);
      const socket = [...srv.sockets].find((ws) => !socketsBefore.has(ws));
      if (!socket) throw new Error("No server socket for the resume.");
      // Establish the backlog synchronously inside the first
      // resumed send, before returning from it: corking only
      // after the client receives chunk zero races the server's
      // next-chunk timer, which can hand a live-chat continuation
      // (correctly without `ended`) to the socket before the
      // report or leave, and drainEnded then fails on a chunk
      // that was queued before the chat ended. With the backlog
      // in place first, every later chunk attempt waits behind
      // it, so the chunks drainEnded sees are only the ones sent
      // after the chat ended.
      const originalSend = socket.send.bind(socket);
      let backlogEstablished = false;
      socket.send = ((...args: Parameters<WebSocket["send"]>) => {
        originalSend(...args);
        if (backlogEstablished || typeof args[0] !== "string") return;
        let frame: { type?: unknown; chunk?: unknown };
        try {
          frame = JSON.parse(args[0]) as { type?: unknown; chunk?: unknown };
        } catch {
          return;
        }
        if (frame.type !== "resumed" || frame.chunk !== 0) return;
        backlogEstablished = true;
        (socket as unknown as { _socket: { cork(): void } })._socket.cork();
        corked.push(socket);
        expect(
          sendSocket(socket, {
            type: "error",
            code: "bad_message",
            message: "x".repeat(1_200_000)
          })
        ).toBe(true);
      }) as WebSocket["send"];
      await client.hello(token);
      const first = await client.next("resumed", undefined, 5_000);
      expect(first.moreHistory).toBe(true);
      expect(first.continuation).toBe(false);
      expect(first.chunk).toBe(0);
      expect(first.ended).toBeUndefined();
      expect(backlogEstablished).toBe(true);
      expect(socket.bufferedAmount).toBeGreaterThan(1024 * 1024);
      // Like the browser: confirm the merged chunk, so a reconnect
      // resumes after it instead of resending it.
      client.send({
        type: "history_ack",
        chatId: first.chatId,
        chunk: first.chunk
      });
      const replayed: string[] = first.messages.map((message) => message.text);
      const replayedIds: string[] = first.messages.map((message) => message.id);
      // Let the next chunk attempt run into the backlog and wait.
      await sleep(100);
      return { client, replayed, replayedIds };
    };
    const drainEnded = async (
      client: TestClient,
      chatId: string,
      replayed: string[],
      replayedIds: string[],
      insertedIds: string[]
    ): Promise<void> => {
      for (;;) {
        const chunk = await client.next("resumed", undefined, 5_000);
        expect(chunk.continuation).toBe(true);
        expect(chunk.ended).toBe(true);
        expect(chunk.partnerPresent).toBe(false);
        expect(chunk.chatId).toBe(chatId);
        client.send({
          type: "history_ack",
          chatId: chunk.chatId,
          chunk: chunk.chunk
        });
        replayed.push(...chunk.messages.map((message) => message.text));
        replayedIds.push(...chunk.messages.map((message) => message.id));
        if (!chunk.moreHistory) break;
      }
      expect(replayed).toHaveLength(500);
      expect(replayedIds).toEqual(insertedIds);
      expect(replayed[replayed.length - 1]).toBe("latest-ended");
    };
    try {
      // Partner leaves during the replay, then the recipient's
      // socket drops before the remaining chunks drain. The next
      // hello must finish the retained replay as ended chunks,
      // even though the chat can no longer be resumed.
      const pair = await matchPair(srv, clients);
      const insertedIds = seedHistory(pair.aMatched.chatId, pair.aReady.sessionId);
      await pair.b.terminate();
      const held = await heldReplay(pair.bReady.token);
      pair.a.send({ type: "leave" });
      await pair.a.next("left");
      await held.client.terminate();
      await sleep(200);
      for (const socket of corked.splice(0)) {
        (socket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      }
      await sleep(100);
      const reconnected = await TestClient.connect(srv.wsUrl);
      clients.push(reconnected);
      const ready = await reconnected.hello(pair.bReady.token);
      expect(ready.activeChat).toBe(false);
      await drainEnded(
        reconnected,
        pair.aMatched.chatId,
        held.replayed,
        held.replayedIds,
        insertedIds
      );

      // The recipient reports during the replay: the report takes
      // effect, and the remaining chunks still complete the
      // transcript as ended chunks instead of being cancelled.
      const second = await matchPair(srv, clients);
      const secondInsertedIds = seedHistory(
        second.aMatched.chatId,
        second.aReady.sessionId
      );
      await second.b.terminate();
      const heldSecond = await heldReplay(second.bReady.token);
      heldSecond.client.send({
        type: "report",
        chatId: second.aMatched.chatId,
        category: "spam",
        note: "report during replay"
      });
      await sleep(200);
      for (const socket of corked.splice(0)) {
        (socket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      }
      const left = await heldSecond.client.next("left", undefined, 5_000);
      expect(left.reason).toBe("reported");
      await drainEnded(
        heldSecond.client,
        second.aMatched.chatId,
        heldSecond.replayed,
        heldSecond.replayedIds,
        secondInsertedIds
      );
    } finally {
      for (const socket of corked) {
        (socket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      }
      for (const client of clients) await client.terminate();
    }
  }, 30_000);

  it("ignores a history acknowledgement from a previous socket", async () => {
    server = await startTestServer();
    const srv = server;
    const clients: TestClient[] = [];
    try {
      const pair = await matchPair(srv, clients);
      const body = "\u0001".repeat(500);
      const insertedIds: string[] = [];
      for (let i = 0; i < 499; i += 1) {
        insertedIds.push(
          srv.store.insertMessage(
            pair.aMatched.chatId,
            pair.aReady.sessionId,
            `stale-ack-${i}`,
            body
          ).message.id
        );
      }
      insertedIds.push(
        srv.store.insertMessage(
          pair.aMatched.chatId,
          pair.aReady.sessionId,
          "stale-ack-latest",
          "latest-stale-ack"
        ).message.id
      );
      await pair.b.terminate();

      // Receive every chunk on the first socket but acknowledge
      // none of them, then drop it. The retained replay must
      // survive: queueing the chunks proved nothing about the
      // archive write that was still waiting when it dropped.
      const first = await TestClient.connect(srv.wsUrl);
      clients.push(first);
      await first.hello(pair.bReady.token);
      let finalChunk = -1;
      const firstIds: string[] = [];
      for (;;) {
        const chunk = await first.next("resumed", undefined, 5_000);
        finalChunk = chunk.chunk;
        firstIds.push(...chunk.messages.map((message) => message.id));
        if (!chunk.moreHistory) break;
      }
      expect(finalChunk).toBeGreaterThan(0);
      expect(firstIds).toEqual(insertedIds);
      await first.terminate();
      pair.a.send({ type: "leave" });
      await pair.a.next("left");
      await sleep(200);

      // The delayed acknowledgement for the final chunk arrives
      // on the replacement socket, before that socket has been
      // handed the final chunk again. It must not release the
      // retained replay: the fresh replay's chunks are confirmed
      // only by acknowledgements from the socket that received
      // them, after their own archive writes.
      const reconnected = await TestClient.connect(srv.wsUrl);
      clients.push(reconnected);
      const ready = await reconnected.hello(pair.bReady.token);
      expect(ready.activeChat).toBe(false);
      reconnected.send({
        type: "history_ack",
        chatId: pair.aMatched.chatId,
        chunk: finalChunk
      });
      const replayed: string[] = [];
      const replayedIds: string[] = [];
      for (;;) {
        const chunk = await reconnected.next("resumed", undefined, 5_000);
        expect(chunk.ended).toBe(true);
        expect(chunk.chatId).toBe(pair.aMatched.chatId);
        reconnected.send({
          type: "history_ack",
          chatId: chunk.chatId,
          chunk: chunk.chunk
        });
        replayed.push(...chunk.messages.map((message) => message.text));
        replayedIds.push(...chunk.messages.map((message) => message.id));
        if (!chunk.moreHistory) break;
      }
      expect(replayed).toHaveLength(500);
      expect(replayedIds).toEqual(insertedIds);
      expect(replayed[replayed.length - 1]).toBe("latest-stale-ack");
    } finally {
      for (const client of clients) await client.terminate();
    }
  }, 30_000);

  it("cancels the oversized-frame allowance timer when the socket closes", async () => {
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

      // Call-through timer instrumentation: capture the allowance timer
      // handle itself, so the close assertion below fails if the
      // clearTimeout call is removed but the map entry is still deleted.
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");
      try {
        expect(
          sendSocket(
            serverSocket,
            { type: "error", code: "bad_message", message: "x".repeat(1_200_000) },
            { oversizedFrameGraceMs: 60_000 }
          )
        ).toBe(true);
        expect(hasOversizedFrameAllowance(serverSocket)).toBe(true);
        const allowanceCall = setTimeoutSpy.mock.calls.findIndex(
          (call) => call[1] === 60_000
        );
        expect(allowanceCall).toBeGreaterThanOrEqual(0);
        const allowanceTimer =
          setTimeoutSpy.mock.results[allowanceCall]?.value;
        expect(allowanceTimer).toBeDefined();

        // The socket goes away long before the grace deadline; the
        // timer must be cancelled at close, not retained until then.
        const closed = new Promise<void>((resolve) => {
          serverSocket.once("close", () => resolve());
        });
        serverSocket.terminate();
        await closed;
        expect(hasOversizedFrameAllowance(serverSocket)).toBe(false);
        expect(clearTimeoutSpy).toHaveBeenCalledWith(allowanceTimer);
      } finally {
        setTimeoutSpy.mockRestore();
        clearTimeoutSpy.mockRestore();
      }
    } finally {
      client.terminate();
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  }, 30_000);


  it("retains an ended replay until every chunk is acknowledged, ahead of a newer chat's replay", async () => {
    server = await startTestServer();
    const srv = server;
    const clients: TestClient[] = [];
    const corked: WebSocket[] = [];
    const seedHistory = (chatId: string, senderId: string, label: string): string[] => {
      const body = "\u0001".repeat(500);
      const insertedIds: string[] = [];
      for (let i = 0; i < 499; i += 1) {
        insertedIds.push(
          srv.store.insertMessage(chatId, senderId, `${label}-${i}`, body).message.id
        );
      }
      insertedIds.push(
        srv.store.insertMessage(chatId, senderId, `${label}-latest`, `latest-${label}`)
          .message.id
      );
      return insertedIds;
    };
    try {
      // Chat A ends with a multi-chunk replay the recipient only
      // partly acknowledges. Queueing the rest on a socket must not
      // count as delivery: after a drop, the unacknowledged chunks
      // are sent again from the last acknowledged one.
      const pair = await matchPair(srv, clients);
      const aInsertedIds = seedHistory(
        pair.aMatched.chatId,
        pair.aReady.sessionId,
        "queue-a"
      );
      await pair.b.terminate();
      const socketsBefore = new Set(srv.sockets);
      const held = await TestClient.connect(srv.wsUrl);
      clients.push(held);
      const heldSocket = [...srv.sockets].find((ws) => !socketsBefore.has(ws));
      if (!heldSocket) throw new Error("No server socket for the resume.");
      // Hold the remaining chunks behind a backlog, established inside
      // the first resumed send, so the chat definitely ends before
      // they are sent and every later chunk carries `ended`.
      const backlogEstablished = corkAfterFirstResumed(heldSocket, corked);
      await held.hello(pair.bReady.token);
      const first = await held.next("resumed", undefined, 5_000);
      expect(first.chunk).toBe(0);
      expect(first.moreHistory).toBe(true);
      expect(backlogEstablished()).toBe(true);
      expect(heldSocket.bufferedAmount).toBeGreaterThan(1024 * 1024);
      held.send({ type: "history_ack", chatId: first.chatId, chunk: 0 });
      const acknowledgedIds: string[] = first.messages.map((message) => message.id);
      await sleep(100);
      pair.a.send({ type: "leave" });
      await pair.a.next("left");
      (heldSocket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      // Read the ended chunks but acknowledge only the first of
      // them, then drop the socket.
      let ackedOneMore = false;
      for (;;) {
        const chunk = await held.next("resumed", undefined, 5_000);
        expect(chunk.ended).toBe(true);
        if (!ackedOneMore) {
          expect(chunk.chunk).toBe(1);
          held.send({
            type: "history_ack",
            chatId: chunk.chatId,
            chunk: chunk.chunk
          });
          acknowledgedIds.push(...chunk.messages.map((message) => message.id));
          ackedOneMore = true;
        }
        if (!chunk.moreHistory) break;
      }
      await held.terminate();
      await sleep(200);

      // Reconnect: A's unacknowledged chunks resume from chunk 2.
      // Read them without acknowledging, then match a newer chat B
      // and seed its history, so B's replay must queue behind A's
      // retained replay instead of replacing it.
      const reconnected = await TestClient.connect(srv.wsUrl);
      clients.push(reconnected);
      const ready = await reconnected.hello(pair.bReady.token);
      expect(ready.activeChat).toBe(false);
      let resumedChunk = await reconnected.next("resumed", undefined, 5_000);
      expect(resumedChunk.chatId).toBe(pair.aMatched.chatId);
      expect(resumedChunk.chunk).toBe(2);
      expect(resumedChunk.ended).toBe(true);
      const unacknowledgedIds: string[] = resumedChunk.messages.map(
        (message) => message.id
      );
      while (resumedChunk.moreHistory) {
        resumedChunk = await reconnected.next("resumed", undefined, 5_000);
        expect(resumedChunk.chatId).toBe(pair.aMatched.chatId);
        unacknowledgedIds.push(
          ...resumedChunk.messages.map((message) => message.id)
        );
      }
      // The resent chunks are exactly the unacknowledged suffix of
      // A's history, in order.
      expect(unacknowledgedIds).toEqual(
        aInsertedIds.slice(acknowledgedIds.length)
      );
      reconnected.send({ type: "find" });
      await reconnected.next("searching");
      const partnerB = await connectClient(srv, clients);
      partnerB.client.send({ type: "find" });
      const [matchedB] = await Promise.all([
        reconnected.next("matched"),
        partnerB.client.next("matched")
      ]);
      const bInsertedIds = seedHistory(
        matchedB.chatId,
        pair.bReady.sessionId,
        "queue-b"
      );
      await reconnected.terminate();
      await sleep(200);

      // Next hello: A's remaining chunks finish first, then B's
      // replay. Acknowledge everything this time.
      const socketsBeforeAgain = new Set(srv.sockets);
      const again = await TestClient.connect(srv.wsUrl);
      clients.push(again);
      const againSocket = [...srv.sockets].find(
        (ws) => !socketsBeforeAgain.has(ws)
      );
      if (!againSocket) throw new Error("No server socket for the resume.");
      // A's replay resumes at chunk 2; hold its remaining chunks
      // behind a backlog from that first send, so B's replay is
      // definitely still queued when the live message below is sent.
      const againBacklog = corkAfterFirstResumed(againSocket, corked, 2);
      await again.hello(pair.bReady.token);
      const order: string[] = [];
      const bTexts: string[] = [];
      const aIds: string[] = [];
      const bIds: string[] = [];
      let liveMessageId = "";
      let aDone = false;
      let bDone = false;
      let liveSent = false;
      while (!aDone || !bDone) {
        const chunk = await again.next("resumed", undefined, 5_000);
        order.push(chunk.chatId);
        again.send({
          type: "history_ack",
          chatId: chunk.chatId,
          chunk: chunk.chunk
        });
        if (chunk.chatId === pair.aMatched.chatId) {
          expect(chunk.ended).toBe(true);
          aIds.push(...chunk.messages.map((message) => message.id));
          if (!chunk.moreHistory) aDone = true;
          if (!liveSent) {
            liveSent = true;
            // A's remaining chunks are held behind the backlog
            // established in its first resumed send, so B's replay
            // is definitely still queued. B's partner now sends a
            // live message. It must be preserved in B's replay
            // transcript, not delivered ahead of B's first resumed
            // frame to a client with no chat installed, where it
            // would be discarded and then overwritten by the
            // captured snapshot.
            expect(againBacklog()).toBe(true);
            await sleep(100);
            partnerB.client.send({
              type: "send",
              clientMsgId: "live-before-replay-1",
              text: "live-before-replay"
            });
            const ack = await partnerB.client.next("ack", undefined, 5_000);
            expect(ack.delivered).toBe(true);
            liveMessageId = ack.messageId;
            (againSocket as unknown as { _socket: { uncork(): void } })._socket.uncork();
          }
        } else {
          expect(chunk.chatId).toBe(matchedB.chatId);
          bIds.push(...chunk.messages.map((message) => message.id));
          bTexts.push(...chunk.messages.map((message) => message.text));
          if (!chunk.moreHistory) bDone = true;
        }
      }
      // A's chunks all precede B's, and together with the two
      // acknowledged chunks they complete A's 500 messages. B's
      // replay window still holds 500, now ending with the live
      // message instead of dropping it, and no live frame for it
      // arrives separately.
      expect(order.indexOf(matchedB.chatId)).toBeGreaterThan(
        order.lastIndexOf(pair.aMatched.chatId)
      );
      expect([...acknowledgedIds, ...aIds]).toEqual(aInsertedIds);
      // B's window holds the newest 500: the seeded history minus
      // its oldest message, then the live message.
      expect(bIds).toEqual([...bInsertedIds.slice(1), liveMessageId]);
      expect(bTexts[bTexts.length - 2]).toBe("latest-queue-b");
      expect(bTexts[bTexts.length - 1]).toBe("live-before-replay");
      await again.expectNo("message", 300);

      // Fully acknowledged replays are released: once B also ends,
      // a reconnect is sent no history at all.
      partnerB.client.send({ type: "leave" });
      await partnerB.client.next("left");
      await again.terminate();
      await sleep(200);
      const final = await TestClient.connect(srv.wsUrl);
      clients.push(final);
      const finalReady = await final.hello(pair.bReady.token);
      expect(finalReady.activeChat).toBe(false);
      await final.expectNo("resumed", 300);
    } finally {
      for (const socket of corked) {
        (socket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      }
      for (const client of clients) await client.terminate();
    }
  }, 30_000);

  it("defers seat recovery until the active chat replay finishes", async () => {
    server = await startTestServer();
    const srv = server;
    const clients: TestClient[] = [];
    const corked: WebSocket[] = [];
    try {
      const owner = await connectClient(srv, clients);
      owner.client.send({ type: "backup_code_create" });
      const created = await owner.client.next("backup_code");

      const pair = await matchPair(srv, clients);
      const body = "\u0001".repeat(500);
      const insertedIds: string[] = [];
      for (let i = 0; i < 500; i += 1) {
        insertedIds.push(
          srv.store.insertMessage(
            pair.aMatched.chatId,
            pair.aReady.sessionId,
            `seat-replay-${i}`,
            body
          ).message.id
        );
      }
      await pair.b.terminate();

      // Resume with the replay held behind a backlog established
      // inside the first resumed send, so a delivery chain is
      // scheduled and waiting to send more.
      const socketsBefore = new Set(srv.sockets);
      const held = await TestClient.connect(srv.wsUrl);
      clients.push(held);
      const socket = [...srv.sockets].find((ws) => !socketsBefore.has(ws));
      if (!socket) throw new Error("No server socket for the resume.");
      const backlogEstablished = corkAfterFirstResumed(socket, corked);
      await held.hello(pair.bReady.token);
      const first = await held.next("resumed", undefined, 5_000);
      expect(first.chunk).toBe(0);
      expect(first.moreHistory).toBe(true);
      expect(backlogEstablished()).toBe(true);
      expect(socket.bufferedAmount).toBeGreaterThan(1024 * 1024);
      const replayedIds: string[] = first.messages.map((message) => message.id);
      await sleep(100);

      // Redeeming another seat's backup code while the active chat's
      // replay still has unsent chunks is rejected before any
      // credential changes: clearing the replay would strand the
      // partial transcript while the chat stays open. The rejection
      // is not a failed try, so the same code works below.
      const seatBefore = srv.store.getSeatIdForSession(pair.bReady.sessionId);
      held.send({ type: "backup_redeem", code: created.code });
      (socket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      const rejected = await held.next(
        "error",
        (message) => message.code === "bad_code",
        5_000
      );
      expect(rejected.message).toContain("history to finish loading");
      expect(srv.store.getSeatIdForSession(pair.bReady.sessionId)).toBe(
        seatBefore
      );
      await held.expectNo("seat_restored", 300);

      // The remaining chunks are pre-redemption chunks: they complete
      // the transcript instead of being cancelled.
      for (;;) {
        const chunk = await held.next("resumed", undefined, 5_000);
        expect(chunk.chatId).toBe(pair.aMatched.chatId);
        replayedIds.push(...chunk.messages.map((message) => message.id));
        if (!chunk.moreHistory) break;
      }
      expect(replayedIds).toEqual(insertedIds);

      // With the replay handed off, the same code now recovers the
      // other seat, and no old-seat history arrives after it.
      held.send({ type: "backup_redeem", code: created.code });
      await held.next("seat_restored", undefined, 5_000);
      expect(srv.store.getSeatIdForSession(pair.bReady.sessionId)).not.toBe(
        seatBefore
      );
      await held.expectNo("resumed", 700);
    } finally {
      for (const socket of corked) {
        (socket as unknown as { _socket: { uncork(): void } })._socket.uncork();
      }
      for (const client of clients) await client.terminate();
    }
  }, 30_000);

  it("sends resumed history in bounded chunks without dropping older messages", async () => {
    server = await startTestServer();
    const srv = server;
    const clients: TestClient[] = [];
    try {
      const pair = await matchPair(srv, clients);
      // Control characters JSON-escape to six bytes each, so 500
      // messages of 500 characters serialize far past the backlog
      // limit if only the message count is capped.
      const body = "\u0001".repeat(500);
      // The older bodies are identical, so identity and order are
      // asserted on the inserted message IDs, not on the text.
      const insertedIds: string[] = [];
      for (let i = 0; i < 499; i += 1) {
        insertedIds.push(
          srv.store.insertMessage(
            pair.aMatched.chatId,
            pair.aReady.sessionId,
            `history-${i}`,
            body
          ).message.id
        );
      }
      insertedIds.push(
        srv.store.insertMessage(
          pair.aMatched.chatId,
          pair.aReady.sessionId,
          "history-latest",
          "latest-history"
        ).message.id
      );

      await pair.b.terminate();
      const resumedSide = await connectClient(srv, clients, pair.bReady.token);
      // Every frame stays bounded, and the chunks together replay
      // the whole history instead of dropping the older messages.
      const replayed: string[] = [];
      const replayedIds: string[] = [];
      let expectedChunk = 0;
      for (;;) {
        const resumed = await resumedSide.client.next("resumed");
        expect(Buffer.byteLength(JSON.stringify(resumed))).toBeLessThan(
          300 * 1024
        );
        expect(resumed.chunk).toBe(expectedChunk);
        expectedChunk += 1;
        resumedSide.client.send({
          type: "history_ack",
          chatId: resumed.chatId,
          chunk: resumed.chunk
        });
        replayed.push(...resumed.messages.map((message) => message.text));
        replayedIds.push(...resumed.messages.map((message) => message.id));
        if (!resumed.moreHistory) break;
      }
      expect(replayed).toHaveLength(500);
      expect(replayedIds).toEqual(insertedIds);
      expect(replayed[replayed.length - 1]).toBe("latest-history");
    } finally {
      for (const client of clients) await client.terminate();
    }
  }, 30_000);
});
