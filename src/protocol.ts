export const PROTOCOL_VERSION = 1;
export const CLIENT_MESSAGE_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
export const MAX_RAW_MESSAGE_LENGTH = 16 * 1024;

export type PartnerLeftReason = "left" | "timeout";
export type LeftReason = "you_left" | "blocked" | "reported";

export const REPORT_CATEGORIES = ["harassment", "sexual", "threats", "spam", "other"] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

export type ClientMessage =
  | { type: "hello"; token?: string }
  | { type: "find" }
  | { type: "cancel_find" }
  | { type: "send"; clientMsgId: string; text: string }
  | { type: "typing"; on: boolean }
  | { type: "leave" }
  | { type: "block"; chatId: string }
  | { type: "report"; chatId: string; category: ReportCategory; note: string }
  | { type: "appeal"; text: string }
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
  | "stale_chat";

export type ServerMessage =
  | {
      type: "ready";
      protocol: number;
      token: string;
      sessionId: string;
      activeChat: boolean;
      bannedUntil?: number;
    }
  | { type: "online"; count: number }
  | { type: "resumed"; chatId: string; partnerPresent: boolean; messages: MessageView[] }
  | { type: "searching" }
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
  | { type: "partner_away"; graceMs: number }
  | { type: "partner_back" }
  | { type: "partner_left"; reason: PartnerLeftReason }
  | { type: "left"; reason: LeftReason }
  | { type: "banned"; until: number; reason: string; message: string }
  | { type: "appeal_received" }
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
      return {
        ok: true,
        message: data.token ? { type: "hello", token: data.token } : { type: "hello" }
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
      return {
        ok: true,
        message: {
          type: "report",
          chatId: data.chatId,
          category: data.category as ReportCategory,
          note
        }
      };
    }
    case "appeal": {
      if (typeof data.text !== "string") {
        return fail("bad_message", "appeal.text must be a string.");
      }
      return { ok: true, message: { type: "appeal", text: data.text } };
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
