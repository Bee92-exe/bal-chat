/**
 * Seeded simulation harness for ChatService.
 *
 * A fake clock and a seeded random source drive random users (connect, drop,
 * retry, report, block, twin tabs). Every step checks the core safety
 * invariants. The same seed always makes the same choices, so any failure can
 * be replayed by running that seed again.
 *
 * This in-process run drives ChatService directly for deterministic replay.
 * The real HTTP/WebSocket lifecycle (upgrade, close event, detach, resume)
 * is covered separately by the seeded socket simulation in
 * tests/simulation.test.ts, which routes actors through a temporary server.
 */
import { solveBotCheck } from "../src/bot-check.js";
import {
  ChatService,
  type ChatServiceOptions,
  type Connection,
  type ConnectionState,
  type ImmediateHandle,
  type ServiceClock,
  type ServiceRandom,
  type TimerHandle
} from "../src/chat-service.js";
import type { ClientMessage, ServerMessage } from "../src/protocol.js";
import { Store } from "../src/store.js";

interface FakeTimer {
  id: number;
  at: number;
  fn: () => void;
  cancelled: boolean;
  unref(): FakeTimer;
}

interface FakeImmediate {
  fn: () => void;
  cancelled: boolean;
}

class SimClock implements ServiceClock {
  private current: number;
  private nextId = 1;
  private timers: FakeTimer[] = [];
  private immediates: FakeImmediate[] = [];

  constructor(start: number) {
    this.current = start;
  }

  now(): number {
    return this.current;
  }

  setTimeout(fn: () => void, ms: number): TimerHandle {
    const timer: FakeTimer = {
      id: this.nextId++,
      at: this.current + Math.max(0, ms),
      fn,
      cancelled: false,
      unref() {
        return timer;
      }
    };
    this.timers.push(timer);
    return timer as unknown as TimerHandle;
  }

  clearTimeout(handle: TimerHandle): void {
    (handle as unknown as FakeTimer).cancelled = true;
  }

  setImmediate(fn: () => void): ImmediateHandle {
    const entry: FakeImmediate = { fn, cancelled: false };
    this.immediates.push(entry);
    return entry as unknown as ImmediateHandle;
  }

  clearImmediate(handle: ImmediateHandle): void {
    (handle as unknown as FakeImmediate).cancelled = true;
  }

  flushImmediates(): void {
    let rounds = 0;
    for (;;) {
      const batch = this.immediates;
      this.immediates = [];
      if (batch.length === 0) return;
      for (const entry of batch) {
        if (!entry.cancelled) entry.fn();
      }
      rounds += 1;
      if (rounds > 100) throw new Error("simulation: immediate callbacks did not settle");
    }
  }

  advance(ms: number): void {
    const target = this.current + ms;
    for (;;) {
      let next: FakeTimer | null = null;
      for (const timer of this.timers) {
        if (timer.cancelled || timer.at > target) continue;
        if (!next || timer.at < next.at || (timer.at === next.at && timer.id < next.id)) next = timer;
      }
      if (!next) break;
      next.cancelled = true;
      this.current = Math.max(this.current, next.at);
      next.fn();
      this.flushImmediates();
    }
    this.current = target;
    this.timers = this.timers.filter((timer) => !timer.cancelled);
    this.flushImmediates();
  }
}

class SeededRandom implements ServiceRandom {
  constructor(private readonly next: () => number) {}

  bytes(size: number): Buffer {
    const out = Buffer.alloc(size);
    for (let i = 0; i < size; i += 1) out[i] = Math.floor(this.next() * 256);
    return out;
  }

  int(max: number): number {
    return Math.min(max - 1, Math.floor(this.next() * max));
  }
}

/** Small deterministic generator (mulberry32). Returns floats in [0, 1). */
export function seededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class SimConnection implements Connection {
  readonly inbox: ServerMessage[] = [];
  closed: { code: number; reason: string } | null = null;

  constructor(
    readonly id: string,
    readonly ip: string
  ) {}

  send(message: ServerMessage): boolean {
    this.inbox.push(message);
    return true;
  }

  close(code: number, reason: string): void {
    this.closed = { code, reason };
  }
}

interface Actor {
  index: number;
  conn: SimConnection | null;
  state: ConnectionState | null;
  token?: string;
  seatToken?: string;
  sessionId?: string;
  seatId?: string;
  inChatId: string | null;
  acked: Map<string, { messageId: string; seq: number }>;
  retryIds: string[];
  msgCounter: number;
  helloBase: { token?: string; seatToken?: string } | null;
  helloAttempts: number;
}

