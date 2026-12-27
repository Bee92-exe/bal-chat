import WebSocket, { WebSocketServer } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { hasPendingCredentialClose, sendSocket } from "../src/app.js";
import {
  connectClient,
  startTestServer,
  type TestClient,
  type TestServer
} from "./helpers.js";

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

  it("refuses inbound frames while a credential close is pending, except safety actions", async () => {
    // A draining socket can queue no reply, so routing its frames could
    // commit state the client never learns about: a different-seat
    // backup redemption would create a token whose seat_restored is
    // refused, and a find could match a healthy peer to this socket.
    // Drive a real application connection into that state and send the
    // frames through the app's own message handler, so restoring a
    // handler that forwards text straight to the service fails here:
    // the redemption would move the session to the owner's seat and
    // mint a token, and the find would queue it for matching.
    server = await startTestServer();
    const clients: TestClient[] = [];
    let serverSocket: WebSocket | undefined;
    try {
      const owner = await connectClient(server, clients);
      owner.client.send({ type: "backup_code_create" });
      const created = await owner.client.next("backup_code");

      const socketsBefore = new Set(server.sockets);
      const draining = await connectClient(server, clients);
      serverSocket = [...server.sockets].find((ws) => !socketsBefore.has(ws));
      if (!serverSocket) throw new Error("No server socket for the draining client.");

      // Match the draining client first, so a report sent while it
      // drains has a real chat to act on below.
      draining.client.send({ type: "find" });
      await draining.client.next("searching");
      const partner = await connectClient(server, clients);
      partner.client.send({ type: "find" });
      const [drainingMatched] = await Promise.all([
        draining.client.next("matched"),
        partner.client.next("matched")
      ]);
      const seatBefore = server.store.getSeatIdForSession(draining.ready.sessionId);
      expect(seatBefore).toBeTruthy();
      expect(seatBefore).not.toBe(
        server.store.getSeatIdForSession(owner.ready.sessionId)
      );
      const tokenCount = (): number =>
        (
          server!.store.db
            .prepare("SELECT COUNT(*) AS count FROM seat_tokens")
            .get() as { count: number }
        ).count;
      const tokensBefore = tokenCount();

      // Cork the server socket so its send backlog piles up past the
      // slow-consumer guard, then queue a credential behind it: that
      // is what puts this connection into the pending-close state.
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
        sendSocket(serverSocket, { type: "seat_restored", seatToken: "queued-token" })
      ).toBe(true);
      expect(hasPendingCredentialClose(serverSocket)).toBe(true);

      // Observe the server socket's message events, registered after
      // the application handler, so each observed frame has already
      // been through that handler. A fixed sleep could assert before
      // the frames were processed and pass with the guard removed.
      let inboundSeen = 0;
      let inboundWaiters: Array<() => void> = [];
      serverSocket.on("message", () => {
        inboundSeen += 1;
        const waiters = inboundWaiters;
        inboundWaiters = [];
        for (const wake of waiters) wake();
      });
      const waitInbound = async (count: number): Promise<void> => {
        const deadline = Date.now() + 5_000;
        while (inboundSeen < count) {
          if (Date.now() > deadline) {
            throw new Error(`Only ${inboundSeen} of ${count} inbound frames arrived.`);
          }
          await new Promise<void>((resolve) => {
            inboundWaiters.push(resolve);
            setTimeout(resolve, 50);
          });
        }
      };

      draining.client.send({ type: "backup_redeem", code: created.code });
      draining.client.send({ type: "find" });
      draining.client.ws.send(Buffer.from("binary"));
      await waitInbound(3);

      // Nothing the draining client sent may have committed: same seat,
      // no new seat token, and it is not waiting to be matched.
      expect(server.store.getSeatIdForSession(draining.ready.sessionId)).toBe(
        seatBefore
      );
      expect(tokenCount()).toBe(tokensBefore);
      expect(server.service.getLiveStats().waiting).toBe(0);
      expect(serverSocket.readyState).toBe(WebSocket.OPEN);
      expect(hasPendingCredentialClose(serverSocket)).toBe(true);

      // A report is the exception: the write must not be silently
      // dropped just because its acknowledgement cannot be queued
      // behind the backlog. It commits, blocks, and ends the chat,
      // which the partner can see even though the draining client
      // cannot be told yet.
      const reportCount = (): number =>
        (
          server!.store.db
            .prepare("SELECT COUNT(*) AS count FROM reports")
            .get() as { count: number }
        ).count;
      expect(reportCount()).toBe(0);
      draining.client.send({
        type: "report",
        chatId: drainingMatched.chatId,
        category: "spam",
        note: ""
      });
      await waitInbound(4);
      expect(reportCount()).toBe(1);
      await partner.client.next("partner_left");
      expect(hasPendingCredentialClose(serverSocket)).toBe(true);

      // A healthy peer searching now must not be matched to the
      // draining socket either.
      const peer = await connectClient(server, clients);
      peer.client.send({ type: "find" });
      await peer.client.next("searching");
      await peer.client.expectNo("matched", 150);
      expect(server.service.getLiveStats().waiting).toBe(1);
    } finally {
      if (serverSocket) {
        (serverSocket as unknown as { _socket: { uncork(): void } })._socket.uncork();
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
});
