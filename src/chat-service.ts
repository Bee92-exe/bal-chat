import { createHash, randomBytes, randomInt } from "node:crypto";
import { verifyBotCheck } from "./bot-check.js";
import {
  isCollapsedWordRule,
  mergeWordLists,
  moderateText,
  validateWordLists,
  type ModerationSettings,
  type ModerationWordLists
} from "./moderation.js";
import { AdaptiveLimiter, TokenBucket } from "./rate-limit.js";
import {
  PROTOCOL_VERSION,
  parseClientMessage,
  type ClientMessage,
  type ErrorCode,
  type FriendRequestView,
  type FriendView,
  type LeftReason,
  type MessageView,
  type ServerMessage
} from "./protocol.js";
import type { MessageRecord, ReportSnapshotEntry, Store } from "./store.js";

export interface Connection {
  id: string;
  ip: string;
  send(message: ServerMessage): boolean;
  close(code: number, reason: string): void;
  /**
   * True while a credential reply drains behind a slow-consumer
   * backlog on this socket, when the transport tracks that itself.
   * The service reads it live rather than trusting only the cached
   * flag on ConnectionState, which is set on send and on inbound
   * frames: a queued session that sends nothing more must still
   * drop out of matching.
   */
  readonly credentialDraining?: boolean;
  /**
   * True once the transport has issued (or deferred) a close for
   * this socket, including a slow-consumer close and the moment a
   * credential drain finishes and its close is finally sent. The
   * socket stays terminal until detach: it must not be matched,
   * invited, or shown present, even if an in-flight frame arrives
   * during the closing handshake.
   */
  readonly closing?: boolean;
  /**
   * True when a frame of this size would queue on the transport
   * instead of being refused by its slow-consumer guard. Match
   * setup checks it before committing a chat, so a peer with no
   * room for the matched frame is skipped before the healthy side
   * loses its queue place or invitation. Transports without a
   * backlog guard omit it and are treated as always able to queue.
   */
  canQueue?(frameBytes: number): boolean;
}

export interface ConnectionState {
  readonly id: string;
  readonly conn: Connection;
  sessionId: string | null;
  /** Pending bot-check challenge for a new session on this socket. */
  challenge: string | null;
  challengeDifficulty: number;
  challengeIssuedAt: number;
  /** Raw frame bucket per socket, to stop floods before parsing. */
  frameBucket: TokenBucket;
  /**
   * True while a credential reply is queued behind a slow-consumer
   * backlog and the socket close is deferred until it drains. Such a
   * socket must not be closed early: an immediate close arms the ws
   * close timer, which can destroy the socket with the committed
   * credential still queued behind the backlog. The adapter sets
   * this and defers any close the service requests, keeping its code,
   * so a replaced session still ends 4001 and a signed-out device
   * 4003 once the backlog empties.
   */
  credentialDraining: boolean;
  closing: boolean;
  /**
   * True when this client declared in hello that it merges chunked
   * resumed history. Clients that never declare it keep the
   * original contract: the whole replay window in one frame, which
   * a replace-on-resume client can show without losing the older
   * chunks it would otherwise overwrite.
   */
  historyChunks: boolean;
  /** Partner/friend presence has already been withdrawn for a terminal socket. */
  terminalNoted: boolean;
}

export type TimerHandle = ReturnType<typeof setTimeout>;
export type ImmediateHandle = ReturnType<typeof setImmediate>;

/** Time source for the service. Tests swap in a fake clock to run time forward. */
export interface ServiceClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
  setImmediate(fn: () => void): ImmediateHandle;
  clearImmediate(handle: ImmediateHandle): void;
}

/** Random source for service values (bot-check challenges and backup codes). */
export interface ServiceRandom {
  bytes(size: number): Buffer;
  int(max: number): number;
}

export interface ChatServiceOptions {
  clock?: ServiceClock;
  random?: ServiceRandom;
  graceMs: number;
  maxMessageLength: number;
  rateLimitWindowMs: number;
  rateLimitMax: number;
  moderation: ModerationSettings;
  /** Extra rules from the startup file. Admin edits live in the settings table. */
  moderationWords?: ModerationWordLists;
  /** Attach chat messages to a report only when the reporter asks and this is on. */
  reportSnapshotEnabled?: boolean;
  perIpSessionLimit: number;
  perIpSessionWindowMs: number;
  botCheckDifficulty: number;
  autoPauseReports: number;
  autoPauseWindowHours: number;
  reportCooldownMs: number;
  writeQueueLimit: number;
  recentPartnerWindowMs: number;
  maxQueueSize: number;
}

interface SessionState {
  id: string;
  seatId: string;
  seatToken: string;
  conn: Connection | null;
  chatId: string | null;
  inQueue: boolean;
  graceTimer: TimerHandle | null;
  idleTimer: TimerHandle | null;
  ban: { id: string; until: number; reason: string } | null;
  /**
   * Chunked history replays kept on the session so each can finish
   * after its chat ends or the socket drops and reconnects. A queue,
   * not a single slot: an unfinished replay of an ended chat must
   * survive a newer chat's replay instead of being replaced by it.
   * Bounded in count and by the replay window, delivered one at a
   * time in order, and dropped once an ended replay expires (see
   * PENDING_REPLAY_TTL_MS), is fully acknowledged, or the seat
   * changes.
   */
  pendingReplays: PendingReplay[];
  lastChat: {
    chatId: string;
    partnerId: string;
    partnerSeatId: string | null;
    endedAt: number;
    acted: "blocked" | "reported" | null;
  } | null;
}

interface ChatState {
  id: string;
  a: string;
  b: string;
  /** Seat ids captured when the chat starts, so later seat changes do not rewrite history. */
  aSeat: string | null;
  bSeat: string | null;
  present: Map<string, boolean>;
  away: Set<string>;
}

interface PendingReplay {
  chatId: string;
  partnerId: string;
  chunks: MessageView[][];
  /** Index of the next chunk to hand to a socket on this chain. */
  nextIndex: number;
  /**
   * Highest chunk index the client confirmed with history_ack.
   * Handing a chunk to a socket only queues it there; it does not
   * prove receipt, so an unacknowledged replay is retained and a
   * reconnect resumes from ackedThrough + 1, never from nextIndex.
   */
  ackedThrough: number;
  /** Highest chunk index handed to any socket; acks beyond it are ignored. */
  sentThrough: number;
  /**
   * Connection each chunk was last handed to, by chunk index.
   * An acknowledgement counts only from that connection: a
   * delayed ack for a chunk received on a previous socket must
   * not confirm the replacement replay's same-index chunk on
   * the new socket before its own messages are stored. The
   * unacknowledged chunk is simply resent, and the client
   * merges by message id.
   */
  sentOnConnIds: (string | null)[];
  /** Every chunk has been handed to a socket; awaiting ack or expiry. */
  handedAll: boolean;
  /** Connection whose delivery chain is running, if any. */
  deliveringConnId: string | null;
  /** The chat has ended; chunks only complete the transcript. */
  ended: boolean;
  /** Drop the retained chunks after this time once ended. */
  expiresAt: number | null;
  /**
   * Timer that drops the retained chunks at expiresAt even if no
   * further replay activity happens on a still-connected socket.
   * Cancelled whenever the replay is released any other way.
   */
  expiryTimer: TimerHandle | null;
}

const PARTNER = { label: "Stranger" } as const;
const HISTORY_LIMIT = 500;
// Send the resumed history in chunks capped by serialized size as
// well as count. Five hundred long or heavily escaped messages can
// exceed the transport's 1 MiB slow-consumer backlog on their own;
// one frame that large would make the next small frame (typing,
// online count) close a client that is reading normally, and
// reconnecting would request the same history again. Chunking
// keeps every frame well under that backlog without dropping the
// older messages from the replay.
const HISTORY_MAX_BYTES = 256 * 1024;
// How long an unfinished replay of an ended chat is retained for
// a reconnect to finish. Long enough to cover a socket drop and
// the reconnect grace, short enough that captured transcripts do
// not sit in memory for sessions that never come back.
const PENDING_REPLAY_TTL_MS = 15 * 60 * 1000;
// Retained replays per session. Each holds at most the 500-message
// replay window; the cap keeps a session that ends chat after chat
// without acknowledging from holding transcripts without bound.
// The oldest ended replay goes first when room is needed.
const MAX_PENDING_REPLAYS = 4;
// A matched frame is small; reserve room for it before committing.
const MATCHED_FRAME_BYTES = 256;
const APPEAL_MAX_LENGTH = 500;
const HOUR_MS = 60 * 60 * 1000;
const BAN_STEPS_MS = [30 * 60 * 1000, 24 * HOUR_MS, 7 * 24 * HOUR_MS];
const BAN_LOOKBACK_MS = 30 * 24 * HOUR_MS;
const SAFETY_WINDOW_MS = 5 * 60 * 1000;
const CODE_FAILURE_LIMIT = 5;
const CODE_FAILURE_WINDOW_MS = 60 * 1000;
const CHALLENGE_TTL_MS = 2 * 60 * 1000;
const POW_COST_WINDOW_MS = 5 * 60 * 1000;
const FRAME_BUCKET_CAPACITY = 300;
const FRAME_REFILL_PER_MS = 0.15;
const MAX_MATCH_SCAN = 100;
const MAX_PAIR_CHECKS = 1000;
const COOLDOWN_MAP_LIMIT = 5000;
const IP_WINDOW_MAP_LIMIT = 5000;
const CODE_LOCK_MAP_LIMIT = 1000;
// When a restriction map is full of live entries, new keys share one of a
// fixed number of overflow buckets instead of evicting an active restriction.
// Sharing can only make a limit stricter for the keys in that bucket; it can
// never forget a lock, cooldown, window, or bot-check penalty early. Reads
// always consult the overflow bucket when a key has no direct entry, even
// after primary capacity frees up, so overflow history is never skipped.
// When a key migrates back to the primary map its overflow copy is older
// than the direct entry and expires first, so it cannot resurrect a limit.
// Migration copies the counters into a fresh object: the promoted entry
// and the overflow bucket never share mutable state afterwards.
const OVERFLOW_BUCKETS = 1024;

function overflowBucket(key: string): number {
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return hash % OVERFLOW_BUCKETS;
}

const REPORT_SNAPSHOT_MESSAGES = 10;

interface PendingWrite {
  chatId: string;
  sessionId: string;
  clientMsgId: string;
  text: string;
  now: number;
  waiters: SessionState[];
}
// No I, O, 0, or 1, so a code is easy to read aloud or type.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function hashCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

function normalizeBackupCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function makeBackupCode(random: ServiceRandom): string {
  let raw = "";
  for (let i = 0; i < 16; i += 1) raw += CODE_ALPHABET[random.int(CODE_ALPHABET.length)];
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

function seatLabel(seatId: string): string {
  return `Stranger ${seatId.replace(/-/g, "").slice(0, 4).toUpperCase()}`;
}

function otherMember(chat: ChatState, sessionId: string): string {
  return chat.a === sessionId ? chat.b : chat.a;
}

function seatForMember(chat: ChatState, sessionId: string): string | null {
  return chat.a === sessionId ? chat.aSeat : chat.bSeat;
}

const REAL_CLOCK: ServiceClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
  setImmediate: (fn) => setImmediate(fn),
  clearImmediate: (handle) => clearImmediate(handle)
};

const REAL_RANDOM: ServiceRandom = {
  bytes: (size) => randomBytes(size),
  int: (max) => randomInt(max)
};

export class ChatService {
  private readonly sessions = new Map<string, SessionState>();
  private readonly chats = new Map<string, ChatState>();
  private readonly connections = new Map<string, ConnectionState>();
  private readonly ipSessionWindows = new Map<string, number[]>();
  private readonly ipSessionWindowOverflow = new Map<number, number[]>();
  private readonly messageLimiter = new AdaptiveLimiter();
  private readonly powFailures = new Map<string, { count: number; last: number }>();
  private readonly powFailureOverflow = new Map<number, { count: number; last: number }>();
  private readonly reportCooldowns = new Map<string, number>();
  private readonly reportCooldownOverflow = new Map<number, number>();
  // Backup-code failure state lives outside SessionState so a short reconnect cannot clear a lock.
  private readonly codeLocks = new Map<string, { failures: number; resetAt: number; last: number }>();
  private readonly codeLockOverflow = new Map<
    number,
    { failures: number; resetAt: number; last: number }
  >();
  private lastIpWindowSweep = 0;
  private lastPowPrune = 0;
  private lastCodeLockPrune = 0;
  private lastReportCooldownPrune = 0;
  private wordListsCache: { key: string; lists: ModerationWordLists } | null = null;
  private queue: string[] = [];
  private readonly pendingWrites: PendingWrite[] = [];
  private readonly pendingWriteKeys = new Map<string, PendingWrite>();
  private writeFlushHandle: ImmediateHandle | null = null;
  private closed = false;
  // Terminal transitions that arrive while match notifications are
  // being delivered. They are applied only after both matched
  // frames, so a partner never sees partner_away before matched,
  // and a refused matched frame can roll the chat back first.
  private deferredTerminal: ConnectionState[] | null = null;
  // Online-count broadcasts coalesce: a send inside one pass can
  // mark a socket terminal, whose withdrawal asks for a fresh
  // count. That request runs as a new pass after the current one,
  // so no client ends on the stale count from the outer pass.
  private broadcastingOnline = false;
  private onlineBroadcastPending = false;
  // One retry timer while a queued session is only temporarily
  // backpressured: its search stays queued and matching retries
  // when capacity returns, instead of the search being discarded
  // silently while the browser still shows "searching".
  private queueRetryTimer: TimerHandle | null = null;
  private readonly clock: ServiceClock;
  private readonly random: ServiceRandom;

