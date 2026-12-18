import { moderateText, type ModerationSettings } from "./moderation.js";
import {
  PROTOCOL_VERSION,
  parseClientMessage,
  type ClientMessage,
  type ErrorCode,
  type LeftReason,
  type MessageView,
  type ServerMessage
} from "./protocol.js";
import type { MessageRecord, Store } from "./store.js";

export interface Connection {
  id: string;
  send(message: ServerMessage): boolean;
  close(code: number, reason: string): void;
}

export interface ConnectionState {
  readonly id: string;
  readonly conn: Connection;
  sessionId: string | null;
}

export interface ChatServiceOptions {
  graceMs: number;
  maxMessageLength: number;
  rateLimitWindowMs: number;
  rateLimitMax: number;
  moderation: ModerationSettings;
}

interface SessionState {
  id: string;
  conn: Connection | null;
  chatId: string | null;
  inQueue: boolean;
  graceTimer: ReturnType<typeof setTimeout> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  rateWindow: number[];
  ban: { id: string; until: number; reason: string } | null;
  lastChat: {
    chatId: string;
    partnerId: string;
    endedAt: number;
    acted: "blocked" | "reported" | null;
  } | null;
}

interface ChatState {
  id: string;
  a: string;
  b: string;
  present: Map<string, boolean>;
  away: Set<string>;
}

const PARTNER = { label: "Stranger" } as const;
const HISTORY_LIMIT = 500;
const APPEAL_MAX_LENGTH = 500;
const HOUR_MS = 60 * 60 * 1000;
const BAN_STEPS_MS = [30 * 60 * 1000, 24 * HOUR_MS, 7 * 24 * HOUR_MS];
const BAN_LOOKBACK_MS = 30 * 24 * HOUR_MS;
const SAFETY_WINDOW_MS = 5 * 60 * 1000;

function otherMember(chat: ChatState, sessionId: string): string {
  return chat.a === sessionId ? chat.b : chat.a;
}

export class ChatService {
  private readonly sessions = new Map<string, SessionState>();
  private readonly chats = new Map<string, ChatState>();
  private readonly connections = new Map<string, ConnectionState>();
  private queue: string[] = [];
  private closed = false;

  constructor(
    private readonly store: Store,
    private readonly options: ChatServiceOptions
  ) {}

  attach(conn: Connection): ConnectionState {
    const state: ConnectionState = { id: conn.id, conn, sessionId: null };
    this.connections.set(state.id, state);
    return state;
  }

