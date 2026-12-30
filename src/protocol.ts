export const PROTOCOL_VERSION = 1;
export const CLIENT_MESSAGE_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
export const MAX_RAW_MESSAGE_LENGTH = 16 * 1024;

export type PartnerLeftReason = "left" | "timeout";
export type LeftReason = "you_left" | "blocked" | "reported";

export const REPORT_CATEGORIES = ["harassment", "sexual", "threats", "spam", "other"] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

export interface FriendView {
  seatId: string;
  label: string;
  online: boolean;
}

export interface FriendRequestView {
  seatId: string;
  label: string;
}

export type ClientMessage =
  | {
      type: "hello";
      token?: string;
      seatToken?: string;
      pow?: string;
      // True when the client merges chunked resumed history (see
      // moreHistory/continuation below). Clients that do not declare
      // it keep the original single-frame replay contract.
      historyChunks?: boolean;
    }
  | { type: "find" }
  | { type: "cancel_find" }
  | { type: "send"; clientMsgId: string; text: string }
  | { type: "typing"; on: boolean }
  | { type: "leave" }
  | { type: "block"; chatId: string }
  | { type: "report"; chatId: string; category: ReportCategory; note: string; includeSnapshot?: boolean }
  | { type: "appeal"; text: string }
  | { type: "backup_code_create" }
  | { type: "backup_redeem"; code: string }
  | { type: "friend_request"; chatId: string }
  | { type: "friend_respond"; seatId: string; accept: boolean }
  | { type: "friend_remove"; seatId: string }
  | { type: "friend_restore"; seatId: string }
  | { type: "friend_invite"; seatId: string }
  | { type: "friend_invite_respond"; seatId: string; accept: boolean }
  | { type: "seat_logout_others" }
  // Confirms one chunked resumed-history chunk was received and
  // merged. Queueing a chunk on a socket does not prove the client
  // got it, so the server retains an ended chat's replay until the
  // final chunk is acknowledged (or it expires) and resumes an
  // unacknowledged replay from the last acknowledged chunk.
  | { type: "history_ack"; chatId: string; chunk: number }
  | { type: "ping"; t: number };

export interface MessageView {
  id: string;
  seq: number;
  text: string;
  from: "you" | "them";
  createdAt: number;
  clientMsgId?: string;
}

export type ErrorCode =
  | "bad_json"
  | "bad_message"
  | "unknown_type"
  | "not_ready"
  | "already_hello"
  | "already_in_chat"
  | "not_in_chat"
  | "empty_message"
  | "message_too_long"
  | "rate_limited"
  | "blocked_content"
  | "banned"
  | "bad_appeal"
  | "not_banned"
  | "stale_chat"
  | "bad_code"
  | "friend_error"
  | "queue_paused"
  | "server_busy";

export type ServerMessage =
  | {
      type: "ready";
      protocol: number;
      token: string;
      sessionId: string;
      seatToken: string;
      activeChat: boolean;
      bannedUntil?: number;
    }
  | { type: "challenge"; challenge: string; difficulty: number }
  | { type: "online"; count: number }
  | {
      type: "resumed";
      chatId: string;
      partnerPresent: boolean;
      messages: MessageView[];
      // True when more history chunks follow in further resumed
      // frames for the same chat, oldest first. A client merges
      // chunks instead of replacing the history with each one.
      // Only sent chunked to clients that declared historyChunks
      // in hello; other clients get one frame with the full window.
      moreHistory: boolean;
      // Zero-based index of this chunk in the replay. A
      // historyChunks client answers each chunk with history_ack
      // carrying this index once it has merged the chunk.
      chunk: number;
      // True for every chunk after the first. A continuation only
      // completes the replay the first chunk started: it must not
      // reopen a chat the client has already left or replaced, and
      // it can still arrive after partner_left for the same chat.
      continuation: boolean;
      // True when the chat has already ended (partner left, or the
      // recipient left, blocked, or reported during the replay).
      // The chunks only complete the transcript for the client's
      // archive; they never reopen the chat or mark the partner
      // present. Absent on a replay of a still-active chat.
      ended?: boolean;
    }
  | {
      type: "searching";
      // Set when searching is restored after a matched frame could
      // not be delivered and that chat was rolled back. The client
      // clears exactly this chat before showing the searching view,
      // instead of ignoring searching while it still shows the
      // rolled-back chat as ended.
      recoveredChatId?: string;
    }
  | { type: "idle" }
  | { type: "matched"; chatId: string; role: "a" | "b"; partner: { label: string } }
  | { type: "message"; message: MessageView }
  | {
      type: "ack";
      clientMsgId: string;
      messageId: string;
      seq: number;
      createdAt: number;
      duplicate: boolean;
      delivered: boolean;
    }
  | { type: "typing"; on: boolean }
  | {
      type: "partner_away";
      graceMs: number;
      // False for the early presence notice sent when the partner
      // socket turns terminal but has not detached yet; true when
      // the grace timer actually starts at detach. Only the second
      // notice starts a graceMs countdown.
      graceStarted: boolean;
    }
  | { type: "partner_back" }
  | { type: "partner_left"; reason: PartnerLeftReason }
  | { type: "left"; reason: LeftReason }
  | { type: "banned"; until: number; reason: string; message: string }
  | { type: "appeal_received" }
  | { type: "backup_code"; code: string }
  | { type: "seat_restored"; seatToken: string; bannedUntil?: number }
  | {
      type: "friends";
      friends: FriendView[];
      incoming: FriendRequestView[];
      outgoing: FriendRequestView[];
      invites: FriendRequestView[];
    }
  | { type: "invite_answered"; seatId: string; label: string; accepted: boolean }
  | { type: "seat_logout_done" }
  | { type: "unbanned" }
  | { type: "error"; code: ErrorCode; message: string; clientMsgId?: string }
  | { type: "pong"; t: number };