  constructor(
    private readonly store: Store,
    private readonly options: ChatServiceOptions
  ) {
    this.clock = options.clock ?? REAL_CLOCK;
    this.random = options.random ?? REAL_RANDOM;
    // One time source for persisted timestamps and the decisions that read
    // them back. Without this, an injected service clock could disagree
    // with the store about when a safety event happened.
    if (options.clock) store.useClock(() => this.clock.now());
  }

  attach(conn: Connection): ConnectionState {
    const state: ConnectionState = {
      id: conn.id,
      conn,
      sessionId: null,
      historyChunks: false,
      credentialDraining: false,
      terminalNoted: false,
      challenge: null,
      challengeDifficulty: 0,
      challengeIssuedAt: 0,
      frameBucket: new TokenBucket(FRAME_BUCKET_CAPACITY, FRAME_REFILL_PER_MS, this.clock.now()),
      closing: false
    };
    this.connections.set(state.id, state);
    return state;
  }

  handleRaw(state: ConnectionState, raw: string): void {
    if (this.closed || state.closing) return;
    if (state.conn.credentialDraining) state.credentialDraining = true;
    // A terminal socket (credential draining, or a close already
    // issued) can still deliver an in-flight frame during the
    // closing handshake. Only the protective writes route, exactly
    // as in the transport adapter; anything else could commit
    // state whose reply can never be queued.
    const terminal = Boolean(
      state.credentialDraining || state.conn.closing
    );
    if (terminal) this.noteConnectionTerminal(state);

    // A socket draining a queued credential is never closed for a
    // flood: the deferred close owns its teardown, and closing now
    // could destroy the credential behind the backlog. Excess frames
    // are simply refused, and the socket is not marked closing, so a
    // protective action can still route once the bucket refills. The
    // retry peek does not consume a token, so a frame inside the
    // budget still goes through the take below exactly as before.
    if (terminal && state.frameBucket.retryAfterMs(this.clock.now()) > 0) return;

    // A flood of tiny frames is dropped before JSON parsing or any database work.
    if (!state.frameBucket.take(this.clock.now())) {
      state.closing = true;
      this.incrementMetricSafely("frame_floods");
      state.conn.send({
        type: "error",
        code: "rate_limited",
        message: "Too many messages. Slow down."
      });
      state.conn.close(4029, "rate_limited");
      return;
    }

    const parsed = parseClientMessage(raw);
    if (!parsed.ok) {
      this.sendError(state, parsed.code, parsed.detail);
      return;
    }

    const message = parsed.message;

    if (
      terminal &&
      message.type !== "report" &&
      message.type !== "block" &&
      message.type !== "leave" &&
      message.type !== "seat_logout_others"
    ) {
      return;
    }

    if (state.sessionId === null) {
      if (message.type !== "hello") {
        this.sendError(state, "not_ready", "Send hello first.");
        return;
      }
      this.handleHello(
        state,
        message.token,
        message.seatToken,
        message.pow,
        message.historyChunks === true
      );
      return;
    }

    const session = this.sessions.get(state.sessionId);
    if (!session || session.conn?.id !== state.id) return;

    if (message.type === "hello") {
      this.sendError(state, "already_hello", "This connection already has a session.");
      return;
    }

    switch (message.type) {
      case "find":
        this.handleFind(session);
        break;
      case "cancel_find":
        this.handleCancelFind(session);
        break;
      case "send":
        this.handleSend(session, message);
        break;
      case "typing":
        this.handleTyping(session, message.on);
        break;
      case "leave":
        this.handleLeave(session);
        break;
      case "block":
        this.handleBlock(session, message);
        break;
      case "report":
        this.handleReport(session, message);
        break;
      case "appeal":
        this.handleAppeal(session, message.text);
        break;
      case "backup_code_create":
        this.handleBackupCodeCreate(session);
        break;
      case "backup_redeem":
        this.handleBackupRedeem(session, message.code);
        break;
      case "friend_request":
        this.handleFriendRequest(session, message.chatId);
        break;
      case "friend_respond":
        this.handleFriendRespond(session, message.seatId, message.accept);
        break;
      case "friend_remove":
        this.handleFriendRemove(session, message.seatId);
        break;
      case "friend_restore":
        this.handleFriendRestore(session, message.seatId);
        break;
      case "friend_invite":
        this.handleFriendInvite(session, message.seatId);
        break;
      case "friend_invite_respond":
        this.handleFriendInviteRespond(session, message.seatId, message.accept);
        break;
      case "seat_logout_others":
        this.handleLogoutOtherDevices(session);
        break;
      case "history_ack":
        this.handleHistoryAck(session, state.id, message.chatId, message.chunk);
        break;
      case "ping":
        this.send(session, { type: "pong", t: message.t });
        break;
    }
  }

  /**
   * Withdraw presence for a socket that has become terminal while
   * still attached: a credential drain can last minutes, and a
   * closing handshake can stall, so the partner and friends must
   * not keep seeing this session as present until detach. The
   * reconnect grace timer still starts at detach, when the socket
   * is actually gone. Runs once per connection.
   */
  noteConnectionTerminal(state: ConnectionState): void {
    if (state.terminalNoted) return;
    if (this.deferredTerminal) {
      if (!this.deferredTerminal.includes(state)) {
        this.deferredTerminal.push(state);
      }
      return;
    }
    state.terminalNoted = true;
    if (state.conn.credentialDraining) state.credentialDraining = true;
    if (state.sessionId === null) return;
    const session = this.sessions.get(state.sessionId);
    if (!session || session.conn?.id !== state.id) return;

    if (session.inQueue) {
      session.inQueue = false;
      this.removeFromQueue(session.id);
    }
    if (session.chatId) {
      const chat = this.chats.get(session.chatId);
      if (chat && chat.present.get(session.id) === true) {
        chat.present.set(session.id, false);
        if (!chat.away.has(session.id)) {
          chat.away.add(session.id);
          const partner = this.sessions.get(otherMember(chat, session.id));
          if (partner?.conn && !this.isConnectionTerminal(partner)) {
            this.send(partner, {
              type: "partner_away",
              graceMs: this.options.graceMs,
              // Presence only: the socket has not detached, so the
              // grace timer has not started and this notice must
              // not start a client's countdown.
              graceStarted: false
            });
          }
        }
      }
    }
    this.notifyFriendsOfSeat(session.seatId);
    this.broadcastOnline();
  }

  detach(state: ConnectionState): void {
    if (this.closed) return;

    const sessionId = state.sessionId;
    state.sessionId = null;
    this.connections.delete(state.id);
    if (sessionId === null) return;

    const session = this.sessions.get(sessionId);
    if (!session || session.conn?.id !== state.id) return;

    session.conn = null;
    this.store.touchSession(session.id);
    this.notifyFriendsOfSeat(session.seatId);

    if (session.inQueue) {
      session.inQueue = false;
      this.removeFromQueue(session.id);
    }

    if (session.chatId) {
      const chat = this.chats.get(session.chatId);
      if (chat) {
        // Presence may already have been withdrawn when the socket
        // became terminal, with an early away notice then. The
        // reconnect grace starts here, at actual detach, so the
        // notice goes out again here: a client counting the grace
        // from an away notice can trust this one as its start,
        // instead of the early notice overstating the time left.
        const wasPresent = chat.present.get(session.id) === true;
        chat.present.set(session.id, false);
        const newlyAway = !chat.away.has(session.id);
        chat.away.add(session.id);

        if (wasPresent || !newlyAway) {
          const partner = this.sessions.get(otherMember(chat, session.id));
          if (partner?.conn && !this.isConnectionTerminal(partner)) {
            this.send(partner, {
              type: "partner_away",
              graceMs: this.options.graceMs,
              graceStarted: true
            });
          }
        }

        this.clearGraceTimer(session);
        session.graceTimer = this.clock.setTimeout(() => {
          session.graceTimer = null;
          this.expireDisconnect(chat.id, session.id);
        }, this.options.graceMs);
        session.graceTimer.unref?.();
      }
    }

    this.scheduleIdleEviction(session);
    this.broadcastOnline();
  }

  getOnlineCount(): number {
    let count = 0;
    for (const session of this.sessions.values()) {
      // A terminal socket cannot receive anything; counting it as
      // online would promise a presence that is already gone.
      if (session.conn && !this.isConnectionTerminal(session)) count += 1;
    }
    return count;
  }

  /** Sessions with a live socket. Retention cleanup must never delete these rows. */
  getConnectedSessionIds(): string[] {
    const ids: string[] = [];
    for (const session of this.sessions.values()) {
      if (session.conn) ids.push(session.id);
    }
    return ids;
  }

  shutdown(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.queueRetryTimer) {
      this.clock.clearTimeout(this.queueRetryTimer);
      this.queueRetryTimer = null;
    }
    for (const session of this.sessions.values()) {
      this.clearPendingReplays(session);
    }
    // Write any queued messages before the sockets go away.
    this.flushWrites();

    for (const session of this.sessions.values()) {
      this.clearGraceTimer(session);
      this.clearIdleTimer(session);
      session.conn = null;
      session.chatId = null;
      session.inQueue = false;
    }
    for (const chat of this.chats.values()) {
      this.store.endChat(chat.id, "server_shutdown");
    }