  handleRaw(state: ConnectionState, raw: string): void {
    if (this.closed) return;

    const parsed = parseClientMessage(raw);
    if (!parsed.ok) {
      this.sendError(state, parsed.code, parsed.detail);
      return;
    }

    const message = parsed.message;

    if (state.sessionId === null) {
      if (message.type !== "hello") {
        this.sendError(state, "not_ready", "Send hello first.");
        return;
      }
      this.handleHello(state, message.token);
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
      case "ping":
        this.send(session, { type: "pong", t: message.t });
        break;
    }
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

    if (session.inQueue) {
      session.inQueue = false;
      this.queue = this.queue.filter((id) => id !== session.id);
    }

    if (session.chatId) {
      const chat = this.chats.get(session.chatId);
      if (chat && chat.present.get(session.id) === true) {
        chat.present.set(session.id, false);
        chat.away.add(session.id);

        const partner = this.sessions.get(otherMember(chat, session.id));
        if (partner?.conn) {
          this.send(partner, { type: "partner_away", graceMs: this.options.graceMs });
        }

        this.clearGraceTimer(session);
        session.graceTimer = setTimeout(() => {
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
      if (session.conn) count += 1;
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

  private handleHello(state: ConnectionState, token: string | undefined): void {
    let session: SessionState | undefined;
    let tokenOut = "";

    if (token) {
      const record = this.store.findSessionByToken(token);
      if (record) {
        session = this.ensureSession(record.id);
        tokenOut = token;
      }
    }

    if (!session) {
      const created = this.store.createSession();
      session = this.ensureSession(created.session.id);
      tokenOut = created.token;
    }

    // A second socket for the same session takes over. The old socket can no longer act.
    if (session.conn && session.conn.id !== state.conn.id) {
      const oldConn = session.conn;
      const oldState = this.connections.get(oldConn.id);
      if (oldState) oldState.sessionId = null;
      oldConn.close(4001, "session_resumed");
    }

    this.clearGraceTimer(session);
    this.clearIdleTimer(session);

    // A new socket always starts outside the search queue.
    if (session.inQueue) {
      session.inQueue = false;
      this.queue = this.queue.filter((id) => id !== session.id);
    }

    state.sessionId = session.id;
    session.conn = state.conn;
    this.store.touchSession(session.id);

    const ban = this.store.getActiveBan(session.id);
    session.ban = ban ? { id: ban.id, until: ban.expiresAt, reason: ban.reason } : null;

    let activeChat: ChatState | undefined;
    if (session.chatId) {
      activeChat = this.chats.get(session.chatId);
      if (!activeChat) session.chatId = null;
    }

    this.send(session, {
      type: "ready",
      protocol: PROTOCOL_VERSION,
      token: tokenOut,
      sessionId: session.id,
      activeChat: Boolean(activeChat),
      ...(session.ban ? { bannedUntil: session.ban.until } : {})
    });
    this.broadcastOnline();

    if (activeChat) {
      this.resumeChat(session, activeChat);
    }
  }

  private resumeChat(session: SessionState, chat: ChatState): void {
    chat.present.set(session.id, true);

    const partnerId = otherMember(chat, session.id);
    const partner = this.sessions.get(partnerId);

    if (chat.away.delete(session.id) && partner?.conn) {
      this.send(partner, { type: "partner_back" });
    }

    const messages = this.store
      .getMessages(chat.id, HISTORY_LIMIT)
      .map((record) => this.toMessageView(record, session.id));

    this.send(session, {
      type: "resumed",
      chatId: chat.id,
      partnerPresent: chat.present.get(partnerId) === true && Boolean(partner?.conn),
      messages
    });
  }

  private handleFind(session: SessionState): void {
    if (this.isBanned(session)) {
      this.sendErrorToSession(session, "banned", "Your seat is paused. You can send an appeal from the idle screen.");
      return;
    }

    if (session.chatId && this.chats.has(session.chatId)) {
      this.sendErrorToSession(session, "already_in_chat", "You are already in a chat. End it before you search again.");
      return;
    }
    session.chatId = null;

    if (!session.inQueue) {
      session.inQueue = true;
      this.queue.push(session.id);
    }

    this.send(session, { type: "searching" });
    this.tryMatch();
  }

  private handleCancelFind(session: SessionState): void {
    if (session.inQueue) {
      session.inQueue = false;
      this.queue = this.queue.filter((id) => id !== session.id);
    }
    this.send(session, { type: "idle" });
  }

  private tryMatch(): void {
    this.queue = this.queue.filter((id) => {
      const session = this.sessions.get(id);
      const valid =
        Boolean(session) &&
        session!.inQueue &&
        Boolean(session!.conn) &&
        (!session!.chatId || !this.chats.has(session!.chatId));
      if (!valid && session) session.inQueue = false;
      return valid;
    });

    while (this.queue.length >= 2) {
      // Find the first waiting pair that has not blocked each other.
      let pair: [number, number] | null = null;
      for (let i = 0; i < this.queue.length && !pair; i += 1) {
        for (let j = i + 1; j < this.queue.length; j += 1) {
          if (!this.store.isBlockedEither(this.queue[i]!, this.queue[j]!)) {
            pair = [i, j];
            break;
          }
        }
      }
      if (!pair) break;

      const bId = this.queue.splice(pair[1], 1)[0]!;
      const aId = this.queue.splice(pair[0], 1)[0]!;

      const a = this.sessions.get(aId);
      const b = this.sessions.get(bId);
      if (!a || !b || !a.conn || !b.conn) {
        if (a?.conn && a.inQueue) this.queue.unshift(a.id);
        if (b?.conn && b.inQueue) this.queue.unshift(b.id);
        continue;
      }

      a.inQueue = false;
      b.inQueue = false;

      const now = Date.now();
      const record = this.store.createChat(a.id, b.id, now);
      const chat: ChatState = {
        id: record.id,
        a: a.id,
        b: b.id,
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

      this.send(a, { type: "matched", chatId: chat.id, role: "a", partner: PARTNER });
      this.send(b, { type: "matched", chatId: chat.id, role: "b", partner: PARTNER });
    }
  }

  private handleSend(session: SessionState, message: Extract<ClientMessage, { type: "send" }>): void {
    // Retries are checked before the ban, chat state, and rate limits, so a lost ack can always be recovered.
    const existing = this.store.findMessageByClientId(session.id, message.clientMsgId);
    if (existing) {
      const chat = this.chats.get(existing.chatId);
      const partnerId = chat ? otherMember(chat, session.id) : null;
      const delivered = Boolean(chat && partnerId && chat.present.get(partnerId) === true);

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

    const now = Date.now();
    session.rateWindow = session.rateWindow.filter((at) => now - at < this.options.rateLimitWindowMs);
    if (session.rateWindow.length >= this.options.rateLimitMax) {
      this.sendErrorToSession(
        session,
        "rate_limited",
        "You are sending messages too fast. Wait a moment and try again.",
        message.clientMsgId
      );
      return;
    }
    session.rateWindow.push(now);

    const { message: saved, duplicate } = this.store.insertMessage(
      chat.id,
      session.id,
      message.clientMsgId,
      text,
      now
    );

    const partnerId = otherMember(chat, session.id);
    const partner = this.sessions.get(partnerId);
    const partnerPresent = chat.present.get(partnerId) === true && Boolean(partner?.conn);

    this.send(session, {
      type: "ack",
      clientMsgId: message.clientMsgId,
      messageId: saved.id,
      seq: saved.seq,
      createdAt: saved.createdAt,
      duplicate,
      delivered: partnerPresent
    });

    if (!duplicate && partnerPresent && partner) {
      this.send(partner, {
        type: "message",
        message: {
          id: saved.id,
          seq: saved.seq,
          text: saved.body,
          from: "them",
          createdAt: saved.createdAt
        }
      });
    }
  }

  /** Returns true when the message was blocked (and reports the reason to the sender). */
  private checkContent(session: SessionState, text: string, clientMsgId: string): boolean {
    const settings = this.moderationSettings();
    if (!settings.enabled) return false;

    const hit = moderateText(text);
    if (!hit) return false;

    const now = Date.now();

    if (hit.tier === 1) {
      this.rejectContent(
        session,
        clientMsgId,
        "For everyone's safety, phone numbers, email addresses, links, and social handles stay out of chat. Your message was not sent.",
        now
      );
      return true;
    }

    this.store.addStrike(session.id, hit.tier, hit.category, now);
    const since = now - settings.strikeWindowHours * HOUR_MS;
    const strikes = this.store.countStrikesSince(session.id, since);

    if (hit.tier === 3 || strikes >= settings.strikeLimit) {
      const until = this.banSession(session, hit.category, now);
      this.rejectContent(
        session,
        clientMsgId,
        `That message broke a safety rule and was not sent. Your seat is paused until ${new Date(until).toISOString()}.`,
        now
      );
      this.send(session, {
        type: "banned",
        until,
        reason: hit.category,
        message: "Your seat is paused after breaking a safety rule. You can send an appeal from the idle screen."
      });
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
    this.sendErrorToSession(session, "blocked_content", message, clientMsgId);
  }

  private moderationSettings(): ModerationSettings {
    const base = this.options.moderation;
    const stored = this.store.getSettings();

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

  private banSession(session: SessionState, reason: string, now: number): number {
    const priorBans = this.store.countBansSince(session.id, now - BAN_LOOKBACK_MS);
    const duration = BAN_STEPS_MS[Math.min(priorBans, BAN_STEPS_MS.length - 1)]!;
    const expiresAt = now + duration;
    const ban = this.store.createBan(session.id, reason, expiresAt, now);
    session.ban = { id: ban.id, until: ban.expiresAt, reason: ban.reason };

    const chat = session.chatId ? this.chats.get(session.chatId) : undefined;
    if (chat) this.endChat(chat, "left", session.id, "you_left", false);

    return expiresAt;
  }

  private isBanned(session: SessionState, now = Date.now()): boolean {
    if (!session.ban) return false;
    if (session.ban.until > now) return true;
    session.ban = null;
    return false;
  }

  private handleTyping(session: SessionState, on: boolean): void {
    const chat = session.chatId ? this.chats.get(session.chatId) : undefined;
    if (!chat) return;

    const partner = this.sessions.get(otherMember(chat, session.id));
    if (partner?.conn && chat.present.get(partner.id) === true) {
      this.send(partner, { type: "typing", on });
    }
  }

  private handleLeave(session: SessionState): void {
    const chat = session.chatId ? this.chats.get(session.chatId) : undefined;
    if (!chat) {
      this.sendErrorToSession(session, "not_in_chat", "You are not in a chat.");
      return;
    }

    this.endChat(chat, "left", session.id);
  }

  private handleBlock(session: SessionState, message: Extract<ClientMessage, { type: "block" }>): void {
    const target = this.resolveSafetyTarget(session, message.chatId);
    if (!target) return;

    if (target.acted) {
      this.send(session, { type: "left", reason: target.acted });
      return;
    }

    this.store.addBlock(session.id, target.partnerId);
    if (target.chat) {
      this.endChat(target.chat, "left", session.id, "blocked");
      return;
    }
    if (session.lastChat && session.lastChat.chatId === target.chatId) {
      session.lastChat.acted = "blocked";
    }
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

    this.store.addReportWithBlock(
      {
        chatId: target.chatId,
        reporterSession: session.id,
        reportedSession: target.partnerId,
        category: message.category,
        note: message.note.replace(/\r\n/g, "\n").trim()
      },
      session.id,
      target.partnerId
    );
    if (target.chat) {
      this.endChat(target.chat, "left", session.id, "reported");
      return;
    }
    if (session.lastChat && session.lastChat.chatId === target.chatId) {
      session.lastChat.acted = "reported";
    }
    this.send(session, { type: "left", reason: "reported" });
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
    chat: ChatState | undefined;
    acted: "blocked" | "reported" | null;
  } | null {
    const active = session.chatId ? this.chats.get(session.chatId) : undefined;
    if (active) {
      if (active.id === chatId) {
        return {
          chatId: active.id,
          partnerId: otherMember(active, session.id),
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
      if (Date.now() - last.endedAt > SAFETY_WINDOW_MS) {
        session.lastChat = null;
        this.sendErrorToSession(session, "stale_chat", "That chat ended too long ago to report or block from it.");
        return null;
      }
      return { chatId: last.chatId, partnerId: last.partnerId, chat: undefined, acted: last.acted };
    }

    this.sendErrorToSession(session, "not_in_chat", "You are not in a chat.");
    return null;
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
    this.store.endChat(chat.id, reason);
    const endedAt = Date.now();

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

  private ensureSession(id: string): SessionState {
    let session = this.sessions.get(id);
    if (!session) {
      session = {
        id,
        conn: null,
        chatId: null,
        inQueue: false,
        graceTimer: null,
        idleTimer: null,
        rateWindow: [],
        ban: null,
        lastChat: null
      };
      this.sessions.set(id, session);
    }
    return session;
  }

  private clearGraceTimer(session: SessionState): void {
    if (session.graceTimer) {
      clearTimeout(session.graceTimer);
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
    session.idleTimer = setTimeout(() => {
      session.idleTimer = null;
      this.evictIdleSession(session.id);
    }, this.idleSessionTtlMs());
    session.idleTimer.unref?.();
  }

  private evictIdleSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    if (session.conn || session.inQueue || session.graceTimer) return;
    if (session.chatId !== null && this.chats.has(session.chatId)) return;
    this.clearIdleTimer(session);
    this.sessions.delete(sessionId);
  }

  private clearIdleTimer(session: SessionState): void {
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
  }

  private send(session: SessionState, message: ServerMessage): boolean {
    if (!session.conn) return false;
    return session.conn.send(message);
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
    const count = this.getOnlineCount();
    const message: ServerMessage = { type: "online", count };
    for (const session of this.sessions.values()) {
      if (session.conn) session.conn.send(message);
    }
  }
}