export type ParseErrorCode = "bad_json" | "bad_message" | "unknown_type";

export type ParseResult =
  | { ok: true; message: ClientMessage }
  | { ok: false; code: ParseErrorCode; detail: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(code: ParseErrorCode, detail: string): ParseResult {
  return { ok: false, code, detail };
}

/**
 * Parse and shape-check one WebSocket text frame from a client.
 * Rules that need server state or config (message length, active chat) run in ChatService.
 */
export function parseClientMessage(raw: string): ParseResult {
  if (raw.length > MAX_RAW_MESSAGE_LENGTH) {
    return fail("bad_message", "Message is too large.");
  }

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return fail("bad_json", "Message must be valid JSON.");
  }

  if (!isRecord(data) || typeof data.type !== "string") {
    return fail("bad_message", "Message must be an object with a type.");
  }

  switch (data.type) {
    case "hello": {
      if (data.token !== undefined && (typeof data.token !== "string" || data.token.length > 256)) {
        return fail("bad_message", "hello.token must be a short string.");
      }
      if (
        data.seatToken !== undefined &&
        (typeof data.seatToken !== "string" || data.seatToken.length > 256)
      ) {
        return fail("bad_message", "hello.seatToken must be a short string.");
      }
      if (data.pow !== undefined && (typeof data.pow !== "string" || data.pow.length > 128)) {
        return fail("bad_message", "hello.pow must be a short string.");
      }
      if (data.historyChunks !== undefined && typeof data.historyChunks !== "boolean") {
        return fail("bad_message", "hello.historyChunks must be true or false.");
      }
      return {
        ok: true,
        message: {
          type: "hello",
          ...(data.token ? { token: data.token } : {}),
          ...(data.seatToken ? { seatToken: data.seatToken } : {}),
          ...(data.pow ? { pow: data.pow } : {}),
          ...(data.historyChunks ? { historyChunks: true } : {})
        }
      };
    }
    case "find":
    case "cancel_find":
    case "leave":
      return { ok: true, message: { type: data.type } };
    case "block": {
      if (typeof data.chatId !== "string" || data.chatId.length === 0 || data.chatId.length > 64) {
        return fail("bad_message", "block.chatId must be a short string.");
      }
      return { ok: true, message: { type: "block", chatId: data.chatId } };
    }
    case "send": {
      if (typeof data.clientMsgId !== "string" || !CLIENT_MESSAGE_ID_PATTERN.test(data.clientMsgId)) {
        return fail("bad_message", "send.clientMsgId must be 8 to 64 letters, numbers, _ or -.");
      }
      if (typeof data.text !== "string") {
        return fail("bad_message", "send.text must be a string.");
      }
      return { ok: true, message: { type: "send", clientMsgId: data.clientMsgId, text: data.text } };
    }
    case "typing": {
      if (typeof data.on !== "boolean") {
        return fail("bad_message", "typing.on must be true or false.");
      }
      return { ok: true, message: { type: "typing", on: data.on } };
    }
    case "report": {
      if (typeof data.chatId !== "string" || data.chatId.length === 0 || data.chatId.length > 64) {
        return fail("bad_message", "report.chatId must be a short string.");
      }
      if (
        typeof data.category !== "string" ||
        !(REPORT_CATEGORIES as readonly string[]).includes(data.category)
      ) {
        return fail("bad_message", "report.category must be one of: harassment, sexual, threats, spam, other.");
      }
      const note = data.note === undefined ? "" : data.note;
      if (typeof note !== "string") {
        return fail("bad_message", "report.note must be a string.");
      }
      if (Array.from(note).length > 500) {
        return fail("bad_message", "report.note must be 500 characters or fewer.");
      }
      if (data.includeSnapshot !== undefined && typeof data.includeSnapshot !== "boolean") {
        return fail("bad_message", "report.includeSnapshot must be true or false.");
      }
      return {
        ok: true,
        message: {
          type: "report",
          chatId: data.chatId,
          category: data.category as ReportCategory,
          note,
          ...(data.includeSnapshot ? { includeSnapshot: true } : {})
        }
      };
    }
    case "appeal": {
      if (typeof data.text !== "string") {
        return fail("bad_message", "appeal.text must be a string.");
      }
      return { ok: true, message: { type: "appeal", text: data.text } };
    }
    case "backup_code_create":
      return { ok: true, message: { type: "backup_code_create" } };
    case "backup_redeem": {
      if (typeof data.code !== "string" || data.code.length === 0 || data.code.length > 64) {
        return fail("bad_message", "backup_redeem.code must be a short string.");
      }
      return { ok: true, message: { type: "backup_redeem", code: data.code } };
    }
    case "friend_request": {
      if (typeof data.chatId !== "string" || data.chatId.length === 0 || data.chatId.length > 64) {
        return fail("bad_message", "friend_request.chatId must be a short string.");
      }
      return { ok: true, message: { type: "friend_request", chatId: data.chatId } };
    }
    case "friend_respond": {
      if (typeof data.seatId !== "string" || data.seatId.length === 0 || data.seatId.length > 64) {
        return fail("bad_message", "friend_respond.seatId must be a short string.");
      }
      if (typeof data.accept !== "boolean") {
        return fail("bad_message", "friend_respond.accept must be true or false.");
      }
      return { ok: true, message: { type: "friend_respond", seatId: data.seatId, accept: data.accept } };
    }
    case "friend_remove": {
      if (typeof data.seatId !== "string" || data.seatId.length === 0 || data.seatId.length > 64) {
        return fail("bad_message", "friend_remove.seatId must be a short string.");
      }
      return { ok: true, message: { type: "friend_remove", seatId: data.seatId } };
    }
    case "friend_restore":
    case "friend_invite": {
      if (typeof data.seatId !== "string" || data.seatId.length === 0 || data.seatId.length > 64) {
        return fail("bad_message", `${data.type}.seatId must be a short string.`);
      }
      return { ok: true, message: { type: data.type, seatId: data.seatId } };
    }
    case "friend_invite_respond": {
      if (typeof data.seatId !== "string" || data.seatId.length === 0 || data.seatId.length > 64) {
        return fail("bad_message", "friend_invite_respond.seatId must be a short string.");
      }
      if (typeof data.accept !== "boolean") {
        return fail("bad_message", "friend_invite_respond.accept must be true or false.");
      }
      return {
        ok: true,
        message: { type: "friend_invite_respond", seatId: data.seatId, accept: data.accept }
      };
    }
    case "seat_logout_others":
      return { ok: true, message: { type: "seat_logout_others" } };
    case "history_ack": {
      if (typeof data.chatId !== "string" || data.chatId.length === 0 || data.chatId.length > 64) {
        return fail("bad_message", "history_ack.chatId must be a short string.");
      }
      if (
        typeof data.chunk !== "number" ||
        !Number.isInteger(data.chunk) ||
        data.chunk < 0 ||
        data.chunk > 10_000
      ) {
        return fail("bad_message", "history_ack.chunk must be a non-negative integer.");
      }
      return {
        ok: true,
        message: { type: "history_ack", chatId: data.chatId, chunk: data.chunk }
      };
    }
    case "ping": {
      if (typeof data.t !== "number" || !Number.isFinite(data.t)) {
        return fail("bad_message", "ping.t must be a number.");
      }
      return { ok: true, message: { type: "ping", t: data.t } };
    }
    default:
      return fail("unknown_type", `Unknown message type "${data.type}".`);
  }
}