export interface SimulationOptions {
  steps?: number;
  actors?: number;
  /** Test hook. If it throws, the failure is recorded like an invariant break. */
  probe?: (step: number, action: string, seed: number) => void;
}

export interface SimulationResult {
  seed: number;
  ok: boolean;
  error: string | null;
  log: string[];
  chats: number;
  messages: number;
}

const CHALLENGE_SOLVE_LIMIT = 4;

export function runSimulation(seed: number, options: SimulationOptions = {}): SimulationResult {
  const steps = options.steps ?? 200;
  const actorCount = options.actors ?? 8;
  const actionRng = seededRng(seed);
  const randomRng = seededRng(seed ^ 0x9e3779b9);
  const clock = new SimClock(1_700_000_000_000);
  const store = new Store(":memory:", () => clock.now());
  const serviceOptions: ChatServiceOptions = {
    clock,
    random: new SeededRandom(randomRng),
    graceMs: 5_000,
    maxMessageLength: 500,
    rateLimitWindowMs: 10_000,
    rateLimitMax: 1_000,
    moderation: { enabled: false, strikeLimit: 3, strikeWindowHours: 24 },
    perIpSessionLimit: 100_000,
    perIpSessionWindowMs: 60_000,
    botCheckDifficulty: 1,
    autoPauseReports: 3,
    autoPauseWindowHours: 24,
    reportCooldownMs: 0,
    writeQueueLimit: 500,
    recentPartnerWindowMs: 0,
    maxQueueSize: 100
  };
  const service = new ChatService(store, serviceOptions);
  const log: string[] = [];
  let stepNo = 0;
  let actionName = "setup";
  let connSeq = 0;

  const newActor = (index: number, seatToken?: string): Actor => ({
    index,
    conn: null,
    state: null,
    seatToken,
    inChatId: null,
    acked: new Map(),
    retryIds: [],
    msgCounter: 0,
    helloBase: null,
    helloAttempts: 0
  });

  const actors: Actor[] = Array.from({ length: actorCount }, (_, i) => newActor(i));

  const fail = (reason: string): never => {
    throw new Error(`seed=${seed} step=${stepNo} action=${actionName}: ${reason}`);
  };

  const sendRaw = (actor: Actor, message: ClientMessage | Record<string, unknown>): void => {
    const state = actor.state;
    if (!state) fail("actor has no connection");
    service.handleRaw(state!, JSON.stringify(message));
    drain();
  };

  const handleMessage = (actor: Actor, message: ServerMessage): void => {
    switch (message.type) {
      case "ready": {
        // A new session id is a fresh identity. Old client message ids belong to the old session.
        if (actor.sessionId && actor.sessionId !== message.sessionId) {
          actor.acked.clear();
          actor.retryIds.length = 0;
        }
        actor.token = message.token;
        actor.sessionId = message.sessionId;
        actor.seatToken = message.seatToken;
        actor.seatId = store.getSession(message.sessionId)?.seatId ?? actor.seatId;
        actor.helloAttempts = 0;
        if (!message.activeChat) actor.inChatId = null;
        break;
      }
      case "challenge": {
        actor.helloAttempts += 1;
        if (actor.helloAttempts > CHALLENGE_SOLVE_LIMIT) fail("bot check did not accept an answer");
        const base = actor.helloBase ?? {};
        const pow = solveBotCheck(message.challenge, message.difficulty);
        const state = actor.state;
        if (!state) fail("actor has no connection while solving bot check");
        service.handleRaw(state!, JSON.stringify({ type: "hello", ...base, pow }));
        break;
      }
      case "resumed": {
        actor.inChatId = message.chatId;
        break;
      }
      case "matched": {
        const row = store.db
          .prepare("SELECT a_session, b_session, a_seat, b_seat FROM chats WHERE id = ?")
          .get(message.chatId) as
          | { a_session: string; b_session: string; a_seat: string | null; b_seat: string | null }
          | undefined;
        if (!row) fail("matched chat is not in the store");
        if (row!.a_session === row!.b_session) fail("a session matched with itself");
        if (!row!.a_seat || !row!.b_seat || row!.a_seat === row!.b_seat) {
          fail("two tabs of one seat matched");
        }
        if (store.isBlockedEither(row!.a_session, row!.b_session)) {
          fail("matched a blocked session pair");
        }
        if (store.isSeatBlockedEither(row!.a_seat!, row!.b_seat!)) {
          fail("matched a blocked seat pair");
        }
        if (actor.inChatId !== null && actor.inChatId !== message.chatId) {
          fail("session entered a second chat");
        }
        const open = store.db
          .prepare(
            "SELECT COUNT(*) AS count FROM chats WHERE ended_at IS NULL AND (a_session = ? OR b_session = ?)"
          )
          .get(actor.sessionId, actor.sessionId) as { count: number };
        if (open.count !== 1) fail(`session is in ${open.count} open chats`);
        actor.inChatId = message.chatId;
        break;
      }
      case "left":
      case "partner_left":
      case "banned": {
        actor.inChatId = null;
        break;
      }
      case "ack": {
        const previous = actor.acked.get(message.clientMsgId);
        const rows = store.db
          .prepare("SELECT COUNT(*) AS count FROM messages WHERE sender_session = ? AND client_msg_id = ?")
          .get(actor.sessionId, message.clientMsgId) as { count: number };
        if (message.duplicate) {
          if (!previous) fail(`first ack for ${message.clientMsgId} was marked duplicate`);
          if (previous!.messageId !== message.messageId || previous!.seq !== message.seq) {
            fail(`retry ack for ${message.clientMsgId} changed the message id or seq`);
          }
        } else {
          if (previous) fail(`retry ack for ${message.clientMsgId} was not marked duplicate`);
          actor.acked.set(message.clientMsgId, { messageId: message.messageId, seq: message.seq });
          actor.retryIds.push(message.clientMsgId);
        }
        if (rows.count !== 1) fail(`message ${message.clientMsgId} has ${rows.count} stored rows`);
        break;
      }
      default:
        break;
    }
  };

  const drain = (): void => {
    let guard = 0;
    for (;;) {
      clock.flushImmediates();
      let handled = false;
      for (const actor of actors) {
        const conn = actor.conn;
        if (!conn) continue;
        while (conn.inbox.length > 0) {
          const message = conn.inbox.shift()!;
          handled = true;
          handleMessage(actor, message);
        }
      }
      if (!handled) return;
      guard += 1;
      if (guard > 500) fail("server messages did not settle");
    }
  };

  const randomActor = (): Actor => actors[Math.floor(actionRng() * actors.length)]!;

  const connect = (actor: Actor, mode: "new" | "resume" | "same-seat"): void => {
    if (actor.state) {
      // Replacement connection: detach the previous one so its session cannot
      // keep matching or receiving events nobody validates.
      const previous = actor.state;
      actor.conn = null;
      actor.state = null;
      actor.inChatId = null;
      service.detach(previous);
      drain();
    }
    const conn = new SimConnection(`conn-${connSeq++}`, "203.0.113.7");
    actor.conn = conn;
    actor.state = service.attach(conn);
    actor.helloAttempts = 0;
    let hello: { token?: string; seatToken?: string };
    if (mode === "resume" && actor.token) {
      hello = { token: actor.token, ...(actor.seatToken ? { seatToken: actor.seatToken } : {}) };
    } else if (mode === "same-seat" && actor.seatToken) {
      hello = { seatToken: actor.seatToken };
    } else {
      hello = {};
    }
    actor.helloBase = hello;
    service.handleRaw(actor.state, JSON.stringify({ type: "hello", ...hello }));
    drain();
  };

  const disconnect = (actor: Actor): void => {
    if (!actor.state) return;
    const state = actor.state;
    actor.conn = null;
    actor.state = null;
    actor.inChatId = null;
    service.detach(state);
    drain();
  };

  const checkDatabaseInvariants = (): void => {
    const gaps = store.db
      .prepare(
        `SELECT chat_id FROM messages GROUP BY chat_id
         HAVING MIN(seq) != 1 OR MAX(seq) != COUNT(*)`
      )
      .all() as Array<{ chat_id: string }>;
    if (gaps.length > 0) fail(`sequence gap in ${gaps.length} chat(s)`);

    const duplicates = store.db
      .prepare(
        `SELECT sender_session, client_msg_id FROM messages
         GROUP BY sender_session, client_msg_id HAVING COUNT(*) > 1`
      )
      .all() as Array<{ client_msg_id: string }>;
    if (duplicates.length > 0) fail(`duplicate stored message in ${duplicates.length} sender/id pair(s)`);

    const selfMatches = store.db
      .prepare(
        `SELECT id FROM chats
         WHERE a_session = b_session OR (a_seat IS NOT NULL AND a_seat = b_seat)`
      )
      .all() as Array<{ id: string }>;
    if (selfMatches.length > 0) fail(`stored self-match in ${selfMatches.length} chat(s)`);

    const sharedSessions = store.db
      .prepare(
        `SELECT session_id FROM (
           SELECT a_session AS session_id FROM chats WHERE ended_at IS NULL
           UNION ALL
           SELECT b_session AS session_id FROM chats WHERE ended_at IS NULL
         ) GROUP BY session_id HAVING COUNT(*) > 1`
      )
      .all() as Array<{ session_id: string }>;
    if (sharedSessions.length > 0) fail(`${sharedSessions.length} session(s) in two open chats`);
  };

  const performAction = (): string => {
    actionName = "choosing";
    const actor = randomActor();
    const roll = actionRng();
    const nextId = (): string => {
      actor.msgCounter += 1;
      return `sim-${actor.index}-${actor.msgCounter}-msg`;
    };

    if (!actor.conn) {
      if (roll < 0.45 && actor.token) {
        actionName = "resume";
        connect(actor, "resume");
        return "resume";
      }
      if (roll < 0.85) {
        actionName = "connect";
        connect(actor, actor.seatToken && roll < 0.65 ? "same-seat" : "new");
        return "connect";
      }
      actionName = "tick";
      clock.advance(2_000 + Math.floor(actionRng() * 8_000));
      drain();
      return "tick";
    }

    if (actor.inChatId) {
      if (roll < 0.42) {
        actionName = "send";
        actor.helloBase = null;
        sendRaw(actor, { type: "send", clientMsgId: nextId(), text: `hello from ${actor.index}` });
        return "send";
      }
      if (roll < 0.58 && actor.retryIds.length > 0) {
        actionName = "retry";
        const id = actor.retryIds[Math.floor(actionRng() * actor.retryIds.length)]!;
        sendRaw(actor, { type: "send", clientMsgId: id, text: "retry" });
        return "retry";
      }
      if (roll < 0.68) {
        actionName = "leave";
        sendRaw(actor, { type: "leave" });
        return "leave";
      }
      if (roll < 0.74) {
        actionName = "block";
        sendRaw(actor, { type: "block", chatId: actor.inChatId });
        return "block";
      }
      if (roll < 0.80) {
        actionName = "report";
        sendRaw(actor, { type: "report", chatId: actor.inChatId, category: "spam", note: "sim" });
        return "report";
      }
      if (roll < 0.86) {
        actionName = "typing";
        sendRaw(actor, { type: "typing", on: actionRng() < 0.5 });
        return "typing";
      }
      if (roll < 0.94) {
        actionName = "drop";
        disconnect(actor);
        return "drop";
      }
      actionName = "tick";
      clock.advance(1_000 + Math.floor(actionRng() * 14_000));
      drain();
      return "tick";
    }

    if (roll < 0.40) {
      actionName = "find";
      actor.helloBase = null;
      sendRaw(actor, { type: "find" });
      return "find";
    }
    if (roll < 0.50) {
      actionName = "cancel";
      sendRaw(actor, { type: "cancel_find" });
      return "cancel";
    }
    if (roll < 0.56 && actor.seatToken && actors.length < 12) {
      actionName = "twin";
      // A second tab on the same seat. Matching must never pair the two.
      const twin = newActor(actors.length, actor.seatToken);
      actors.push(twin);
      connect(twin, "same-seat");
      return "twin";
    }
    if (roll < 0.72) {
      actionName = "drop";
      disconnect(actor);
      return "drop";
    }
    if (roll < 0.82) {
      actionName = "tab";
      connect(actor, "new");
      return "tab";
    }
    actionName = "tick";
    clock.advance(1_000 + Math.floor(actionRng() * 14_000));
    drain();
    return "tick";
  };

  try {
    for (let step = 1; step <= steps; step += 1) {
      stepNo = step;
      actionName = performAction();
      log.push(`${step}:${actionName}`);
      checkDatabaseInvariants();
      options.probe?.(step, actionName, seed);
    }
    clock.advance(60_000);
    drain();
    checkDatabaseInvariants();
    const chats = (store.db.prepare("SELECT COUNT(*) AS count FROM chats").get() as { count: number }).count;
    const messages = (store.db.prepare("SELECT COUNT(*) AS count FROM messages").get() as { count: number })
      .count;
    return { seed, ok: true, error: null, log, chats, messages };
  } catch (error) {
    // Record the step that threw. The probe path already logged its step
    // before running, so only append when the log is short by one entry.
    if (stepNo > 0 && log.length < stepNo) log.push(`${stepNo}:${actionName}`);
    const message = error instanceof Error ? error.message : String(error);
    return {
      seed,
      ok: false,
      error: message.startsWith(`seed=${seed} `) ? message : `seed=${seed} step=${stepNo} action=${actionName}: ${message}`,
      log,
      chats: 0,
      messages: 0
    };
  } finally {
    service.shutdown();
    store.close();
  }
}