    this.chats.clear();
    this.queue = [];
    this.connections.clear();
  }

  private removeFromQueue(sessionId: string): void {
    this.queue = this.queue.filter((id) => id !== sessionId);
  }

  private powCostForIp(ip: string, now: number): number {
    const bucket = overflowBucket(ip);
    const entry = this.powFailures.get(ip) ?? this.powFailureOverflow.get(bucket);
    if (!entry) return 0;
    if (now - entry.last > POW_COST_WINDOW_MS) {
      this.powFailures.delete(ip);
      if (this.powFailureOverflow.get(bucket) === entry) {
        this.powFailureOverflow.delete(bucket);
      }
      return 0;
    }
    return Math.min(3, Math.floor(entry.count / 2));
  }

  /** Drop expired penalties only. A live penalty is never evicted for room. */
  private prunePowFailures(now: number): void {
    if (this.powFailures.size < COOLDOWN_MAP_LIMIT) return;
    // At most one full scan per second; overflow retries must not rescan
    // the whole primary map on every request while it stays full.
    if (now - this.lastPowPrune < 1000) return;
    this.lastPowPrune = now;
    for (const [ip, entry] of this.powFailures) {
      if (now - entry.last > POW_COST_WINDOW_MS) this.powFailures.delete(ip);
    }
  }

  private notePowFailure(ip: string, now: number): void {
    this.prunePowFailures(now);
    const direct = this.powFailures.get(ip);
    const bucket = overflowBucket(ip);
    const entry = direct ?? this.powFailureOverflow.get(bucket);
    // A failure after a quiet window starts a fresh count instead of restoring the old penalty.
    const fresh = entry && now - entry.last <= POW_COST_WINDOW_MS ? entry : undefined;
    if (direct && !fresh) this.powFailures.delete(ip);
    const count = (fresh?.count ?? 0) + 1;
    if (direct || this.powFailures.size < COOLDOWN_MAP_LIMIT) {
      // Delete first so updating an entry also refreshes its insertion order.
      this.powFailures.delete(ip);
      this.powFailures.set(ip, { count, last: now });
    } else {
      this.powFailureOverflow.set(bucket, { count, last: now });
    }
    // One metric row per failure burst, not one per wrong answer.
    if (count === 1) this.incrementMetricSafely("bot_check_failed", 1, now);
  }

  private allowNewSessionFromIp(ip: string, now = this.clock.now()): boolean {
    const windowStart = now - this.options.perIpSessionWindowMs;
    // Evict expired windows for other IPs at most once a minute, not on every attempt.
    // Live windows are never dropped to make room for a new address.
    if (this.ipSessionWindows.size > 500 && now - this.lastIpWindowSweep >= 60_000) {
      this.lastIpWindowSweep = now;
      for (const [key, times] of this.ipSessionWindows) {
        const live = times.filter((at) => at > windowStart);
        if (live.length === 0) this.ipSessionWindows.delete(key);
        else this.ipSessionWindows.set(key, live);
      }
      for (const [bucket, times] of this.ipSessionWindowOverflow) {
        const live = times.filter((at) => at > windowStart);
        if (live.length === 0) this.ipSessionWindowOverflow.delete(bucket);
        else this.ipSessionWindowOverflow.set(bucket, live);
      }
    }
    const direct = this.ipSessionWindows.get(ip);
    const bucket = overflowBucket(ip);
    // Read overflow history even when primary capacity has freed up; only
    // the storage choice depends on whether the primary map is still full.
    const useOverflow = !direct && this.ipSessionWindows.size >= IP_WINDOW_MAP_LIMIT;
    const recent = (direct ?? this.ipSessionWindowOverflow.get(bucket) ?? []).filter(
      (at) => at > windowStart
    );
    const store = (): void => {
      if (useOverflow) {
        this.ipSessionWindowOverflow.set(bucket, recent);
      } else {
        // Delete first so updating an entry also refreshes its insertion order.
        this.ipSessionWindows.delete(ip);
        this.ipSessionWindows.set(ip, recent);
      }
    };
    if (recent.length >= this.options.perIpSessionLimit) {
      store();
      return false;
    }
    recent.push(now);
    store();
    return true;
  }

  private handleHello(
    state: ConnectionState,
    token: string | undefined,
    seatToken: string | undefined,
    pow: string | undefined,
    historyChunks: boolean
  ): void {
    state.historyChunks = historyChunks;
    let sessionId: string;
    let tokenOut = "";

    const existing = token ? this.store.findSessionByToken(token) : undefined;
    if (existing) {
      sessionId = existing.id;
      tokenOut = token!;
    } else {
      // Bot check: a new session must answer the challenge before the server creates a seat.
      // Each wrong answer raises the cost for that IP for a few minutes.
      const baseDifficulty = this.options.botCheckDifficulty;
      if (baseDifficulty > 0) {
        const now = this.clock.now();
        const challenge = state.challenge;
        const fresh = now - state.challengeIssuedAt <= CHALLENGE_TTL_MS;
        const valid =
          Boolean(challenge) &&
          fresh &&
          typeof pow === "string" &&
          verifyBotCheck(challenge!, pow, state.challengeDifficulty);
        if (!valid) {
          if (challenge) this.notePowFailure(state.conn.ip, now);
          const cost = this.powCostForIp(state.conn.ip, now);
          const next = this.random.bytes(18).toString("base64url");
          const difficulty = Math.min(6, Math.max(1, baseDifficulty) + cost);
          state.challenge = next;
          state.challengeDifficulty = difficulty;
          state.challengeIssuedAt = now;
          state.conn.send({ type: "challenge", challenge: next, difficulty });
          return;
        }
        state.challenge = null;
        state.challengeIssuedAt = 0;
        this.powFailures.delete(state.conn.ip);
      }
      if (!this.allowNewSessionFromIp(state.conn.ip)) {
        this.sendError(state, "rate_limited", "Too many new sessions from this network. Wait a minute and try again.");
        // On a credential-draining socket the adapter defers this
        // close, keeping its code, until the backlog empties.
        state.conn.close(4029, "rate_limited");
        return;
      }
      const created = this.store.createSession();
      sessionId = created.session.id;
      tokenOut = created.token;
      this.incrementMetricSafely("sessions");
    }

    // The seat is the browser's long-lived identity. A new seat keeps no friends or backup code.
    let seat = seatToken ? this.store.findSeatByToken(seatToken) : undefined;
    let seatTokenOut = seatToken ?? "";
    const existingSeatId = existing ? (this.store.getSession(existing.id)?.seatId ?? null) : null;
    if (!seat && existingSeatId) {
      // A reconnect without local storage still stays on the session's seat.
      const sessionSeat = this.store.getSeat(existingSeatId);
      if (sessionSeat) {
        seat = sessionSeat;
        seatTokenOut = this.store.addSeatToken(sessionSeat.id);
      }
    }
    if (!seat) {
      const createdSeat = this.store.createSeat();
      seat = createdSeat.seat;
      seatTokenOut = createdSeat.token;
    }

    const session = this.sessions.get(sessionId) ?? this.ensureSession(sessionId, seat.id);
    if (session.seatId !== seat.id) {
      // The client restored a seat from a backup code, or its browser storage was cleared.
      session.seatId = seat.id;
      session.lastChat = null;
      // Retained replays belong to the old seat's chats.
      this.clearPendingReplays(session);
    }
    this.store.setSessionSeat(session.id, seat.id, seatTokenOut);

    // A second socket for the same session takes over. The old socket can no longer act.
    if (session.conn && session.conn.id !== state.conn.id) {
      const oldConn = session.conn;
      const oldState = this.connections.get(oldConn.id);
      if (oldState) oldState.sessionId = null;
      // A credential-draining old socket can no longer act (its
      // session is detached above, and the adapter refuses its
      // frames). The adapter defers this close until its backlog
      // empties but keeps the 4001 code, so the replaced browser
      // does not reconnect and undo the takeover.
      oldConn.close(4001, "session_resumed");
    }

    this.clearGraceTimer(session);
    this.clearIdleTimer(session);

    // A new socket always starts outside the search queue.
    if (session.inQueue) {
      session.inQueue = false;
      this.removeFromQueue(session.id);
    }

    state.sessionId = session.id;
    session.conn = state.conn;
    session.seatToken = seatTokenOut;
    this.store.touchSession(session.id);
    this.store.touchSeat(seat.id);

    const ban = this.store.getActiveBan(seat.id);
    session.ban = ban ? { id: ban.id, until: ban.expiresAt, reason: ban.reason } : null;

    let activeChat: ChatState | undefined;
    if (session.chatId) {
      activeChat = this.chats.get(session.chatId);
      if (!activeChat) session.chatId = null;
    }
    // A paused seat cannot stay in a chat, even if the pause started while it was offline.
    if (session.ban && activeChat) {
      this.endChat(activeChat, "left", session.id, "you_left", false);
      activeChat = undefined;
    }

    this.send(session, {
      type: "ready",
      protocol: PROTOCOL_VERSION,
      token: tokenOut,
      sessionId: session.id,
      seatToken: seatTokenOut,
      activeChat: Boolean(activeChat),
      ...(session.ban ? { bannedUntil: session.ban.until } : {})
    });
    this.broadcastOnline();
    this.sendFriends(session);
    this.notifyFriendsOfSeat(session.seatId);

    // Retained replays of ended chats finish first, as archive-only
    // chunks, so a reconnect after the partner left (or after the
    // recipient reported or blocked) still delivers the rest of the
    // transcript instead of losing it with the chat. A retained
    // replay of the still-active chat is superseded by the fresh
    // resume below, which replays from the start on this socket;
    // ended replays queued ahead of it are kept, not replaced.
    // Unacknowledged chunks are sent again from the last chunk the
    // client confirmed: a chunk queued on the previous socket may
    // never have arrived, and the client merges by message id.
    this.pruneExpiredReplays(session);
    for (const pending of session.pendingReplays) {
      if (activeChat && pending.chatId === activeChat.id) {
        this.clearReplayExpiry(pending);
      }
    }
    session.pendingReplays = session.pendingReplays.filter(
      (pending) => !activeChat || pending.chatId !== activeChat.id
    );
    for (const pending of session.pendingReplays) {
      if (!pending.ended) {
        pending.ended = true;
        pending.expiresAt = this.clock.now() + PENDING_REPLAY_TTL_MS;
      }
      this.scheduleReplayExpiry(session, pending);
      pending.deliveringConnId = null;
      pending.handedAll = false;
      pending.nextIndex = pending.ackedThrough + 1;
    }
    if (historyChunks) this.deliverNextReplay(session);
    if (activeChat) {
      this.resumeChat(session, activeChat, historyChunks);
    }
  }

  private resumeChat(
    session: SessionState,
    chat: ChatState,
    historyChunks: boolean
  ): void {
    const partnerId = otherMember(chat, session.id);
    const partner = this.sessions.get(partnerId);

    // A socket that turned terminal during hello (its ready frame
    // queued behind a backlog) is not back: keep it marked away so
    // the partner is not told otherwise, and let the reconnect
    // that follows do the real resume.
    if (!this.isConnectionTerminal(session)) {
      chat.present.set(session.id, true);
      if (chat.away.delete(session.id) && partner?.conn) {
        this.send(partner, { type: "partner_back" });
      }
    }

    const all = this.store
      .getMessages(chat.id, HISTORY_LIMIT)
      .map((record) => this.toMessageView(record, session.id));
    // Oldest first, in chunks that each fit the byte budget; a
    // single oversized message still goes in its own chunk. Every
    // message in the replay window is sent, so capping the frame
    // size no longer drops the older history from the protocol.
    // A client that did not declare historyChunks in hello keeps
    // the original single-frame contract instead: it replaces its
    // history on each resumed frame, so chunking would leave it
    // showing only the last chunk.
    const chunks: MessageView[][] = [];
    if (!historyChunks) {
      chunks.push(all);
    } else {
      let chunk: MessageView[] = [];
      let bytes = 0;
      for (const view of all) {
        const size = Buffer.byteLength(JSON.stringify(view)) + 1;
        if (chunk.length > 0 && bytes + size > HISTORY_MAX_BYTES) {
          chunks.push(chunk);
          chunk = [];
          bytes = 0;
        }
        chunk.push(view);
        bytes += size;
      }
      chunks.push(chunk);
    }

    if (chunks.length <= 1 && (!historyChunks || (chunks[0]?.length ?? 0) === 0)) {
      // Single-frame replay for clients that never declared
      // historyChunks (and an empty history, where there is nothing
      // to lose): nothing is retained, exactly as before.
      this.send(session, {
        type: "resumed",
        chatId: chat.id,
        partnerPresent:
          chat.present.get(partnerId) === true &&
          Boolean(partner?.conn) &&
          Boolean(partner && !this.isConnectionTerminal(partner)),
        messages: chunks[0] ?? [],
        moreHistory: false,
        chunk: 0,
        continuation: false
      });
      return;
    }
    // A chunked client's replay is retained until every chunk is
    // acknowledged, single-chunk included: queueing the final chunk
    // on a socket that then drops must not discard the only copy
    // the client has not confirmed. It queues behind any ended
    // replay still finishing, instead of replacing it.
    const pending: PendingReplay = {
      chatId: chat.id,
      partnerId,
      chunks,
      nextIndex: 0,
      ackedThrough: -1,
      sentThrough: -1,
      sentOnConnIds: chunks.map(() => null),
      handedAll: false,
      deliveringConnId: null,
      ended: false,
      expiresAt: null,
      expiryTimer: null
    };
    this.enqueueReplay(session, pending);
    this.deliverNextReplay(session);
  }

  /** Queue a replay behind any retained ones, bounded in count. */
  private enqueueReplay(session: SessionState, pending: PendingReplay): void {
    this.pruneExpiredReplays(session);
    // A fresh replay of the same chat supersedes its retained one.
    for (const retained of session.pendingReplays) {
      if (retained.chatId === pending.chatId) {
        this.clearReplayExpiry(retained);
      }
    }
    session.pendingReplays = session.pendingReplays.filter(
      (retained) => retained.chatId !== pending.chatId
    );
    while (session.pendingReplays.length >= MAX_PENDING_REPLAYS) {
      const oldestEnded = session.pendingReplays.findIndex(
        (retained) => retained.ended && retained.deliveringConnId === null
      );
      const drop =
        oldestEnded >= 0
          ? oldestEnded
          : session.pendingReplays.findIndex((retained) => retained.ended);
      if (drop < 0) break;
      const [evicted] = session.pendingReplays.splice(drop, 1);
      if (evicted) this.clearReplayExpiry(evicted);
    }
    session.pendingReplays.push(pending);
  }

  private pruneExpiredReplays(session: SessionState): void {
    const now = this.clock.now();
    for (const pending of session.pendingReplays) {
      if (pending.expiresAt !== null && now > pending.expiresAt) {
        this.clearReplayExpiry(pending);
      }
    }
    session.pendingReplays = session.pendingReplays.filter(
      (pending) => pending.expiresAt === null || now <= pending.expiresAt
    );
  }

  private removeReplay(session: SessionState, pending: PendingReplay): void {
    this.clearReplayExpiry(pending);
    session.pendingReplays = session.pendingReplays.filter(
      (retained) => retained !== pending
    );
  }

  /** Drop every retained replay, cancelling their expiry timers. */
  private clearPendingReplays(session: SessionState): void {
    for (const pending of session.pendingReplays) {
      this.clearReplayExpiry(pending);
    }
    session.pendingReplays = [];
  }

  private clearReplayExpiry(pending: PendingReplay): void {
    if (pending.expiryTimer) {
      this.clock.clearTimeout(pending.expiryTimer);
      pending.expiryTimer = null;
    }
  }

  /**
   * Drop an ended replay at its expiry deadline even when nothing
   * else touches it: pruning on hello, enqueue, or delivery alone
   * would let an idle connected session retain an expired
   * transcript for the whole connection, past the stated window.
   */
  private scheduleReplayExpiry(
    session: SessionState,
    pending: PendingReplay
  ): void {
    this.clearReplayExpiry(pending);
    if (pending.expiresAt === null) return;
    // Pruning keeps a replay while now <= expiresAt, so fire just
    // past the deadline.
    const delay = Math.max(0, pending.expiresAt - this.clock.now() + 1);
    const timer = this.clock.setTimeout(() => {
      pending.expiryTimer = null;
      if (!session.pendingReplays.includes(pending)) return;
      if (pending.expiresAt === null) return;
      if (this.clock.now() <= pending.expiresAt) {
        // The wall clock stepped backward after this timer was
        // armed, so the deadline is still ahead. Rearm for the
        // remaining time instead of leaving an attached, idle
        // session holding the ended transcript past its deadline:
        // idle eviction skips connected sessions, and pruning
        // otherwise needs hello, enqueue, or delivery activity.
        this.scheduleReplayExpiry(session, pending);
        return;
      }
      this.removeReplay(session, pending);
      this.deliverNextReplay(session);
    }, delay);
    timer.unref?.();
    pending.expiryTimer = timer;
  }

  /**
   * Fold a live message into a queued replay of its chat whose
   * first chunk has not been handed to a socket yet, instead of
   * delivering it live ahead of that replay. The replay can be
   * queued behind an older ended replay still sending, or waiting
   * for backlog capacity; a freshly loaded client has no chat
   * installed until the first resumed frame, so a live frame in
   * that window would be discarded there, and the captured
   * snapshot does not contain the message either. Appending it to
   * the replay keeps it in the transcript in order, including if
   * the chat then ends and the replay finishes as ended chunks.
   * Returns false when no such queued replay exists and the
   * message should deliver live as usual.
   */
  private appendToQueuedReplay(
    session: SessionState,
    chatId: string,
    view: MessageView
  ): boolean {
    const pending = session.pendingReplays.find(
      (retained) =>
        retained.chatId === chatId &&
        !retained.ended &&
        !retained.handedAll &&
        retained.nextIndex === 0 &&
        retained.ackedThrough < 0
    );
    if (!pending) return false;
    if (
      pending.chunks.some((chunk) =>
        chunk.some((message) => message.id === view.id)
      )
    ) {
      return true;
    }
    const size = Buffer.byteLength(JSON.stringify(view)) + 1;
    let last = pending.chunks[pending.chunks.length - 1];
    if (!last) {
      last = [];
      pending.chunks.push(last);
      pending.sentOnConnIds.push(null);
    }
    const lastBytes = last.reduce(
      (total, message) =>
        total + Buffer.byteLength(JSON.stringify(message)) + 1,
      0
    );
    if (last.length > 0 && lastBytes + size > HISTORY_MAX_BYTES) {
      pending.chunks.push([view]);
      pending.sentOnConnIds.push(null);
    } else {
      last.push(view);
    }
    // Keep the replay window: a partner who keeps sending while
    // the replay waits pushes the oldest captured messages out,
    // exactly as a fresh resume would window them.
    let total = pending.chunks.reduce(
      (count, chunk) => count + chunk.length,
      0
    );
    while (total > HISTORY_LIMIT) {
      const first = pending.chunks[0];
      if (!first || first.length === 0) {
        pending.chunks.shift();
        pending.sentOnConnIds.shift();
        if (pending.sentThrough >= 0) pending.sentThrough -= 1;
        continue;
      }
      first.shift();
      total -= 1;
      if (first.length === 0 && pending.chunks.length > 1) {
        pending.chunks.shift();
        pending.sentOnConnIds.shift();
        if (pending.sentThrough >= 0) pending.sentThrough -= 1;
      }
    }
    return true;
  }

  /**
   * Record a client's confirmation that a replay chunk arrived and
   * was merged. Only chunks already handed to a socket can be
   * acknowledged, only for a replay this session still retains,
   * and only from the connection that chunk was last handed to:
   * an acknowledgement delayed past a reconnect must not confirm
   * the replacement replay's same-index chunk, whose messages
   * may not be stored yet. Acknowledging the final chunk
   * releases the retained transcript.
   */
  private handleHistoryAck(
    session: SessionState,
    connId: string,
    chatId: string,
    chunk: number
  ): void {
    const pending = session.pendingReplays.find(
      (retained) => retained.chatId === chatId
    );
    if (!pending) return;
    if (chunk > pending.sentThrough || chunk >= pending.chunks.length) return;
    if (pending.sentOnConnIds[chunk] !== connId) return;
    if (chunk > pending.ackedThrough) pending.ackedThrough = chunk;
    if (pending.ackedThrough >= pending.chunks.length - 1) {
      this.removeReplay(session, pending);
    }
  }

  /**
   * Start delivering the first retained replay that still has
   * unhanded chunks, unless a chain is already running on this
   * socket. Replays deliver one at a time, in queue order, so an
   * ended chat's archive chunks finish before a newer chat's
   * replay starts instead of interleaving with it.
   */
  private deliverNextReplay(session: SessionState): void {
    if (!session.conn) return;
    if (
      session.pendingReplays.some(
        (pending) => pending.deliveringConnId === session.conn?.id
      )
    ) {
      return;
    }
    this.pruneExpiredReplays(session);
    const state = this.connections.get(session.conn.id);
    const pending = session.pendingReplays.find(
      (retained) =>
        !retained.handedAll && (!retained.ended || state?.historyChunks)
    );
    if (pending) this.deliverReplay(session, pending);
  }

  /**
   * Deliver the remaining chunks of a captured replay on the
   * session's current socket. The replay belongs to the session,
   * not the socket or the chat's lifetime: the partner leaving,
   * or the recipient leaving, blocking, or reporting, marks it
   * ended but does not discard it, because the first chunk
   * already replaced the client's transcript and the missing
   * messages (which may be evidence for a report) would otherwise
   * be lost for good. Ended chunks carry `ended: true` so the
   * client archives them without reopening the chat. If the
   * socket drops or is taken over mid-replay, the unacknowledged
   * chunks stay on the session and the next hello that declares
   * historyChunks resends them from the last acknowledged chunk; a
   * still-active chat instead replays fresh from the start on the
   * new socket. Handing every chunk to a socket does not release
   * the replay: only the client's history_ack for the final chunk
   * (or expiry, once ended) does, because a queued chunk can still
   * be lost with its socket.
   */
  private deliverReplay(session: SessionState, pending: PendingReplay): void {
    const connId = session.conn?.id;
    if (!connId) return;
    const partnerPresent = (): boolean => {
      if (pending.ended) return false;
      const chat = this.chats.get(pending.chatId);
      const partner = this.sessions.get(pending.partnerId);
      return Boolean(
        chat &&
          chat.present.get(pending.partnerId) === true &&
          partner?.conn &&
          !this.isConnectionTerminal(partner)
      );
    };
    pending.deliveringConnId = connId;
    const stopChain = (): void => {
      if (pending.deliveringConnId === connId) {
        pending.deliveringConnId = null;
      }
    };
    const sendChunk = (waits: number): void => {
      if (this.closed) {
        stopChain();
        return;
      }
      // The replay was released or cancelled (fully acknowledged,
      // seat changed, superseded): a scheduled chunk must not send
      // history the session no longer retains, even on the same
      // socket that was delivering it.
      if (!session.pendingReplays.includes(pending)) {
        stopChain();
        return;
      }
      // A reconnect or takeover owns the session now: keep the
      // unacknowledged chunks for its hello instead of sending them
      // to a socket that is no longer the session's.
      if (session.conn?.id !== connId) {
        stopChain();
        return;
      }
      if (
        pending.expiresAt !== null &&
        this.clock.now() > pending.expiresAt
      ) {
        stopChain();
        this.removeReplay(session, pending);
        this.deliverNextReplay(session);
        return;
      }
      const index = pending.nextIndex;
      const messages = pending.chunks[index];
      if (!messages) {
        stopChain();
        pending.handedAll = true;
        this.deliverNextReplay(session);
        return;
      }
      // Pace chunks behind a backlog instead of queueing the whole
      // history at once and tripping the slow-consumer close on a
      // client that is reading. Bounded: a socket that never
      // drains is closed by the transport guard, and the retained
      // chunks finish on the reconnect that follows.
      const frameBytes = Buffer.byteLength(JSON.stringify(messages)) + 256;
      if (
        session.conn?.canQueue &&
        !session.conn.canQueue(frameBytes) &&
        waits < 120
      ) {
        const timer = this.clock.setTimeout(() => sendChunk(waits + 1), 250);
        timer.unref?.();
        return;
      }
      const sent = this.send(session, {
        type: "resumed",
        chatId: pending.chatId,
        partnerPresent: partnerPresent(),
        messages,
        moreHistory: index < pending.chunks.length - 1,
        chunk: index,
        continuation: index > 0,
        ...(pending.ended ? { ended: true } : {})
      });
      if (!sent) {
        // Keep this chunk for the next hello; sending it now would
        // only trip the slow-consumer close.
        stopChain();
        return;
      }
      // Queued on the socket is not received: sentThrough only
      // bounds which acks are believable. Retention ends at the
      // final history_ack, not here.
      if (index > pending.sentThrough) pending.sentThrough = index;
      pending.sentOnConnIds[index] = connId;
      pending.nextIndex = index + 1;
      if (pending.nextIndex >= pending.chunks.length) {
        pending.handedAll = true;
        stopChain();
        this.deliverNextReplay(session);
        return;
      }
      const timer = this.clock.setTimeout(() => sendChunk(0), 10);
      timer.unref?.();
    };
    sendChunk(0);
  }

  /**
   * Mark a still-delivering replay as belonging to an ended chat.
   * It keeps delivering (or finishes on the next hello) as
   * archive-only chunks; ending the chat must not discard the
   * part of the transcript the recipient has not received yet.
   */
  private markReplayEnded(session: SessionState, chatId: string): void {
    const pending = session.pendingReplays.find(
      (retained) => retained.chatId === chatId
    );
    if (!pending || pending.ended) return;
    pending.ended = true;
    pending.expiresAt = this.clock.now() + PENDING_REPLAY_TTL_MS;
    this.scheduleReplayExpiry(session, pending);
  }

  /** Live setting: matching is paused while this returns true. */
  isQueuePaused(): boolean {
    const value = this.store.getSettings().queue_paused;
    if (value === undefined) return false;
    return !["false", "0", "off", "no"].includes(value.trim().toLowerCase());
  }

  /** Empty the waiting queue when an admin pauses matching. */
  pauseQueue(): void {
    const waiting = [...this.queue];
    this.queue = [];
    for (const id of waiting) {
      const session = this.sessions.get(id);
      if (!session) continue;
      session.inQueue = false;
      this.send(session, { type: "idle" });
    }
  }

  private handleFind(session: SessionState): void {
    if (this.isBanned(session)) {
      this.sendErrorToSession(session, "banned", "Your seat is paused. You can send an appeal from the idle screen.");
      return;
    }
    if (this.isQueuePaused()) {
      this.sendErrorToSession(session, "queue_paused", "Matching is paused right now. Try again soon.");
      return;
    }
    const now = this.clock.now();
    // A seat with its own entry is judged by that entry alone; the shared
    // overflow bucket only applies to seats that had to be stored there.
    const cooldownUntil =
      this.reportCooldowns.get(session.seatId) ??
      this.reportCooldownOverflow.get(overflowBucket(session.seatId)) ??
      0;
    if (cooldownUntil > 0) {
      if (now < cooldownUntil) {
        const wait = Math.max(1, Math.ceil((cooldownUntil - now) / 1000));
        this.sendErrorToSession(
          session,
          "rate_limited",
          `Take a short pause before you search again. Try in ${wait} second${wait === 1 ? "" : "s"}.`
        );
        return;
      }
      this.reportCooldowns.delete(session.seatId);
    }

    if (session.chatId && this.chats.has(session.chatId)) {
      this.sendErrorToSession(session, "already_in_chat", "You are already in a chat. End it before you search again.");
      return;
    }
    session.chatId = null;

    if (!session.inQueue) {
      if (this.queue.length >= this.options.maxQueueSize) {
        this.sendErrorToSession(
          session,
          "server_busy",
          "The waiting queue is full. Try again in a moment."
        );
        return;
      }
      session.inQueue = true;
      this.queue.push(session.id);
    }

    this.send(session, { type: "searching" });
    this.tryMatch();
  }

  private handleCancelFind(session: SessionState): void {
    if (session.inQueue) {
      session.inQueue = false;
      this.removeFromQueue(session.id);
    }
    this.send(session, { type: "idle" });
  }

  /**
   * Pair the oldest waiting people first. Two seats that blocked each other or
   * are the same seat never pair. A pair that shared a recent chat is skipped
   * while another partner is waiting, so people meet someone new first.
   */
  /**
   * True when the session's socket is terminal: draining a queued
   * credential before its deferred close, or already closing. No
   * reply can be queued on it, so the session cannot receive a
   * matched frame and must not be given a new chat, by matching
   * or by invitation, and must not be shown as present. The live
   * transport flags are read as well as the cached state, because
   * a queued session that sends nothing more must still drop out,
   * and a drain that has just finished closing must not become
   * eligible again during the closing handshake.
   */
  private isConnectionTerminal(session: SessionState): boolean {
    if (!session.conn) return false;
    if (session.conn.credentialDraining || session.conn.closing) return true;
    const state = this.connections.get(session.conn.id);
    return Boolean(state?.credentialDraining || state?.closing);
  }

  /**
   * True when the session can actually receive a matched frame:
   * not terminal, and its transport backlog has room for the
   * frame. Checking before the chat is committed keeps a peer
   * that first becomes terminal on the match notification itself
   * from consuming the healthy side's queue place or invitation.
   */
  private canReceiveMatch(session: SessionState): boolean {
    if (!session.conn || this.isConnectionTerminal(session)) return false;
    return session.conn.canQueue?.(MATCHED_FRAME_BYTES) ?? true;
  }

  /**
   * True when the socket is open and nonterminal but its backlog
   * has no room for a matched frame right now. That is temporary:
   * the search stays queued and matching retries after the backlog
   * drains, instead of the entry being discarded with no notice
   * while the browser still shows "searching" for ever.
   */
  private isMatchBackpressured(session: SessionState): boolean {
    return (
      Boolean(session.conn) &&
      !this.isConnectionTerminal(session) &&
      session.conn!.canQueue?.(MATCHED_FRAME_BYTES) === false
    );
  }

  private scheduleQueueRetry(): void {
    if (this.closed || this.queueRetryTimer) return;
    if (this.queue.length < 2) return;
    const waiting = this.queue.some((id) => {
      const session = this.sessions.get(id);
      return Boolean(session && this.isMatchBackpressured(session));
    });
    if (!waiting) return;
    // Bounded by the transport: a backlog that never drains is
    // closed by the slow-consumer guard, which makes the session
    // terminal and drops it from the queue on the next pass.
    const timer = this.clock.setTimeout(() => {
      this.queueRetryTimer = null;
      if (!this.closed) this.tryMatch();
    }, 250);
    timer.unref?.();
    this.queueRetryTimer = timer;
  }

  private tryMatch(): void {
    this.queue = this.queue.filter((id) => {
      const session = this.sessions.get(id);
      // Terminal or otherwise ineligible sessions leave the queue.
      // A merely backpressured session stays: see
      // isMatchBackpressured. It is skipped for pairing below
      // until capacity returns.
      const valid =
        Boolean(session) &&
        session!.inQueue &&
        Boolean(session!.conn) &&
        !this.isConnectionTerminal(session!) &&
        (!session!.chatId || !this.chats.has(session!.chatId));
      if (!valid) {
        if (session) session.inQueue = false;
      }
      return valid;
    });

    const now = this.clock.now();
    const recentSince = now - this.options.recentPartnerWindowMs;

    for (;;) {
      const eligible = this.queue.filter((id) => {
        const session = this.sessions.get(id);
        return Boolean(session && this.canReceiveMatch(session));
      });
      if (eligible.length < 2) break;

      let pair: [number, number] | null = null;
      const seatOf = (id: string): string | null => this.sessions.get(id)?.seatId ?? null;
      const scan = Math.min(eligible.length, MAX_MATCH_SCAN);

      // Pass 0 skips recent partners. Pass 1 allows them so the queue never stalls.
      // Each pass gets its own pair-check budget, and same-seat pairs cost nothing.
      for (let pass = 0; pass < 2 && !pair; pass += 1) {
        let checks = 0;
        for (let i = 0; i < scan && !pair; i += 1) {
          const aId = eligible[i]!;
          const aSeat = seatOf(aId);
          for (let j = i + 1; j < eligible.length; j += 1) {
            const bId = eligible[j]!;
            const bSeat = seatOf(bId);
            if (!aSeat || !bSeat || aSeat === bSeat) continue;
            if (checks >= MAX_PAIR_CHECKS) break;
            checks += 1;
            if (this.store.isBlockedEither(aId, bId)) continue;
            if (
              pass === 0 &&
              this.options.recentPartnerWindowMs > 0 &&
              this.store.hasRecentChatBetweenSeats(aSeat, bSeat, recentSince)
            ) {
              continue;
            }
            pair = [i, j];
            break;
          }
        }
      }
      if (!pair) break;

      const aId = eligible[pair[0]]!;
      const bId = eligible[pair[1]]!;
      // Queue places, oldest first, for restoring a healthy side
      // whose matched frame is refused after all. Backpressured
      // entries keep their places in between.
      const firstIndex = this.queue.indexOf(aId);
      const secondIndex = this.queue.indexOf(bId);
      this.removeFromQueue(aId);
      this.removeFromQueue(bId);

      const a = this.sessions.get(aId);
      const b = this.sessions.get(bId);
      if (!a || !b || !a.conn || !b.conn) {
        // Put each valid person back at their old place, oldest first.
        const keepA = Boolean(a?.conn && a.inQueue);
        const keepB = Boolean(b?.conn && b.inQueue);
        if (a && !keepA) a.inQueue = false;
        if (b && !keepB) b.inQueue = false;
        if (keepA && keepB) {
          this.queue.splice(Math.min(firstIndex, this.queue.length), 0, a!.id);
          this.queue.splice(Math.min(secondIndex, this.queue.length), 0, b!.id);
        } else if (keepA) {
          this.queue.splice(Math.min(firstIndex, this.queue.length), 0, a!.id);
        } else if (keepB) {
          this.queue.splice(Math.max(0, Math.min(secondIndex - 1, this.queue.length)), 0, b!.id);
        }
        continue;
      }

      a.inQueue = false;
      b.inQueue = false;

      this.startChat(a, b, (healthy, chatId) => {
        // A matched frame was refused after all: the healthy side
        // goes back to its old queue place, oldest first, instead
        // of losing it to a chat that never started. The searching
        // frame names the rolled-back chat so the client clears
        // exactly that chat before showing the searching view.
        const places: Array<[SessionState, number]> = [
          [a, firstIndex],
          [b, secondIndex]
        ];
        for (const [member, index] of places) {
          if (!healthy.includes(member)) continue;
          member.inQueue = true;
          this.queue.splice(Math.min(index, this.queue.length), 0, member.id);
          this.send(member, { type: "searching", recoveredChatId: chatId });
        }
      });
    }

    this.scheduleQueueRetry();
  }

  private startChat(
    a: SessionState,
    b: SessionState,
    recover?: (healthy: SessionState[], chatId: string) => void
  ): ChatState | null {
    for (const member of [a, b]) {
      if (member.inQueue) {
        member.inQueue = false;
        this.removeFromQueue(member.id);
      }
    }

    const previousLastChat = new Map([
      [a.id, a.lastChat],
      [b.id, b.lastChat]
    ]);
    const now = this.clock.now();
    const record = this.store.createChat(a.id, b.id, a.seatId, b.seatId, now);
    const chat: ChatState = {
      id: record.id,
      a: a.id,
      b: b.id,
      aSeat: record.aSeat,
      bSeat: record.bSeat,
      present: new Map([
        [a.id, true],
        [b.id, true]
      ]),
      away: new Set()
    };
    this.chats.set(chat.id, chat);
    a.chatId = chat.id;
    b.chatId = chat.id;
    a.lastChat = null;
    b.lastChat = null;
    this.clearIdleTimer(a);
    this.clearIdleTimer(b);

    // Deliver both matched frames before applying any terminal
    // transition they trigger: partner_away must never reach a
    // client before its own matched frame resets presence.
    const outerDeferred = this.deferredTerminal;
    const deferred: ConnectionState[] = outerDeferred ?? [];
    this.deferredTerminal = deferred;
    let sentA = false;
    let sentB = false;
    try {
      sentA = this.send(a, { type: "matched", chatId: chat.id, role: "a", partner: PARTNER });
      sentB = this.send(b, { type: "matched", chatId: chat.id, role: "b", partner: PARTNER });
    } finally {
      this.deferredTerminal = outerDeferred;
    }

    if (!sentA || !sentB) {
      // A transport refused a matched frame despite the capacity
      // check. Roll the chat back before the deferred terminal
      // notes run, tell whoever did get matched that the partner
      // left, and let the caller restore the healthy side's queue
      // place or invitation.
      this.chats.delete(chat.id);
      this.store.endChat(chat.id, "match_delivery_failed");
      const healthy: SessionState[] = [];
      for (const [member, sent] of [
        [a, sentA],
        [b, sentB]
      ] as Array<[SessionState, boolean]>) {
        if (member.chatId === chat.id) member.chatId = null;
        member.lastChat = previousLastChat.get(member.id) ?? null;
        if (sent) healthy.push(member);
      }
      for (const member of healthy) {
        this.send(member, { type: "partner_left", reason: "left" });
      }
      recover?.(healthy, chat.id);
      if (!outerDeferred) {
        for (const state of deferred) this.noteConnectionTerminal(state);
      }
      return null;
    }

    if (!outerDeferred) {
      for (const state of deferred) this.noteConnectionTerminal(state);
    }
    return chat;
  }

  private handleSend(session: SessionState, message: Extract<ClientMessage, { type: "send" }>): void {
    // Retries are checked before the ban, chat state, and rate limits, so a lost ack can always be recovered.
    const existing = this.store.findMessageByClientId(session.id, message.clientMsgId);
    if (existing) {
      const chat = this.chats.get(existing.chatId);
      const partnerId = chat ? otherMember(chat, session.id) : null;
      const partner = partnerId ? this.sessions.get(partnerId) : undefined;
      const delivered = Boolean(
        chat &&
          partnerId &&
          partner &&
          chat.present.get(partnerId) === true &&
          !this.isConnectionTerminal(partner)
      );

      this.send(session, {
        type: "ack",
        clientMsgId: message.clientMsgId,
        messageId: existing.id,
        seq: existing.seq,
        createdAt: existing.createdAt,
        duplicate: true,
        delivered
      });
      return;
    }

    // A retry of a blocked message replays the same reply without adding another strike.
    const blocked = this.store.findBlockedMessage(session.id, message.clientMsgId);
    if (blocked) {
      this.sendErrorToSession(session, "blocked_content", blocked.message, message.clientMsgId);
      return;
    }

    if (this.isBanned(session)) {
      this.sendErrorToSession(
        session,
        "banned",
        "Your seat is paused. You can send an appeal from the idle screen.",
        message.clientMsgId
      );
      return;
    }

    const chat = session.chatId ? this.chats.get(session.chatId) : undefined;
    if (!chat) {
      this.sendErrorToSession(session, "not_in_chat", "You are not in a chat.", message.clientMsgId);
      return;
    }

    const text = message.text.replace(/\r\n/g, "\n").trim();
    if (text.length === 0) {
      this.sendErrorToSession(session, "empty_message", "Write something first.", message.clientMsgId);
      return;
    }
    if (Array.from(text).length > this.options.maxMessageLength) {
      this.sendErrorToSession(
        session,
        "message_too_long",
        `Keep each message to ${this.options.maxMessageLength} characters or fewer.`,
        message.clientMsgId
      );
      return;
    }

    if (this.checkContent(session, text, message.clientMsgId)) return;

    const key = `${session.id}:${message.clientMsgId}`;
    const pending = this.pendingWriteKeys.get(key);
    if (pending) {
      if (!pending.waiters.includes(session)) pending.waiters.push(session);
      return;
    }

    const now = this.clock.now();
    const limit = this.messageLimiter.take(`seat:${session.seatId}`, this.effectiveRateLimit(), now);
    if (!limit.allowed) {
      // Count the first hit only, so a flood does not add database work.
      if (limit.heat === 1) this.incrementMetricSafely("rate_limited", 1, now);
      const wait = Math.max(1, Math.ceil(limit.retryAfterMs / 1000));
      this.sendErrorToSession(
        session,
        "rate_limited",
        `You are sending messages too fast. Wait ${wait} second${wait === 1 ? "" : "s"} and try again.`,
        message.clientMsgId
      );
      return;
    }

    // Backpressure: a full queue flushes now before it takes another message.
    if (this.pendingWrites.length >= this.options.writeQueueLimit) this.flushWrites();

    const entry: PendingWrite = {
      chatId: chat.id,
      sessionId: session.id,
      clientMsgId: message.clientMsgId,
      text,
      now,
      waiters: [session]
    };
    this.pendingWrites.push(entry);
    this.pendingWriteKeys.set(key, entry);
    this.scheduleWriteFlush();
  }

  private scheduleWriteFlush(): void {
    if (this.writeFlushHandle) return;
    this.writeFlushHandle = this.clock.setImmediate(() => {
      this.writeFlushHandle = null;
      this.flushWrites();
    });
  }

  /**
   * Write all queued messages in one SQLite transaction, then send acks and
   * partner deliveries. A sender retry with the same clientMsgId stays safe.
   */
  private flushWrites(): void {
    if (this.writeFlushHandle) {
      this.clock.clearImmediate(this.writeFlushHandle);
      this.writeFlushHandle = null;
    }
    if (this.pendingWrites.length === 0) return;

    const batch = this.pendingWrites.splice(0, this.pendingWrites.length);
    for (const entry of batch) this.pendingWriteKeys.delete(`${entry.sessionId}:${entry.clientMsgId}`);

    let results: Array<{ message: MessageRecord; duplicate: boolean }>;
    try {
      results = this.store.insertMessagesBatch(
        batch.map((entry) => ({
          chatId: entry.chatId,
          senderSession: entry.sessionId,
          clientMsgId: entry.clientMsgId,
          body: entry.text,
          now: entry.now
        }))
      );
    } catch {
      // The store did not save this batch. Tell senders to retry with the same id.
      for (const entry of batch) {
        for (const waiter of entry.waiters) {
          this.sendErrorToSession(
            waiter,
            "server_busy",
            "The server is busy. Try again in a moment.",
            entry.clientMsgId
          );
        }
      }
      return;
    }

    this.incrementMetricSafely("write_batches");
    let fresh = 0;
    for (let i = 0; i < batch.length; i += 1) {
      const entry = batch[i]!;
      const result = results[i]!;
      const saved = result.message;
      const duplicate = result.duplicate;
      if (!duplicate) fresh += 1;

      const chat = this.chats.get(entry.chatId);
      const partnerId = chat ? otherMember(chat, entry.sessionId) : null;
      const partner = partnerId ? this.sessions.get(partnerId) : undefined;
      const partnerPresent = Boolean(
        chat && partner && chat.present.get(partner.id) === true && partner.conn
      );

      // Send to the partner first and report what the socket actually
      // accepted. A slow-consumer close must not leave delivered: true
      // behind for a message that was only stored, not sent live.
      let delivered = false;
      if (!duplicate && partner) {
        const view: MessageView = {
          id: saved.id,
          seq: saved.seq,
          text: saved.body,
          from: "them",
          createdAt: saved.createdAt
        };
        // A queued replay of this chat that has not started yet
        // carries the message in its transcript; delivering it
        // live first would put it ahead of the resumed frame the
        // client needs to install the chat. Queueing it also
        // preserves it if that socket has since dropped or turned
        // terminal and the chat ends before the replay starts,
        // but only a present partner counts as delivered.
        if (this.appendToQueuedReplay(partner, entry.chatId, view)) {
          delivered =
            partnerPresent && !this.isConnectionTerminal(partner);
        } else if (partnerPresent) {
          delivered = this.send(partner, { type: "message", message: view });
        }
        // The sender can likewise have a queued replay of this
        // chat (a protocol client may send before its resumed
        // frame arrives); its snapshot must gain the message too.
        const sender = this.sessions.get(entry.sessionId);
        if (sender) {
          this.appendToQueuedReplay(sender, entry.chatId, {
            ...view,
            from: "you",
            clientMsgId: entry.clientMsgId
          });
        }
      }

      entry.waiters.forEach((waiter, index) => {
        this.send(waiter, {
          type: "ack",
          clientMsgId: entry.clientMsgId,
          messageId: saved.id,
          seq: saved.seq,
          createdAt: saved.createdAt,
          duplicate: duplicate || index > 0,
          // A duplicate retry sends nothing new; keep reporting presence.
          delivered: duplicate ? partnerPresent : delivered
        });
      });
    }
    if (fresh > 0) this.incrementMetricSafely("messages", fresh);
  }

  /** Metrics must never break message delivery after a committed batch. */
  private incrementMetricSafely(name: string, amount = 1, now = this.clock.now()): void {
    try {
      this.store.incrementMetric(name, amount, now);
    } catch {
      // Counters are best effort; the chat itself already committed.
    }
  }

  /** Returns true when the message was blocked (and reports the reason to the sender). */
  private checkContent(session: SessionState, text: string, clientMsgId: string): boolean {
    const stored = this.store.getSettings();
    const settings = this.moderationSettings(stored);
    if (!settings.enabled) return false;

    const hit = moderateText(text, this.activeWordLists(stored.moderation_words));
    if (!hit) return false;

    const now = this.clock.now();

    if (hit.tier === 1) {
      this.rejectContent(
        session,
        clientMsgId,
        "For everyone's safety, phone numbers, email addresses, links, and social handles stay out of chat. Your message was not sent.",
        now
      );
      return true;
    }

    this.store.addStrike(session.id, session.seatId, hit.tier, hit.category, now);
    const since = now - settings.strikeWindowHours * HOUR_MS;
    const strikes = this.store.countStrikesSince(session.seatId, since);

    if (hit.tier === 3 || strikes >= settings.strikeLimit) {
      const ban = this.createSeatBan(session, hit.category, now);
      this.rejectContent(
        session,
        clientMsgId,
        `That message broke a safety rule and was not sent. Your seat is paused until ${new Date(ban.expiresAt).toISOString()}.`,
        now
      );
      this.pauseSeat(
        session.seatId,
        ban,
        "Your seat is paused after breaking a safety rule. You can send an appeal from the idle screen."
      );
      return true;
    }

    this.rejectContent(
      session,
      clientMsgId,
      `That message breaks our kindness rule and was not sent. Warning ${strikes} of ${settings.strikeLimit}. Repeated breaks can pause your seat.`,
      now
    );
    return true;
  }

  private rejectContent(session: SessionState, clientMsgId: string, message: string, now: number): void {
    this.store.insertBlockedMessage(session.id, clientMsgId, message, now);
    this.incrementMetricSafely("blocked_messages", 1, now);
    this.sendErrorToSession(session, "blocked_content", message, clientMsgId);
  }

  /** Live speed controls from the settings table, falling back to env defaults. */
  private effectiveRateLimit(): { max: number; windowMs: number } {
    const stored = this.store.getSettings();
    const max = Number(stored.rate_limit_max);
    const windowMs = Number(stored.rate_limit_window_ms);
    return {
      max: Number.isInteger(max) && max >= 1 && max <= 1000 ? max : this.options.rateLimitMax,
      windowMs:
        Number.isInteger(windowMs) && windowMs >= 1000 && windowMs <= 600_000
          ? windowMs
          : this.options.rateLimitWindowMs
    };
  }

  private effectiveAutoPause(): { reports: number; windowHours: number } {
    const stored = this.store.getSettings();
    const reports = Number(stored.auto_pause_reports);
    const hours = Number(stored.auto_pause_window_hours);
    return {
      reports:
        stored.auto_pause_reports !== undefined && Number.isInteger(reports) && reports >= 0 && reports <= 20
          ? reports
          : this.options.autoPauseReports,
      windowHours:
        Number.isInteger(hours) && hours >= 1 && hours <= 168 ? hours : this.options.autoPauseWindowHours
    };
  }

  /** Custom rules saved from the admin page. Empty when the admin list is unset. */
  getAdminWordLists(): ModerationWordLists {
    return this.adminWordLists(this.store.getSettings().moderation_words);
  }

  private adminWordLists(stored: string | undefined): ModerationWordLists {
    if (!stored) return { severe: [], abuse: [] };
    try {
      const value: unknown = JSON.parse(stored);
      const parsed = validateWordLists(value);
      if (parsed.ok) return parsed.lists;
      // A list saved before collapsed single-character rules were
      // rejected can hold one (for example "kkk"). Drop only those
      // rules and keep the rest of the operator's list live, instead
      // of discarding every saved rule over one bad entry. The admin
      // overview shows the salvaged list, so the removal is visible.
      if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        const data = value as { severe?: unknown; abuse?: unknown };
        const withoutCollapsed = (input: unknown): unknown =>
          Array.isArray(input)
            ? input.filter(
                (item) => typeof item !== "string" || !isCollapsedWordRule(item)
              )
            : input;
        const salvaged = validateWordLists({
          severe: withoutCollapsed(data.severe),
          abuse: withoutCollapsed(data.abuse)
        });
        if (salvaged.ok) return salvaged.lists;
      }
      return { severe: [], abuse: [] };
    } catch {
      return { severe: [], abuse: [] };
    }
  }

  /** Rules from the startup file plus live admin edits. Cached until the admin list changes. */
  private activeWordLists(storedAdminWords: string | undefined): ModerationWordLists {
    const key = storedAdminWords ?? "";
    if (this.wordListsCache?.key === key) return this.wordListsCache.lists;
    const lists = mergeWordLists(
      this.options.moderationWords ?? { severe: [], abuse: [] },
      this.adminWordLists(storedAdminWords)
    );
    this.wordListsCache = { key, lists };
    return lists;
  }

  /** Last few messages of a chat, labelled by side for the moderator. */
  private buildReportSnapshot(chatId: string, reporterSessionId: string): ReportSnapshotEntry[] {
    return this.store.getMessages(chatId, REPORT_SNAPSHOT_MESSAGES).map((message) => ({
      seq: message.seq,
      from: message.senderSession === reporterSessionId ? "reporter" : "reported",
      text: message.body
    }));
  }

  private moderationSettings(stored: Record<string, string> = this.store.getSettings()): ModerationSettings {
    const base = this.options.moderation;

    const enabledValue = stored.moderation_enabled;
    const enabled =
      enabledValue === undefined ? base.enabled : !["false", "0", "off", "no"].includes(enabledValue.trim().toLowerCase());

    const limit = Number(stored.strike_limit);
    const hours = Number(stored.strike_window_hours);

    return {
      enabled,
      strikeLimit: Number.isInteger(limit) && limit >= 1 && limit <= 20 ? limit : base.strikeLimit,
      strikeWindowHours: Number.isInteger(hours) && hours >= 1 && hours <= 720 ? hours : base.strikeWindowHours
    };
  }

  private createSeatBan(
    session: SessionState,
    reason: string,
    now: number
  ): { id: string; sessionId: string; reason: string; createdAt: number; expiresAt: number } {
    const priorBans = this.store.countBansSince(session.seatId, now - BAN_LOOKBACK_MS);
    const duration = BAN_STEPS_MS[Math.min(priorBans, BAN_STEPS_MS.length - 1)]!;
    const ban = this.store.createBan(session.id, session.seatId, reason, now + duration, now);
    this.incrementMetricSafely("bans", 1, now);
    return ban;
  }

  /**
   * Apply a pause to every live tab of a seat: cache the ban, leave the queue,
   * end any active chat, and tell each connected tab it is paused.
   */
  private pauseSeat(
    seatId: string,
    ban: { id: string; expiresAt: number; reason: string },
    message: string,
    announceOnly?: SessionState
  ): void {
    this.flushWrites();
    for (const session of this.sessions.values()) {
      if (session.seatId !== seatId) continue;
      session.ban = { id: ban.id, until: ban.expiresAt, reason: ban.reason };
      if (session.inQueue) {
        session.inQueue = false;
        this.removeFromQueue(session.id);
      }
      const chat = session.chatId ? this.chats.get(session.chatId) : undefined;
      if (chat) this.endChat(chat, "left", session.id, "you_left", false);
      if (session.conn && (!announceOnly || session === announceOnly)) {
        this.send(session, { type: "banned", until: ban.expiresAt, reason: ban.reason, message });
      }
    }
  }

  private banSession(session: SessionState, reason: string, now: number): number {
    const ban = this.createSeatBan(session, reason, now);
    this.pauseSeat(
      session.seatId,
      ban,
      "Your seat is paused after breaking a safety rule. You can send an appeal from the idle screen."
    );
    return ban.expiresAt;
  }

  private isBanned(session: SessionState, now = this.clock.now()): boolean {
    // Read the stored pause on every check, so every tab and an admin lift are seen at once.
    const active = this.store.getActiveBan(session.seatId, now);
    if (!active) {
      session.ban = null;
      return false;
    }
    session.ban = { id: active.id, until: active.expiresAt, reason: active.reason };
    return true;
  }

  /** Tell paused sockets on a seat when an admin lifts their pause. */
  notifySeatUnbanned(seatId: string): void {
    for (const session of this.sessions.values()) {
      if (!session.conn || session.seatId !== seatId) continue;
      if (this.store.getActiveBan(seatId)) continue;
      session.ban = null;
      this.send(session, { type: "unbanned" });
    }
  }

  getLiveStats(): { online: number; waiting: number; activeChats: number } {
    return { online: this.getOnlineCount(), waiting: this.queue.length, activeChats: this.chats.size };
  }

  private handleTyping(session: SessionState, on: boolean): void {
    const chat = session.chatId ? this.chats.get(session.chatId) : undefined;
    if (!chat) return;

    const partner = this.sessions.get(otherMember(chat, session.id));
    if (partner?.conn && chat.present.get(partner.id) === true) {
      this.send(partner, { type: "typing", on });
    }
  }

  /** Auto rule: pause a seat after reports from enough different seats inside the window. */
  private maybeAutoPause(partnerSessionId: string, partnerSeatId: string): void {
    const { reports, windowHours } = this.effectiveAutoPause();
    if (reports <= 0) return;
    const now = this.clock.now();
    if (this.store.getActiveBan(partnerSeatId, now)) return;
    const count = this.store.countReportsAgainstSeatSince(partnerSeatId, now - windowHours * HOUR_MS);
    if (count < reports) return;

    const target = this.sessions.get(partnerSessionId);
    let until: number;
    if (target) {
      until = this.banSession(target, "auto_reports", now);
    } else {
      const priorBans = this.store.countBansSince(partnerSeatId, now - BAN_LOOKBACK_MS);
      const duration = BAN_STEPS_MS[Math.min(priorBans, BAN_STEPS_MS.length - 1)]!;
      const ban = this.store.createBan(partnerSessionId, partnerSeatId, "auto_reports", now + duration, now);
      this.incrementMetricSafely("bans", 1, now);
      until = ban.expiresAt;
      this.pauseSeat(
        partnerSeatId,
        ban,
        "This seat is paused after several reports. You can send an appeal from the idle screen."
      );
    }
    this.store.addAudit("system", "auto_pause", {
      seatId: partnerSeatId,
      reports: count,
      windowHours,
      until
    });
  }

  private handleLeave(session: SessionState): void {
    const chat = session.chatId ? this.chats.get(session.chatId) : undefined;
    if (!chat) {
      this.sendErrorToSession(session, "not_in_chat", "You are not in a chat.");
      return;
    }

    // A message queued just before leave must be written and delivered while the chat is still open.
    this.flushWrites();
    this.endChat(chat, "left", session.id);
  }

  private handleBlock(session: SessionState, message: Extract<ClientMessage, { type: "block" }>): void {
    const target = this.resolveSafetyTarget(session, message.chatId);
    if (!target) return;

    if (target.acted) {
      this.send(session, { type: "left", reason: target.acted });
      return;
    }

    this.flushWrites();
    this.store.addSeatBlock(session.seatId, target.partnerSeatId);
    this.store.addBlock(session.id, target.partnerId);
    this.store.deleteFriendInvitesBetween(session.seatId, target.partnerSeatId);
    this.sendFriendsToSeat(session.seatId);
    this.sendFriendsToSeat(target.partnerSeatId);
    if (target.chat) {
      this.endChat(target.chat, "left", session.id, "blocked");
      return;
    }
    if (session.lastChat && session.lastChat.chatId === target.chatId) {
      session.lastChat.acted = "blocked";
    }
    this.markReplayEnded(session, target.chatId);
    this.send(session, { type: "left", reason: "blocked" });
  }

  private handleReport(
    session: SessionState,
    message: Extract<ClientMessage, { type: "report" }>
  ): void {
    const target = this.resolveSafetyTarget(session, message.chatId);
    if (!target) return;

    if (target.acted) {
      this.send(session, { type: "left", reason: target.acted });
      return;
    }

    // A message queued just before report must be written and delivered while the chat is still open.
    this.flushWrites();
    const snapshot =
      message.includeSnapshot && this.options.reportSnapshotEnabled
        ? this.buildReportSnapshot(target.chatId, session.id)
        : null;
    this.store.addReportWithBlock(
      {
        chatId: target.chatId,
        reporterSession: session.id,
        reportedSession: target.partnerId,
        reporterSeat: session.seatId,
        reportedSeat: target.partnerSeatId,
        category: message.category,
        note: message.note.replace(/\r\n/g, "\n").trim(),
        snapshot
      },
      session.id,
      target.partnerId
    );
    this.incrementMetricSafely("reports");
    this.store.deleteFriendInvitesBetween(session.seatId, target.partnerSeatId);
    this.sendFriendsToSeat(session.seatId);
    this.sendFriendsToSeat(target.partnerSeatId);
    if (this.options.reportCooldownMs > 0) {
      const now = this.clock.now();
      if (
        this.reportCooldowns.size >= COOLDOWN_MAP_LIMIT &&
        now - this.lastReportCooldownPrune >= 1000
      ) {
        this.lastReportCooldownPrune = now;
        for (const [seatId, until] of this.reportCooldowns) {
          if (until <= now) this.reportCooldowns.delete(seatId);
        }
      }
      const until = now + this.options.reportCooldownMs;
      if (
        this.reportCooldowns.has(session.seatId) ||
        this.reportCooldowns.size < COOLDOWN_MAP_LIMIT
      ) {
        this.reportCooldowns.delete(session.seatId);
        this.reportCooldowns.set(session.seatId, until);
      } else {
        // Full of live cooldowns: share an overflow bucket, never evict one.
        const bucket = overflowBucket(session.seatId);
        const existing = this.reportCooldownOverflow.get(bucket) ?? 0;
        this.reportCooldownOverflow.set(bucket, Math.max(existing, until));
      }
    }
    if (target.chat) {
      this.endChat(target.chat, "left", session.id, "reported");
      this.maybeAutoPause(target.partnerId, target.partnerSeatId);
      return;
    }
    if (session.lastChat && session.lastChat.chatId === target.chatId) {
      session.lastChat.acted = "reported";
    }
    this.markReplayEnded(session, target.chatId);
    this.send(session, { type: "left", reason: "reported" });
    this.maybeAutoPause(target.partnerId, target.partnerSeatId);
  }

  /**
   * Find the chat a report or block refers to. The client sends the chat id it
   * is showing, so an old dialog can never act on a newer chat. A chat that
   * just ended stays available for a short safety window.
   */
  private resolveSafetyTarget(
    session: SessionState,
    chatId: string
  ): {
    chatId: string;
    partnerId: string;
    partnerSeatId: string;
    chat: ChatState | undefined;
    acted: "blocked" | "reported" | null;
  } | null {
    const partnerSeatIdFor = (partnerSessionId: string): string | null =>
      this.sessions.get(partnerSessionId)?.seatId ?? this.store.getSession(partnerSessionId)?.seatId ?? null;

    const active = session.chatId ? this.chats.get(session.chatId) : undefined;
    if (active) {
      if (active.id === chatId) {
        const partnerId = otherMember(active, session.id);
        const partnerSeatId = seatForMember(active, partnerId) ?? partnerSeatIdFor(partnerId);
        if (!partnerSeatId) {
          this.sendErrorToSession(session, "friend_error", "That person is no longer available.");
          return null;
        }
        return {
          chatId: active.id,
          partnerId,
          partnerSeatId,
          chat: active,
          acted: null
        };
      }
      this.sendErrorToSession(session, "stale_chat", "That chat has already ended.");
      return null;
    }

    const last = session.lastChat;
    if (last) {
      if (last.chatId !== chatId) {
        this.sendErrorToSession(session, "stale_chat", "That chat is no longer open.");
        return null;
      }
      if (this.clock.now() - last.endedAt > SAFETY_WINDOW_MS) {
        session.lastChat = null;
        this.sendErrorToSession(session, "stale_chat", "That chat ended too long ago to report or block from it.");
        return null;
      }
      const partnerSeatId = last.partnerSeatId ?? partnerSeatIdFor(last.partnerId);
      if (!partnerSeatId) {
        this.sendErrorToSession(session, "friend_error", "That person is no longer available.");
        return null;
      }
      return {
        chatId: last.chatId,
        partnerId: last.partnerId,
        partnerSeatId,
        chat: undefined,
        acted: last.acted
      };
    }

    this.sendErrorToSession(session, "not_in_chat", "You are not in a chat.");
    return null;
  }

  // --- Comfort: backup code and friends -------------------------------------

  private handleBackupCodeCreate(session: SessionState): void {
    const code = makeBackupCode(this.random);
    const previousHash = this.store.getBackupCodeHash(session.seatId);
    this.store.setBackupCode(session.seatId, hashCode(normalizeBackupCode(code)));
    if (!this.send(session, { type: "backup_code", code })) {
      // The only copy of the new code never reached the user (for example a
      // slow-consumer close). Restore the old code instead of revoking it
      // for a replacement nobody saw.
      if (previousHash) this.store.setBackupCode(session.seatId, previousHash);
      else this.store.deleteBackupCode(session.seatId);
    }
  }

  /** Drop expired locks only. An active lock is never evicted for room. */
  private pruneCodeLocks(now: number): void {
    if (this.codeLocks.size < CODE_LOCK_MAP_LIMIT && this.codeLockOverflow.size === 0) return;
    if (now - this.lastCodeLockPrune < 1000) return;
    this.lastCodeLockPrune = now;
    for (const [sessionId, entry] of this.codeLocks) {
      if ((entry.resetAt > 0 && now >= entry.resetAt) || now - entry.last > CODE_FAILURE_WINDOW_MS * 2) {
        this.codeLocks.delete(sessionId);
      }
    }
    // Shared overflow locks are only ever expired here, never cleared by
    // one session's success (see handleBackupRedeem).
    for (const [bucket, entry] of this.codeLockOverflow) {
      if ((entry.resetAt > 0 && now >= entry.resetAt) || now - entry.last > CODE_FAILURE_WINDOW_MS * 2) {
        this.codeLockOverflow.delete(bucket);
      }
    }
  }

  private handleBackupRedeem(session: SessionState, input: string): void {
    const now = this.clock.now();
    this.pruneCodeLocks(now);
    const bucket = overflowBucket(session.id);
    const stored =
      this.codeLocks.get(session.id) ?? this.codeLockOverflow.get(bucket);
    // Work on local copies of the counters, never on the stored object:
    // an overflow entry is shared with every other session in its
    // bucket, so mutating it in place would let this session's failures
    // lock those sessions too, even after this session is promoted to
    // its own primary entry below.
    let failures = stored?.failures ?? 0;
    let resetAt = stored?.resetAt ?? 0;
    // Only clear the failure count when a lock was set and has now expired.
    if (resetAt > 0 && now >= resetAt) {
      failures = 0;
      resetAt = 0;
    }
    if (failures >= CODE_FAILURE_LIMIT && now < resetAt) {
      this.sendErrorToSession(session, "bad_code", "Too many tries. Wait a minute and try again.");
      return;
    }

    const normalized = normalizeBackupCode(input);
    const seat = normalized.length === 16 ? this.store.findSeatByBackupCodeHash(hashCode(normalized)) : undefined;
    if (!seat) {
      failures += 1;
      if (failures >= CODE_FAILURE_LIMIT) {
        resetAt = now + CODE_FAILURE_WINDOW_MS;
      }
      // Store a fresh object in whichever map takes this session. When
      // primary space has freed up, the promoted entry is a copy of the
      // overflow counters, so later failures through either entry no
      // longer move the other; the overflow snapshot stays as it was
      // for the sessions still sharing that bucket.
      const entry = { failures, resetAt, last: now };
      this.pruneCodeLocks(now);
      if (this.codeLocks.has(session.id) || this.codeLocks.size < CODE_LOCK_MAP_LIMIT) {
        this.codeLocks.delete(session.id);
        this.codeLocks.set(session.id, entry);
      } else {
        this.codeLockOverflow.set(bucket, entry);
      }
      this.sendErrorToSession(session, "bad_code", "That backup code was not found. Check it and try again.");
      return;
    }

    // Changing seat clears retained replays, which belong to the old
    // seat. If the still-active chat's replay has chunks that have not
    // been handed to this socket yet, clearing it would strand the
    // partial transcript the client already replaced its history with,
    // while the chat stays open and no replacement replay starts.
    // Reject before touching credentials or the lock counters, so the
    // user can retry once the history finishes loading. A replay whose
    // chunks are all queued on the socket is fine: they arrive ahead of
    // seat_restored. Ended replays keep the old behaviour, and so does
    // recovering the seat this session is already on.
    if (
      session.seatId !== seat.id &&
      session.chatId &&
      session.pendingReplays.some(
        (pending) =>
          pending.chatId === session.chatId &&
          !pending.ended &&
          pending.nextIndex < pending.chunks.length
      )
    ) {
      this.sendErrorToSession(
        session,
        "bad_code",
        "Wait for this chat's history to finish loading, then try your backup code again."
      );
      return;
    }

    // Clear only this session's direct entry. A shared overflow lock may
    // also hold other sessions' failures; deleting it on this success
    // would hand them fresh attempts before expiry. It stays until its
    // reset time and is expired by pruneCodeLocks.
    this.codeLocks.delete(session.id);
    const oldSeatId = session.seatId;
    const changedSeat = oldSeatId !== seat.id;
    // Recovering the seat this tab is already on keeps its token, so other tabs
    // on the same browser stay bound to the same credential.
    let seatToken = session.seatToken;
    if (changedSeat || !seatToken) {
      seatToken = this.store.addSeatToken(seat.id);
      session.seatToken = seatToken;
    }
    session.seatId = seat.id;
    if (changedSeat) {
      session.lastChat = null;
      // Scheduled replay chunks check queue membership, so clearing
      // the queue also stops a chain already waiting to send.
      this.clearPendingReplays(session);
    }
    this.store.setSessionSeat(session.id, seat.id, seatToken);
    this.store.touchSeat(seat.id);

    const activeBan = this.store.getActiveBan(seat.id, now);
    session.ban = activeBan
      ? { id: activeBan.id, until: activeBan.expiresAt, reason: activeBan.reason }
      : null;
    this.send(session, {
      type: "seat_restored",
      seatToken,
      ...(activeBan ? { bannedUntil: activeBan.expiresAt } : {})
    });
    if (changedSeat) {
      this.notifyFriendsOfSeat(oldSeatId);
      // A restored seat may already be paused. Apply that pause to this tab now.
      if (activeBan) {
        this.pauseSeat(
          seat.id,
          activeBan,
          "Your seat is paused after breaking a safety rule. You can send an appeal from the idle screen.",
          session
        );
      }
    }
    this.notifyFriendsOfSeat(seat.id);
  }

  private handleFriendRequest(session: SessionState, chatId: string): void {
    const target = this.resolveSafetyTarget(session, chatId);
    if (!target) return;
    if (target.acted) {
      this.sendErrorToSession(session, "friend_error", "You blocked or reported this person.");
      return;
    }

    const partnerSeatId = target.partnerSeatId;
    if (partnerSeatId === session.seatId) {
      this.sendErrorToSession(session, "friend_error", "You cannot add this person.");
      return;
    }
    if (this.store.areFriends(session.seatId, partnerSeatId)) {
      this.sendErrorToSession(session, "friend_error", "You are already friends with this person.");
      return;
    }

    // If they already asked us, accept instead of keeping two open requests.
    if (this.store.hasFriendRequest(partnerSeatId, session.seatId)) {
      this.store.addFriendship(session.seatId, partnerSeatId);
      this.store.deleteFriendRequestsBetween(session.seatId, partnerSeatId);
    } else {
      this.store.addFriendRequest(session.seatId, partnerSeatId);
    }

    this.sendFriends(session);
    this.notifyFriendsOfSeat(session.seatId);
    this.notifyFriendsOfSeat(partnerSeatId);
  }

  private handleFriendRespond(session: SessionState, fromSeatId: string, accept: boolean): void {
    if (!this.store.hasFriendRequest(fromSeatId, session.seatId)) {
      this.sendErrorToSession(session, "friend_error", "That request is no longer open.");
      return;
    }

    if (accept) {
      this.store.addFriendship(fromSeatId, session.seatId);
    }
    this.store.deleteFriendRequest(fromSeatId, session.seatId);
    this.sendFriendsToSeat(session.seatId);
    this.sendFriendsToSeat(fromSeatId);
  }

  private handleFriendRemove(session: SessionState, seatId: string): void {
    const wasFriend = this.store.areFriends(session.seatId, seatId);
    this.store.removeFriendship(session.seatId, seatId);
    this.store.deleteFriendRequestsBetween(session.seatId, seatId);
    this.store.deleteFriendInvitesBetween(session.seatId, seatId);
    if (wasFriend) this.store.recordFriendRemoval(session.seatId, seatId);
    this.sendFriendsToSeat(session.seatId);
    this.sendFriendsToSeat(seatId);
  }

  private handleFriendRestore(session: SessionState, seatId: string): void {
    if (seatId === session.seatId) return;
    if (this.store.areFriends(session.seatId, seatId)) {
      this.sendFriends(session);
      return;
    }
    if (this.store.isSeatBlockedEither(session.seatId, seatId)) {
      this.sendErrorToSession(session, "friend_error", "You blocked or reported this person.");
      return;
    }
    if (!this.store.getRecentFriendRemoval(session.seatId, seatId, this.clock.now() - 60_000)) {
      this.sendErrorToSession(session, "friend_error", "There is nothing to undo.");
      return;
    }

    this.store.addFriendship(session.seatId, seatId);
    this.store.clearFriendRemovals(session.seatId, seatId);
    this.sendFriendsToSeat(session.seatId);
    this.sendFriendsToSeat(seatId);
  }

  private connectedSessionForSeat(seatId: string): SessionState | undefined {
    // Any healthy device counts: a seat whose first connected
    // device is draining a credential is not offline while another
    // device can still receive the invitation and a matched frame.
    for (const session of this.sessions.values()) {
      if (
        session.conn &&
        session.seatId === seatId &&
        this.canReceiveMatch(session)
      ) {
        return session;
      }
    }
    return undefined;
  }

  private sendToSeat(seatId: string, message: ServerMessage): void {
    for (const session of this.sessions.values()) {
      if (
        session.conn &&
        session.seatId === seatId &&
        !this.isConnectionTerminal(session)
      ) {
        this.send(session, message);
      }
    }
  }

  private handleFriendInvite(session: SessionState, seatId: string): void {
    if (seatId === session.seatId || !this.store.areFriends(session.seatId, seatId)) {
      this.sendErrorToSession(session, "friend_error", "You can only invite a friend.");
      return;
    }
    if (this.store.isSeatBlockedEither(session.seatId, seatId)) {
      this.sendErrorToSession(session, "friend_error", "You blocked or reported this person.");
      return;
    }
    if (this.isBanned(session)) {
      this.sendErrorToSession(session, "friend_error", "Your seat is paused.");
      return;
    }
    if (session.chatId && this.chats.has(session.chatId)) {
      this.sendErrorToSession(session, "friend_error", "Finish this chat before you invite someone.");
      return;
    }
    const target = this.connectedSessionForSeat(seatId);
    if (!target) {
      // A draining friend cannot receive the invite behind its
      // backlog, so it is offline for this purpose.
      this.sendErrorToSession(session, "friend_error", "That friend is offline right now.");
      return;
    }
    if (this.store.getActiveBan(seatId)) {
      this.sendErrorToSession(session, "friend_error", "That friend is busy right now.");
      return;
    }

    // Record the tab that sent the invite, so acceptance resolves to that tab.
    this.store.addFriendInvite(session.seatId, seatId, session.id);
    this.sendFriendsToSeat(seatId);
  }

  private handleFriendInviteRespond(session: SessionState, fromSeatId: string, accept: boolean): void {
    const invite = this.store.getFriendInvite(fromSeatId, session.seatId);
    if (!invite) {
      this.sendErrorToSession(session, "friend_error", "That invite is no longer open.");
      return;
    }

    if (!accept) {
      this.store.deleteFriendInvite(fromSeatId, session.seatId);
      this.sendToSeat(fromSeatId, {
        type: "invite_answered",
        seatId: session.seatId,
        label: seatLabel(session.seatId),
        accepted: false
      });
      this.sendFriendsToSeat(session.seatId);
      return;
    }

    if (this.isBanned(session)) {
      this.sendErrorToSession(session, "friend_error", "Your seat is paused.");
      return;
    }
    if (session.chatId && this.chats.has(session.chatId)) {
      this.sendErrorToSession(session, "friend_error", "You are already in a chat.");
      return;
    }
    if (this.store.isSeatBlockedEither(fromSeatId, session.seatId)) {
      // A block or report landed after the invite was sent. Drop the stale invite.
      this.store.deleteFriendInvite(fromSeatId, session.seatId);
      this.sendErrorToSession(session, "friend_error", "You blocked or reported this person.");
      this.sendFriendsToSeat(session.seatId);
      this.sendFriendsToSeat(fromSeatId);
      return;
    }

    const inviter = invite.fromSession
      ? this.sessions.get(invite.fromSession)
      : this.connectedSessionForSeat(fromSeatId);
    if (
      !inviter ||
      inviter.seatId !== fromSeatId ||
      !inviter.conn ||
      this.connections.get(inviter.conn.id)?.closing ||
      // Either side draining a queued credential cannot receive the
      // matched frame, so the chat must not start.
      this.isConnectionTerminal(inviter) ||
      this.isConnectionTerminal(session) ||
      (inviter.chatId && this.chats.has(inviter.chatId)) ||
      this.isBanned(inviter)
    ) {
      // The invite cannot be used now. Drop it so it does not stay on screen.
      this.store.deleteFriendInvite(fromSeatId, session.seatId);
      this.sendErrorToSession(session, "friend_error", "That friend is busy right now.");
      this.sendFriendsToSeat(session.seatId);
      this.sendFriendsToSeat(fromSeatId);
      return;
    }

    if (!this.canReceiveMatch(inviter) || !this.canReceiveMatch(session)) {
      // A backlog with no room for the matched frame right now is
      // not a dead invite: keep it open so acceptance can be
      // retried once the socket drains, instead of consuming it.
      this.sendErrorToSession(session, "friend_error", "That friend is busy right now.");
      this.sendFriendsToSeat(session.seatId);
      return;
    }

    this.store.deleteFriendInvite(fromSeatId, session.seatId);
    const chat = this.startChat(inviter, session, () => {
      // The matched frame was refused after all: restore the
      // invitation instead of consuming it for a chat that never
      // started.
      this.store.addFriendInvite(fromSeatId, session.seatId, invite.fromSession);
      this.sendFriendsToSeat(session.seatId);
      this.sendFriendsToSeat(fromSeatId);
    });
    if (chat) this.sendFriendsToSeat(session.seatId);
  }

  private handleLogoutOtherDevices(session: SessionState): void {
    this.store.revokeOtherSeatTokens(session.seatId, session.seatToken);
    // Live sockets on other devices lose the seat now. They reconnect on a fresh seat.
    for (const other of this.sessions.values()) {
      if (other.id === session.id || other.seatId !== session.seatId) continue;
      if (other.seatToken === session.seatToken) continue; // another tab on this device
      const otherState = other.conn ? this.connections.get(other.conn.id) : undefined;
      if (otherState) otherState.closing = true;
      // Revocation above is what removes access. On a
      // credential-draining socket the adapter defers this close
      // until its backlog empties but keeps the 4003 code, so the
      // device still learns it was signed out.
      other.conn?.close(4003, "seat_signed_out");
    }
    this.send(session, { type: "seat_logout_done" });
  }

  private buildFriendsMessage(seatId: string): Extract<ServerMessage, { type: "friends" }> {
    const onlineSeats = new Set<string>();
    for (const session of this.sessions.values()) {
      if (session.conn && !this.isConnectionTerminal(session)) {
        onlineSeats.add(session.seatId);
      }
    }

    const friends: FriendView[] = this.store.getFriendSeatIds(seatId).map((id) => ({
      seatId: id,
      label: seatLabel(id),
      online: onlineSeats.has(id)
    }));
    const incoming: FriendRequestView[] = this.store
      .getIncomingFriendRequests(seatId)
      .map((id) => ({ seatId: id, label: seatLabel(id) }));
    const outgoing: FriendRequestView[] = this.store
      .getOutgoingFriendRequests(seatId)
      .map((id) => ({ seatId: id, label: seatLabel(id) }));
    const invites: FriendRequestView[] = this.store
      .getIncomingFriendInvites(seatId)
      .map((id) => ({ seatId: id, label: seatLabel(id) }));

    return { type: "friends", friends, incoming, outgoing, invites };
  }

  private sendFriends(session: SessionState): void {
    this.send(session, this.buildFriendsMessage(session.seatId));
  }

  /** Push the latest friend list to every live socket of one seat. */
  private sendFriendsToSeat(seatId: string): void {
    for (const session of this.sessions.values()) {
      if (
        session.conn &&
        session.seatId === seatId &&
        !this.isConnectionTerminal(session)
      ) {
        this.sendFriends(session);
      }
    }
  }

  /** Refresh friend online state on live sockets whose list touches this seat. */
  private notifyFriendsOfSeat(seatId: string): void {
    for (const session of this.sessions.values()) {
      if (!session.conn || this.isConnectionTerminal(session)) continue;
      if (
        session.seatId === seatId ||
        this.store.getFriendSeatIds(session.seatId).includes(seatId)
      ) {
        this.sendFriends(session);
      }
    }
  }

  private handleAppeal(session: SessionState, text: string): void {
    if (!this.isBanned(session)) {
      this.sendErrorToSession(session, "not_banned", "There is no active pause on this seat.");
      return;
    }

    const cleaned = text.replace(/\r\n/g, "\n").trim();
    if (cleaned.length === 0 || Array.from(cleaned).length > APPEAL_MAX_LENGTH) {
      this.sendErrorToSession(session, "bad_appeal", "Write a short appeal of 1 to 500 characters.");
      return;
    }

    const ban = session.ban!;
    if (!this.store.getOpenAppeal(ban.id)) {
      this.store.createAppeal(ban.id, session.id, cleaned);
      this.incrementMetricSafely("appeals");
    }
    this.send(session, { type: "appeal_received" });
  }

  private expireDisconnect(chatId: string, sessionId: string): void {
    const chat = this.chats.get(chatId);
    if (!chat) return;

    const session = this.sessions.get(sessionId);
    if (!session || session.conn || session.chatId !== chatId) return;

    this.endChat(chat, "timeout");
  }

  private endChat(
    chat: ChatState,
    reason: "left" | "timeout",
    actorId: string | null = null,
    leftReason: LeftReason = "you_left",
    notifyActor = true
  ): void {
    if (!this.chats.delete(chat.id)) return;
    // Both sides keep any unfinished replay as archive-only
    // chunks: ending the chat must not discard the part of the
    // transcript either recipient has not received yet, and the
    // ended flag keeps those chunks from reopening the chat.
    for (const id of [chat.a, chat.b]) {
      const member = this.sessions.get(id);
      if (member) this.markReplayEnded(member, chat.id);
    }
    this.store.endChat(chat.id, reason);
    const endedAt = this.clock.now();

    for (const id of [chat.a, chat.b]) {
      const session = this.sessions.get(id);
      if (!session) continue;
      this.clearGraceTimer(session);
      if (session.chatId === chat.id) session.chatId = null;
      const acted: "blocked" | "reported" | null =
        reason === "left" && actorId === id
          ? leftReason === "blocked"
            ? "blocked"
            : leftReason === "reported"
              ? "reported"
              : null
          : null;
      session.lastChat = {
        chatId: chat.id,
        partnerId: otherMember(chat, id),
        partnerSeatId: seatForMember(chat, otherMember(chat, id)),
        endedAt,
        acted
      };
      this.scheduleIdleEviction(session);
    }

    if (reason === "left" && actorId) {
      const actor = this.sessions.get(actorId);
      const partner = this.sessions.get(otherMember(chat, actorId));
      if (actor && notifyActor) this.send(actor, { type: "left", reason: leftReason });
      if (partner) this.send(partner, { type: "partner_left", reason: "left" });
      return;
    }

    for (const id of [chat.a, chat.b]) {
      const session = this.sessions.get(id);
      if (session) this.send(session, { type: "partner_left", reason: "timeout" });
    }
  }

  private toMessageView(record: MessageRecord, viewerSessionId: string): MessageView {
    const mine = record.senderSession === viewerSessionId;
    return {
      id: record.id,
      seq: record.seq,
      text: record.body,
      from: mine ? "you" : "them",
      createdAt: record.createdAt,
      ...(mine ? { clientMsgId: record.clientMsgId } : {})
    };
  }

  private ensureSession(id: string, seatId: string): SessionState {
    let session = this.sessions.get(id);
    if (!session) {
      session = {
        id,
        seatId,
        seatToken: "",
        conn: null,
        chatId: null,
        inQueue: false,
        graceTimer: null,
        idleTimer: null,
        ban: null,
        pendingReplays: [],
        lastChat: null
      };
      this.sessions.set(id, session);
    }
    return session;
  }

  private clearGraceTimer(session: SessionState): void {
    if (session.graceTimer) {
      this.clock.clearTimeout(session.graceTimer);
      session.graceTimer = null;
    }
  }

  private idleSessionTtlMs(): number {
    return Math.max(this.options.graceMs, this.options.rateLimitWindowMs);
  }

  /**
   * Drop in-memory state for a disconnected session once neither the reconnect
   * grace window nor the rate-limit window needs it. Ban state lives in SQLite
   * and is reloaded on the next hello, so eviction loses nothing durable.
   */
  private scheduleIdleEviction(session: SessionState): void {
    this.clearIdleTimer(session);
    if (session.conn || session.inQueue || session.graceTimer) return;
    if (session.chatId !== null && this.chats.has(session.chatId)) return;
    // Retained replays of ended chats get their full window to
    // finish on a reconnect; evicting the session first would
    // discard the transcripts it is holding.
    const pendingMs = Math.max(
      0,
      ...session.pendingReplays.map((pending) =>
        pending.expiresAt !== null
          ? pending.expiresAt - this.clock.now()
          : 0
      )
    );
    session.idleTimer = this.clock.setTimeout(() => {
      session.idleTimer = null;
      this.evictIdleSession(session.id);
    }, Math.max(this.idleSessionTtlMs(), pendingMs));
    session.idleTimer.unref?.();
  }

  private evictIdleSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    if (session.conn || session.inQueue || session.graceTimer) return;
    if (session.chatId !== null && this.chats.has(session.chatId)) return;
    if (
      session.pendingReplays.some(
        (pending) =>
          pending.expiresAt !== null &&
          this.clock.now() <= pending.expiresAt
      )
    ) {
      this.scheduleIdleEviction(session);
      return;
    }
    this.clearIdleTimer(session);
    this.sessions.delete(sessionId);
  }

  private clearIdleTimer(session: SessionState): void {
    if (session.idleTimer) {
      this.clock.clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
  }

  private send(session: SessionState, message: ServerMessage): boolean {
    if (!session.conn) return false;
    const sent = session.conn.send(message);
    // This frame may have put the socket into a credential drain
    // or tripped the slow-consumer close. Withdraw presence now,
    // not at detach minutes later. The transport also reports the
    // transition directly; the once-guard makes either path safe.
    if (this.isConnectionTerminal(session)) {
      const state = this.connections.get(session.conn.id);
      if (state) this.noteConnectionTerminal(state);
    }
    return sent;
  }

  private sendError(state: ConnectionState, code: ErrorCode, message: string, clientMsgId?: string): void {
    state.conn.send({
      type: "error",
      code,
      message,
      ...(clientMsgId ? { clientMsgId } : {})
    });
  }

  private sendErrorToSession(
    session: SessionState,
    code: ErrorCode,
    message: string,
    clientMsgId?: string
  ): void {
    this.send(session, { type: "error", code, message, ...(clientMsgId ? { clientMsgId } : {}) });
  }

  private broadcastOnline(): void {
    if (this.broadcastingOnline) {
      // A send in the current pass marked a socket terminal and
      // its withdrawal wants a corrected count. Coalesce it into
      // one fresh pass after this one, so a later client cannot
      // end on this pass's stale count.
      this.onlineBroadcastPending = true;
      return;
    }
    this.broadcastingOnline = true;
    try {
      do {
        this.onlineBroadcastPending = false;
        const count = this.getOnlineCount();
        const message: ServerMessage = { type: "online", count };
        for (const session of [...this.sessions.values()]) {
          if (session.conn) this.send(session, message);
        }
      } while (this.onlineBroadcastPending);
    } finally {
      this.broadcastingOnline = false;
      this.onlineBroadcastPending = false;
    }
  }
}
