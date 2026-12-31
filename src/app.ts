import { randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { resolve } from "node:path";
import type { Writable } from "node:stream";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { WebSocketServer, type WebSocket } from "ws";
import { ADMIN_HTML, ADMIN_SCRIPT, ADMIN_STYLES } from "./admin-pages.js";
import { ChatService, type Connection, type ConnectionState } from "./chat-service.js";
import { loadConfig, type Config } from "./config.js";
import { LoopLagMonitor } from "./loop-lag.js";
import {
  MAX_WORD_RULE_LENGTH,
  MAX_WORD_RULES_PER_LIST,
  readModerationWordFile,
  validateWordLists
} from "./moderation.js";
import { MAX_RAW_MESSAGE_LENGTH, PROTOCOL_VERSION, type ServerMessage } from "./protocol.js";
import { AdaptiveLimiter, TokenBucket } from "./rate-limit.js";
import { SAFETY_PAGES, SAFETY_STYLES } from "./safety-pages.js";
import { Store } from "./store.js";

export const APP_NAME = "BAL-Chat";
export const APP_VERSION = "0.1.0";

export interface BuildAppOptions {
  config?: Config;
  logger?: boolean | { level: string; stream?: Writable };
}

export interface BuiltApp {
  app: FastifyInstance;
  store: Store;
  service: ChatService;
  config: Config;
  // Live client sockets, exposed read-only so embedders and tests can
  // observe slow-consumer state on a real connection. The set itself is
  // the server's own; adding or removing entries does not connect or
  // disconnect anyone.
  sockets: ReadonlySet<WebSocket>;
}

// Bytes queued for one socket before the server treats it as a slow consumer.
const MAX_SOCKET_BACKLOG_BYTES = 1024 * 1024;

// Body cap for POST /api/admin/settings, the one route that can carry two
// maximum-size moderation word lists: 2 lists x 500 rules x 100 codepoints.
// A codepoint costs at most 12 JSON bytes (an escaped surrogate pair), plus
// quotes and a comma per rule, plus room for the other settings fields.
// Every other route keeps the 64 KiB global cap.
const SETTINGS_BODY_LIMIT_BYTES =
  2 * MAX_WORD_RULES_PER_LIST * (MAX_WORD_RULE_LENGTH * 12 + 8) + 16 * 1024;

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join("; ");

function memoryMb(): { rssMb: number; heapUsedMb: number } {
  const usage = process.memoryUsage();
  return {
    rssMb: Math.round(usage.rss / 1048576),
    heapUsedMb: Math.round(usage.heapUsed / 1048576)
  };
}

// Close a socket that reads too slowly. A large send buffer would hold memory and data that the peer no longer wants.
// Exported so tests can check the guard with a fake socket.
//
// A credential reply queued behind an over-limit backlog is the one frame
// the client must not lose: the seat or backup code behind it is already
// committed. Calling ws.close() at once would arm the ws close timer,
// which destroys the socket after 30 seconds unless the close handshake
// completes; a client draining the backlog more slowly than that would
// lose the credential queued ahead of the close frame. So the close is
// deferred until the backlog has fully drained, with a bounded deadline
// after which the socket is closed anyway. While the close is pending no
// further frame is queued, so repeated credential replies cannot grow the
// backlog either; a refused backup code rolls back in the caller.
const CREDENTIAL_CLOSE_POLL_MS = 250;
const CREDENTIAL_CLOSE_DEADLINE_MS = 5 * 60_000;
// The close a draining socket will get once its backlog empties. It
// starts as the slow-consumer close, but a service close requested
// while the credential drains replaces it (see deferCredentialClose):
// a replaced session must still end with 4001 so its browser does not
// reconnect and undo the takeover, and a signed-out device must still
// end with 4003, not a plain slow-consumer 4008 it would retry from.
const pendingCredentialCloses = new WeakMap<
  WebSocket,
  { code: number; reason: string }
>();
// Which deferred close wins when several are requested while draining.
// 4001 (session replaced: do not reconnect) outranks 4029 (rate
// limited: do not reconnect), which outranks 4003 (seat signed out:
// reconnect on a fresh seat), which outranks the 4008 default.
const DEFERRED_CLOSE_PRIORITY: Record<number, number> = {
  4001: 3,
  4029: 2,
  4003: 1,
  4008: 0
};

// Inbound frames still accepted for inspection while a credential drains.
// The socket is terminal and only a handful of protective actions (report,
// block, leave, sign out other devices) legitimately arrive on it, plus
// whatever typing or ping frames were already in flight. Accounting runs
// before any JSON parsing, so a draining client cannot force unbounded
// parses of near-limit frames until the backlog empties or the deadline
// passes; excess frames are dropped silently, never by closing early and
// risking the queued credential.
//
// Protective actions spend from their own small reserve, not the
// general budget: refused traffic already in flight (typing, ping,
// find) must not be able to exhaust the budget and silently drop the
// report or leave that follows it. Only a frame whose actual
// top-level type is protective spends from the reserve (see
// isDrainRoutedFrame): a non-protective frame that merely mentions
// one of those words spends from the general budget and is refused
// like any other frame, so it cannot drain the reserve either.
const DRAIN_FRAME_BUDGET = 60;
const DRAIN_FRAME_REFILL_PER_MS = 0.01;
const DRAIN_PROTECTIVE_BUDGET = 12;
const DRAIN_PROTECTIVE_REFILL_PER_MS = 0.002;
const DRAIN_PROTECTIVE_TYPES = new Set([
  "report",
  "block",
  "leave",
  "seat_logout_others"
]);

/**
 * True only for a syntactically valid JSON object frame whose
 * top-level "type" (the last one, as JSON.parse keeps it) decodes
 * to a protective type. This is an exact classifier, not a
 * candidate scan: a message whose text merely contains one of
 * those words, a nested "type", or a protective-looking prefix of
 * an invalid frame spends from the general budget, never from the
 * protective reserve, so refused traffic cannot exhaust the
 * reserve and silently drop the report or leave behind it.
 *
 * The scan validates the whole frame's JSON grammar iteratively
 * (no recursion a deeply nested frame could overflow, and no
 * parsed object a flood could force the server to allocate), in
 * time linear in the frame, building no string longer than the
 * longest protective type. Every representation the shared
 * parser accepts classifies the same as the canonical frame: an
 * escaped property name or type value, any key order, duplicate
 * keys, and legal whitespace padding up to the protocol limit.
 * Only the type is classified here; the service still validates
 * the whole frame before acting on it, so a protective-type
 * frame with bad fields spends from the reserve and is then
 * refused by the service like any other bad frame.
 */
const SIMPLE_ESCAPES: Record<string, string> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t"
};

function isDrainRoutedFrame(data: string): boolean {
  const longest = "seat_logout_others".length;
  let i = 0;

  const skipWhitespace = (): void => {
    while (
      i < data.length &&
      (data[i] === " " || data[i] === "\t" || data[i] === "\n" || data[i] === "\r")
    ) {
      i += 1;
    }
  };

  // Read one JSON string starting at the opening quote. Returns
  // its decoded value when that is short enough to be a key or a
  // protective type, null for a longer string, and undefined when
  // the string is not valid JSON.
  const readString = (): string | null | undefined => {
    i += 1;
    let decoded = "";
    let tooLong = false;
    while (i < data.length) {
      const char = data[i]!;
      if (char === '"') {
        i += 1;
        return tooLong ? null : decoded;
      }
      if (char < " ") return undefined;
      if (char === "\\") {
        const escape = data[i + 1];
        if (escape === "u") {
          const hex = data.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) return undefined;
          if (!tooLong) {
            decoded += String.fromCharCode(parseInt(hex, 16));
            if (decoded.length > longest) tooLong = true;
          }
          i += 6;
          continue;
        }
        const replacement =
          escape === undefined ? undefined : SIMPLE_ESCAPES[escape];
        if (replacement === undefined) return undefined;
        if (!tooLong) {
          decoded += replacement;
          if (decoded.length > longest) tooLong = true;
        }
        i += 2;
        continue;
      }
      if (!tooLong) {
        decoded += char;
        if (decoded.length > longest) tooLong = true;
      }
      i += 1;
    }
    return undefined;
  };

  const readNumber = (): boolean => {
    if (data[i] === "-") i += 1;
    if (data[i] === "0") {
      i += 1;
    } else if (data[i] !== undefined && data[i]! >= "1" && data[i]! <= "9") {
      while (data[i] !== undefined && data[i]! >= "0" && data[i]! <= "9") i += 1;
    } else {
      return false;
    }
    if (data[i] === ".") {
      i += 1;
      if (data[i] === undefined || data[i]! < "0" || data[i]! > "9") return false;
      while (data[i] !== undefined && data[i]! >= "0" && data[i]! <= "9") i += 1;
    }
    if (data[i] === "e" || data[i] === "E") {
      i += 1;
      if (data[i] === "+" || data[i] === "-") i += 1;
      if (data[i] === undefined || data[i]! < "0" || data[i]! > "9") return false;
      while (data[i] !== undefined && data[i]! >= "0" && data[i]! <= "9") i += 1;
    }
    return true;
  };

  interface Container {
    kind: "object" | "array";
    // What may come next inside this container.
    expecting: "keyOrEnd" | "key" | "valueOrEnd" | "value" | "commaOrEnd";
    top: boolean;
    // The member being read is the top-level "type".
    typeMember: boolean;
  }
  const stack: Container[] = [];
  // Decoded top-level "type" value; null when it is missing, not a
  // string, or too long to be a protective type.
  let topType: string | null = null;

  // A value just finished inside the innermost container (or at
  // the top level when the stack is empty). Returns false when
  // the frame is invalid, true when the whole frame is read.
  const valueFinished = (): boolean | "done" => {
    if (stack.length === 0) {
      skipWhitespace();
      return i === data.length ? "done" : false;
    }
    stack[stack.length - 1]!.expecting = "commaOrEnd";
    return true;
  };

  skipWhitespace();
  // The top-level value must be an object for a type to exist;
  // anything else is still validated so an invalid frame and a
  // valid non-protective frame classify alike.
  let needValue = true;
  while (true) {
    if (needValue) {
      skipWhitespace();
      const parent = stack[stack.length - 1];
      const typeMember = Boolean(parent?.top && parent.typeMember);
      const char = data[i];
      if (char === "{" || char === "[") {
        if (typeMember) topType = null;
        stack.push({
          kind: char === "{" ? "object" : "array",
          expecting: char === "{" ? "keyOrEnd" : "valueOrEnd",
          top: stack.length === 0,
          typeMember: false
        });
        i += 1;
        needValue = false;
        continue;
      }
      if (char === '"') {
        const value = readString();
        if (value === undefined) return false;
        if (typeMember) topType = value;
      } else if (char === "t" || char === "f" || char === "n") {
        const literal = char === "t" ? "true" : char === "f" ? "false" : "null";
        if (!data.startsWith(literal, i)) return false;
        i += literal.length;
        if (typeMember) topType = null;
      } else if (char !== undefined && (char === "-" || (char >= "0" && char <= "9"))) {
        if (!readNumber()) return false;
        if (typeMember) topType = null;
      } else {
        return false;
      }
      needValue = false;
      const finished = valueFinished();
      if (finished === "done") break;
      if (!finished) return false;
      continue;
    }

    const container = stack[stack.length - 1]!;
    skipWhitespace();
    const char = data[i];
    if (container.expecting === "keyOrEnd" || container.expecting === "key") {
      if (char === "}" && container.expecting === "keyOrEnd") {
        i += 1;
        stack.pop();
        const finished = valueFinished();
        if (finished === "done") break;
        if (!finished) return false;
        continue;
      }
      if (char !== '"') return false;
      const key = readString();
      if (key === undefined) return false;
      container.typeMember = container.top && key === "type";
      skipWhitespace();
      if (data[i] !== ":") return false;
      i += 1;
      container.expecting = "value";
      needValue = true;
      continue;
    }
    if (container.expecting === "valueOrEnd") {
      if (char === "]") {
        i += 1;
        stack.pop();
        const finished = valueFinished();
        if (finished === "done") break;
        if (!finished) return false;
        continue;
      }
      container.expecting = "value";
      needValue = true;
      continue;
    }
    // commaOrEnd
    if (char === ",") {
      i += 1;
      container.expecting = container.kind === "object" ? "key" : "value";
      if (container.kind === "array") needValue = true;
      continue;
    }
    if (
      (char === "}" && container.kind === "object") ||
      (char === "]" && container.kind === "array")
    ) {
      i += 1;
      stack.pop();
      const finished = valueFinished();
      if (finished === "done") break;
      if (!finished) return false;
      continue;
    }
    return false;
  }

  return topType !== null && DRAIN_PROTECTIVE_TYPES.has(topType);
}

const drainFrameBuckets = new WeakMap<
  WebSocket,
  { general: TokenBucket; protective: TokenBucket }
>();

function newDrainFrameBuckets(): {
  general: TokenBucket;
  protective: TokenBucket;
} {
  return {
    general: new TokenBucket(DRAIN_FRAME_BUDGET, DRAIN_FRAME_REFILL_PER_MS),
    protective: new TokenBucket(
      DRAIN_PROTECTIVE_BUDGET,
      DRAIN_PROTECTIVE_REFILL_PER_MS
    )
  };
}

/** True while a credential-bearing backlog is draining before its close. */
export function hasPendingCredentialClose(ws: WebSocket): boolean {
  return pendingCredentialCloses.has(ws);
}

// Sockets the server has decided to close, from the moment the close
// is issued or deferred until detach. This outlives the pending
// credential entry: when a drain finishes, that entry is removed
// before ws.close() runs, and without a terminal mark an in-flight
// frame during the closing handshake would make the session look
// eligible for matching again. The listener lets the service
// withdraw presence at the transition, not at detach.
const closingSockets = new WeakSet<WebSocket>();
const terminalListeners = new WeakMap<WebSocket, () => void>();

/** True once the server has issued or deferred a close for this socket. */
export function isSocketClosing(ws: WebSocket): boolean {
  return closingSockets.has(ws);
}

function markSocketClosing(ws: WebSocket): void {
  if (closingSockets.has(ws)) return;
  closingSockets.add(ws);
  terminalListeners.get(ws)?.();
}

// A single legitimate frame can exceed the backlog limit on its own
// (a long resumed history). Closing on the next small frame would
// disconnect a client that is reading normally, and reconnecting
// would request the same history again. After such a frame, small
// frames may still queue within a bounded allowance above the
// backlog it created, for a bounded time; anything beyond that is
// a genuine slow consumer. The allowance is set once, when the
// backlog first crosses the limit, and never extended by the small
// frames it lets through.
const OVERSIZED_FRAME_ALLOWANCE_BYTES = 64 * 1024;
const OVERSIZED_FRAME_GRACE_MS = 5 * 60_000;
const oversizedFrameAllowances = new WeakMap<
  WebSocket,
  { capBytes: number; deadline: number; timer: ReturnType<typeof setTimeout> }
>();

function clearOversizedFrameAllowance(ws: WebSocket): void {
  const allowance = oversizedFrameAllowances.get(ws);
  if (allowance) clearTimeout(allowance.timer);
  oversizedFrameAllowances.delete(ws);
}

/** True while an oversized-frame allowance timer is armed for this socket. */
export function hasOversizedFrameAllowance(ws: WebSocket): boolean {
  return oversizedFrameAllowances.has(ws);
}

// Sockets that already carry the allowance close-cleanup listener, so
// repeated allowances on one socket never stack listeners.
const allowanceCleanupSockets = new WeakSet<WebSocket>();

/**
 * Cancel the allowance timer as soon as the socket closes, however it
 * closes: a socket that is already gone must not stay retained by the
 * timer callback until the grace deadline, minutes later. unref()
 * alone does not cancel it.
 */
function armAllowanceCloseCleanup(ws: WebSocket): void {
  if (allowanceCleanupSockets.has(ws)) return;
  allowanceCleanupSockets.add(ws);
  ws.once("close", () => clearOversizedFrameAllowance(ws));
}

/**
 * True when a frame of this size would queue instead of tripping the
 * slow-consumer close. Match setup checks this before committing a
 * chat, so a peer whose backlog has no room is skipped while the
 * healthy side keeps its queue place or invitation.
 */
export function socketCanQueue(ws: WebSocket, frameBytes: number): boolean {
  if (ws.readyState !== ws.OPEN || pendingCredentialCloses.has(ws)) return false;
  if (ws.bufferedAmount <= MAX_SOCKET_BACKLOG_BYTES) return true;
  const allowance = oversizedFrameAllowances.get(ws);
  return (
    allowance !== undefined &&
    Date.now() < allowance.deadline &&
    ws.bufferedAmount + frameBytes <= allowance.capBytes
  );
}

/**
 * Record a close requested while a credential drains, to be sent once
 * the backlog empties instead of closing early and risking the queued
 * credential. Returns false when no credential close is pending, so
 * the caller closes the socket itself. A lower-priority request never
 * replaces a stronger signal already recorded.
 */
export function deferCredentialClose(
  ws: WebSocket,
  code: number,
  reason: string
): boolean {
  const pending = pendingCredentialCloses.get(ws);
  if (!pending) return false;
  const priority = DEFERRED_CLOSE_PRIORITY[code] ?? 0;
  if (priority > (DEFERRED_CLOSE_PRIORITY[pending.code] ?? 0)) {
    pendingCredentialCloses.set(ws, { code, reason });
  }
  return true;
}

function scheduleCredentialClose(
  ws: WebSocket,
  pollMs: number,
  deadlineMs: number
): void {
  pendingCredentialCloses.set(ws, { code: 4008, reason: "slow_consumer" });
  markSocketClosing(ws);
  drainFrameBuckets.set(ws, newDrainFrameBuckets());
  const deadline = Date.now() + deadlineMs;
  const timer = setInterval(() => {
    if (ws.readyState !== ws.OPEN) {
      clearInterval(timer);
      pendingCredentialCloses.delete(ws);
      return;
    }
    if (ws.bufferedAmount > 0 && Date.now() < deadline) return;
    clearInterval(timer);
    const pending = pendingCredentialCloses.get(ws);
    pendingCredentialCloses.delete(ws);
    // The socket stays marked closing and its inbound frame budget
    // stays in place, so an in-flight frame during the closing
    // handshake is still treated as terminal, not as a live client.
    try {
      ws.close(pending?.code ?? 4008, pending?.reason ?? "slow_consumer");
    } catch {
      // The socket may already be closed.
    }
  }, pollMs);
  timer.unref?.();
}

export function sendSocket(
  ws: WebSocket,
  payload: ServerMessage,
  options: {
    credentialClosePollMs?: number;
    credentialCloseDeadlineMs?: number;
    oversizedFrameGraceMs?: number;
  } = {}
): boolean {
  if (ws.readyState !== ws.OPEN) return false;
  // A credential close is already pending: queue nothing more behind the
  // backlog, and do not close early, which would arm the close timer
  // while the queued credential is still draining.
  if (pendingCredentialCloses.has(ws)) return false;
  // Credential-bearing replies are small and one-time: the server has
  // already committed the new seat/backup code, and the browser can only
  // adopt it from this frame. Queue it ahead of any slow-consumer close
  // instead of discarding it because earlier traffic filled the buffer.
  const credential =
    payload.type === "seat_restored" ||
    payload.type === "backup_code" ||
    payload.type === "ready";
  const serialized = JSON.stringify(payload);
  const frameBytes = Buffer.byteLength(serialized);
  if (!credential && ws.bufferedAmount > MAX_SOCKET_BACKLOG_BYTES) {
    const allowance = oversizedFrameAllowances.get(ws);
    const withinAllowance =
      allowance !== undefined &&
      Date.now() < allowance.deadline &&
      ws.bufferedAmount + frameBytes <= allowance.capBytes;
    if (!withinAllowance) {
      clearOversizedFrameAllowance(ws);
      markSocketClosing(ws);
      try {
        ws.close(4008, "slow_consumer");
      } catch {
        // The socket may already be closed.
      }
      return false;
    }
  }
  try {
    ws.send(serialized);
    // The credential is queued, so still report success (the caller must
    // not roll back the committed code), but a backlog that stays over
    // the limit after it means this client is not keeping up: close once
    // it has drained instead of letting the backlog grow further.
    if (credential && ws.bufferedAmount > MAX_SOCKET_BACKLOG_BYTES) {
      scheduleCredentialClose(
        ws,
        options.credentialClosePollMs ?? CREDENTIAL_CLOSE_POLL_MS,
        options.credentialCloseDeadlineMs ?? CREDENTIAL_CLOSE_DEADLINE_MS
      );
    } else if (ws.bufferedAmount > MAX_SOCKET_BACKLOG_BYTES) {
      // This frame pushed the backlog over the limit. Grant the
      // bounded allowance once; frames it lets through do not
      // extend the cap or the deadline.
      const allowance = oversizedFrameAllowances.get(ws);
      if (!allowance || Date.now() >= allowance.deadline) {
        clearOversizedFrameAllowance(ws);
        const graceMs = options.oversizedFrameGraceMs ?? OVERSIZED_FRAME_GRACE_MS;
        // The deadline is enforced by this timer, not by the next
        // send: a client that stops reading but keeps answering
        // pings with unsolicited pongs sends nothing more, and its
        // stalled socket must still close when the grace runs out.
        // A backlog that drained in time keeps the socket.
        const timer = setTimeout(() => {
          oversizedFrameAllowances.delete(ws);
          if (ws.readyState !== ws.OPEN || pendingCredentialCloses.has(ws)) return;
          if (ws.bufferedAmount <= MAX_SOCKET_BACKLOG_BYTES) return;
          markSocketClosing(ws);
          try {
            ws.close(4008, "slow_consumer");
          } catch {
            // The socket may already be closed.
          }
        }, graceMs);
        timer.unref?.();
        armAllowanceCloseCleanup(ws);
        oversizedFrameAllowances.set(ws, {
          capBytes: ws.bufferedAmount + OVERSIZED_FRAME_ALLOWANCE_BYTES,
          deadline: Date.now() + graceMs,
          timer
        });
      }
    } else {
      clearOversizedFrameAllowance(ws);
    }
    return true;
  } catch {
    return false;
  }
}

// Sockets already told their inbound frames are being refused while a
// credential drains, so the refusal itself cannot grow the backlog.
const drainRefusalsSent = new WeakSet<WebSocket>();

function sendDrainRefusalOnce(ws: WebSocket): void {
  if (drainRefusalsSent.has(ws) || ws.readyState !== ws.OPEN) return;
  drainRefusalsSent.add(ws);
  try {
    ws.send(
      JSON.stringify({
        type: "error",
        code: "server_busy",
        message:
          "This connection is closing after a queued credential. " +
          "Reconnect and retry; report, block, leave, and signing out " +
          "other devices are still accepted."
      } satisfies ServerMessage)
    );
  } catch {
    // The socket may already be closed.
  }
}

/**
 * Route one inbound frame, unless the socket is draining a queued
 * credential before its deferred close. Such a socket is terminal: no
 * reply can be queued behind the backlog, so routing a frame could
 * commit state the client never learns about (a different-seat backup
 * redemption creating a token whose seat_restored is refused, or a find
 * matching a healthy peer to someone who cannot receive the matched
 * frame). Those frames are refused, with one error queued behind the
 * credential so the client can tell a refusal from a reply still on its
 * way, and retries after reconnecting.
 *
 * Report, block, leave, and seat_logout_others are the exception: the
 * write is the point, it stays valid even though the acknowledgement
 * cannot be queued, and the service makes a repeat harmless. Silently
 * dropping one of those on a socket that is still open would lose it
 * for good (a chat the participant tried to end would resume on
 * reconnect, and other devices would keep seat access the owner tried
 * to revoke), so those frames still route.
 *
 * Every frame on a draining socket spends from a small per-socket
 * budget before the service parses it, protective actions from their
 * own reserve so refused traffic cannot starve them. Excess frames
 * are dropped without parsing or routing, and without closing the
 * socket: an immediate close would arm the ws close timer and could
 * destroy the queued credential behind the backlog.
 */
export function routeInboundFrame(
  ws: WebSocket,
  data: string,
  isBinary: boolean,
  route: (raw: string) => void
): void {
  if (pendingCredentialCloses.has(ws) || closingSockets.has(ws)) {
    let buckets = drainFrameBuckets.get(ws);
    if (!buckets) {
      buckets = newDrainFrameBuckets();
      drainFrameBuckets.set(ws, buckets);
    }
    // Only frames within the protocol limit can be protective, so
    // larger refused frames spend from the general budget without
    // any scan. Within the limit the exact classifier decides
    // which budget a frame spends from before anything is parsed:
    // protective actions from their reserve, everything else --
    // including a frame that merely mentions a protective word --
    // from the general budget.
    const protective =
      !isBinary &&
      data.length <= MAX_RAW_MESSAGE_LENGTH &&
      isDrainRoutedFrame(data);
    const bucket = protective ? buckets.protective : buckets.general;
    if (!bucket.take()) {
      sendDrainRefusalOnce(ws);
      return;
    }
    if (protective) {
      route(data);
      return;
    }
    sendDrainRefusalOnce(ws);
    return;
  }
  if (isBinary) {
    sendSocket(ws, {
      type: "error",
      code: "bad_message",
      message: "Send text JSON messages only."
    });
    return;
  }
  route(data);
}

export async function buildApp(options: BuildAppOptions = {}): Promise<BuiltApp> {
  const config = options.config ?? loadConfig();
  const loopLag = new LoopLagMonitor();
  // Hide credentials if a request serializer ever logs headers. Bodies and tokens are not logged today.
  const loggerOption =
    options.logger === false
      ? false
      : {
          ...(typeof options.logger === "object" ? options.logger : { level: config.logLevel }),
          redact: {
            paths: [
              "req.headers.authorization",
              "req.headers.cookie",
              "res.headers.set-cookie",
              "headers.authorization",
              "headers.cookie"
            ],
            censor: "[redacted]"
          }
        };
  const app = Fastify({
    logger: loggerOption,
    bodyLimit: 64 * 1024
  });

  // Custom rules from the startup file, if one is set. A bad path stops startup.
  const moderationWords = config.moderationWordsFile
    ? readModerationWordFile(resolve(config.moderationWordsFile))
    : { severe: [], abuse: [] };

  const store = new Store(config.dbPath);
  // Single-process deployment: any chat still open from a crash cannot be resumed in memory.
  store.endAllActiveChats("server_restart");

  const service = new ChatService(store, {
    graceMs: config.reconnectGraceMs,
    maxMessageLength: config.messageMaxLength,
    rateLimitWindowMs: config.rateLimitWindowMs,
    rateLimitMax: config.rateLimitMax,
    moderation: {
      enabled: config.moderationEnabled,
      strikeLimit: config.strikeLimit,
      strikeWindowHours: config.strikeWindowHours
    },
    moderationWords,
    reportSnapshotEnabled: config.reportSnapshotEnabled,
    perIpSessionLimit: config.perIpSessionLimit,
    perIpSessionWindowMs: config.perIpSessionWindowMs,
    botCheckDifficulty: config.botCheckDifficulty,
    autoPauseReports: config.autoPauseReports,
    autoPauseWindowHours: config.autoPauseWindowHours,
    reportCooldownMs: config.reportCooldownMs,
    writeQueueLimit: config.writeQueueLimit,
    recentPartnerWindowMs: config.recentPartnerWindowMs,
    maxQueueSize: config.maxQueueSize
  });

  const clientIp = (request: IncomingMessage): string => {
    if (config.trustProxy) {
      const forwarded = request.headers["x-forwarded-for"];
      const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
      if (first) return first;
    }
    return request.socket.remoteAddress ?? "unknown";
  };

  app.addHook("onReady", async () => {
    loopLag.start();
    // Bound slow HTTP requests. Upgraded sockets have their own heartbeat.
    app.server.requestTimeout = 20_000;
    app.server.headersTimeout = 15_000;
    app.server.keepAliveTimeout = 5_000;
  });

  // Defensive edge: cap HTTP traffic per IP before route work starts.
  const httpLimiter = new AdaptiveLimiter();
  app.addHook("onRequest", async (request, reply) => {
    if (!request.url.startsWith("/api/") && !request.url.startsWith("/admin")) return;
    const result = httpLimiter.take(`http:${clientIp(request.raw)}`, { max: 120, windowMs: 10_000 });
    if (!result.allowed) {
      reply
        .code(429)
        .header("Retry-After", String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))));
      return reply.send({ error: "Too many requests. Slow down." });
    }
  });

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("Content-Security-Policy", CSP);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");

    if (request.url.startsWith("/api/")) {
      reply.header("Cache-Control", "no-store");
    } else if (request.url.startsWith("/assets/")) {
      reply.header("Cache-Control", "public, max-age=31536000, immutable");
    } else {
      reply.header("Cache-Control", "no-cache");
    }
    return payload;
  });

  app.get("/api/health", async () => ({
    ok: true,
    name: APP_NAME,
    version: APP_VERSION
  }));

  app.get("/api/config", async () => ({
    protocol: PROTOCOL_VERSION,
    maxMessageLength: config.messageMaxLength,
    maxRawMessageLength: MAX_RAW_MESSAGE_LENGTH,
    reconnectGraceMs: config.reconnectGraceMs,
    retentionHours: config.retentionHours,
    reportSnapshotEnabled: config.reportSnapshotEnabled
  }));

  // Shareable safety and privacy pages. They need no JavaScript and stay under the page CSP.
  app.get("/safety", async (_request, reply) => {
    reply.type("text/html; charset=utf-8");
    return SAFETY_PAGES.safety;
  });
  app.get("/safety/privacy", async (_request, reply) => {
    reply.type("text/html; charset=utf-8");
    return SAFETY_PAGES.privacy;
  });
  app.get("/safety/style.css", async (_request, reply) => {
    reply.type("text/css; charset=utf-8");
    return SAFETY_STYLES;
  });

  // --- Admin page and API (Phase 4) -----------------------------------------
  const adminPageAllowed = (reply: FastifyReply): boolean => {
    if (config.adminToken) return true;
    reply.code(404).send({ error: "Admin tools are off. Set ADMIN_TOKEN to turn them on." });
    return false;
  };
  app.get("/admin", async (_request, reply) => {
    if (!adminPageAllowed(reply)) return reply;
    reply.type("text/html; charset=utf-8");
    return ADMIN_HTML;
  });
  app.get("/admin/admin.js", async (_request, reply) => {
    if (!adminPageAllowed(reply)) return reply;
    reply.type("text/javascript; charset=utf-8");
    return ADMIN_SCRIPT;
  });
  app.get("/admin/style.css", async (_request, reply) => {
    if (!adminPageAllowed(reply)) return reply;
    reply.type("text/css; charset=utf-8");
    return ADMIN_STYLES;
  });

  const adminAllowed = (request: FastifyRequest, reply: FastifyReply): boolean => {
    if (!config.adminToken) {
      reply.code(404).send({ error: "Admin tools are off. Set ADMIN_TOKEN to turn them on." });
      return false;
    }
    const header = request.headers.authorization ?? "";
    const given = header.startsWith("Bearer ") ? header.slice(7) : "";
    const expected = config.adminToken;
    const givenBuffer = Buffer.from(given, "utf8");
    const expectedBuffer = Buffer.from(expected, "utf8");
    const ok =
      givenBuffer.length === expectedBuffer.length && timingSafeEqual(givenBuffer, expectedBuffer);
    if (!ok) {
      reply.code(401).send({ error: "Unauthorized" });
      return false;
    }
    return true;
  };

  const boolOff = (value: string | undefined): boolean =>
    value !== undefined && ["false", "0", "off", "no"].includes(value.trim().toLowerCase());
  const readStoredBool = (value: string | undefined, fallback: boolean): boolean =>
    value === undefined ? fallback : !boolOff(value);
  const readStoredInt = (
    value: string | undefined,
    min: number,
    max: number,
    fallback: number
  ): number => {
    if (value === undefined) return fallback;
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
  };

  app.get("/api/admin/overview", async (request, reply) => {
    if (!adminAllowed(request, reply)) return reply;
    const stored = store.getSettings();
    return {
      ...service.getLiveStats(),
      pausedSeats: store.countActiveBans(),
      queuePaused: service.isQueuePaused(),
      moderationWords: service.getAdminWordLists(),
      eventLoopLag: loopLag.snapshot(),
      memory: memoryMb(),
      settings: {
        moderationEnabled: readStoredBool(stored.moderation_enabled, config.moderationEnabled),
        strikeLimit: readStoredInt(stored.strike_limit, 1, 20, config.strikeLimit),
        strikeWindowHours: readStoredInt(stored.strike_window_hours, 1, 720, config.strikeWindowHours),
        queuePaused: service.isQueuePaused(),
        autoPauseReports: readStoredInt(stored.auto_pause_reports, 0, 20, config.autoPauseReports),
        autoPauseWindowHours: readStoredInt(stored.auto_pause_window_hours, 1, 168, config.autoPauseWindowHours),
        rateLimitMax: readStoredInt(stored.rate_limit_max, 1, 1000, config.rateLimitMax),
        rateLimitWindowMs: readStoredInt(stored.rate_limit_window_ms, 1000, 600_000, config.rateLimitWindowMs)
      },
      metrics: store.getMetrics(7),
      audit: store.getAudit(50)
    };
  });

  app.get("/api/admin/reports", async (request, reply) => {
    if (!adminAllowed(request, reply)) return reply;
    return { reports: store.getReports() };
  });

  app.get("/api/admin/appeals", async (request, reply) => {
    if (!adminAllowed(request, reply)) return reply;
    return { appeals: store.getAppeals() };
  });

  app.post("/api/admin/appeals/:id", async (request, reply) => {
    if (!adminAllowed(request, reply)) return reply;
    const params = request.params as { id?: string };
    const body = (request.body ?? {}) as { action?: unknown };
    if (!params.id || (body.action !== "lift" && body.action !== "dismiss")) {
      return reply.code(400).send({ error: "action must be lift or dismiss." });
    }
    const result = store.resolveAppeal(params.id, body.action);
    if (!result) return reply.code(404).send({ error: "Appeal not found." });
    store.addAudit("admin", body.action === "lift" ? "appeal.lift" : "appeal.dismiss", {
      appealId: params.id,
      banId: result.banId,
      seatId: result.seatId
    });
    if (body.action === "lift" && result.seatId) service.notifySeatUnbanned(result.seatId);
    return { ok: true };
  });

  app.post(
    "/api/admin/settings",
    {
      bodyLimit: SETTINGS_BODY_LIMIT_BYTES,
      // Authenticate before the body is parsed, so an unauthenticated
      // caller cannot make the server buffer this route's larger body.
      // The handler checks again as defence in depth.
      onRequest: async (request, reply) => {
        adminAllowed(request, reply);
      }
    },
    async (request, reply) => {
      if (!adminAllowed(request, reply)) return reply;
      const body = (request.body ?? {}) as Record<string, unknown>;
      const updates: Record<string, string> = {};
      let wordCounts: { severe: number; abuse: number } | null = null;

      if (body.moderation_enabled !== undefined) {
        if (typeof body.moderation_enabled !== "boolean") {
          return reply.code(400).send({ error: "moderation_enabled must be true or false." });
        }
        updates.moderation_enabled = body.moderation_enabled ? "true" : "false";
      }
      if (body.strike_limit !== undefined) {
        if (!Number.isInteger(body.strike_limit) || (body.strike_limit as number) < 1 || (body.strike_limit as number) > 20) {
          return reply.code(400).send({ error: "strike_limit must be a whole number from 1 to 20." });
        }
        updates.strike_limit = String(body.strike_limit);
      }
      if (body.strike_window_hours !== undefined) {
        if (
          !Number.isInteger(body.strike_window_hours) ||
          (body.strike_window_hours as number) < 1 ||
          (body.strike_window_hours as number) > 720
        ) {
          return reply.code(400).send({ error: "strike_window_hours must be a whole number from 1 to 720." });
        }
        updates.strike_window_hours = String(body.strike_window_hours);
      }
      if (body.queue_paused !== undefined) {
        if (typeof body.queue_paused !== "boolean") {
          return reply.code(400).send({ error: "queue_paused must be true or false." });
        }
        updates.queue_paused = body.queue_paused ? "true" : "false";
      }
      if (body.auto_pause_reports !== undefined) {
        if (!Number.isInteger(body.auto_pause_reports) || (body.auto_pause_reports as number) < 0 || (body.auto_pause_reports as number) > 20) {
          return reply.code(400).send({ error: "auto_pause_reports must be a whole number from 0 to 20." });
        }
        updates.auto_pause_reports = String(body.auto_pause_reports);
      }
      if (body.auto_pause_window_hours !== undefined) {
        if (!Number.isInteger(body.auto_pause_window_hours) || (body.auto_pause_window_hours as number) < 1 || (body.auto_pause_window_hours as number) > 168) {
          return reply.code(400).send({ error: "auto_pause_window_hours must be a whole number from 1 to 168." });
        }
        updates.auto_pause_window_hours = String(body.auto_pause_window_hours);
      }
      if (body.rate_limit_max !== undefined) {
        if (!Number.isInteger(body.rate_limit_max) || (body.rate_limit_max as number) < 1 || (body.rate_limit_max as number) > 1000) {
          return reply.code(400).send({ error: "rate_limit_max must be a whole number from 1 to 1000." });
        }
        updates.rate_limit_max = String(body.rate_limit_max);
      }
      if (body.rate_limit_window_ms !== undefined) {
        if (!Number.isInteger(body.rate_limit_window_ms) || (body.rate_limit_window_ms as number) < 1000 || (body.rate_limit_window_ms as number) > 600000) {
          return reply.code(400).send({ error: "rate_limit_window_ms must be a whole number from 1000 to 600000." });
        }
        updates.rate_limit_window_ms = String(body.rate_limit_window_ms);
      }
      if (body.moderation_words !== undefined) {
        const parsed = validateWordLists(body.moderation_words);
        if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
        updates.moderation_words = JSON.stringify(parsed.lists);
        wordCounts = { severe: parsed.lists.severe.length, abuse: parsed.lists.abuse.length };
      }
      if (Object.keys(updates).length === 0) {
        return reply.code(400).send({ error: "Send at least one setting." });
      }
      for (const [key, value] of Object.entries(updates)) store.setSetting(key, value);
      if (updates.queue_paused === "true") service.pauseQueue();
      const auditDetail: Record<string, unknown> = { ...updates };
      // Keep the audit row short when a large word list changes.
      if (wordCounts) auditDetail.moderation_words = wordCounts;
      store.addAudit("admin", "settings.update", auditDetail);
      return { ok: true, settings: updates };
    }
  );

  const publicDir = resolve(config.publicDir);
  if (existsSync(publicDir)) {
    await app.register(fastifyStatic, {
      root: publicDir,
      prefix: "/",
      cacheControl: false
    });
  }

  // --- WebSocket endpoint: /ws ---------------------------------------------
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const alive = new WeakMap<WebSocket, boolean>();
  const ipConnections = new Map<string, number>();
  const ipAttemptBuckets = new Map<string, TokenBucket>();
  // Overflow buckets for when the per-IP map is full of live entries: new
  // addresses share a bucket instead of evicting an active one's limit.
  const ipAttemptOverflow = new Map<number, { ip: string; bucket: TokenBucket }>();
  let lastIpAttemptSweep = 0;
  let heartbeat: ReturnType<typeof setInterval> | undefined;

  const releaseIp = (ip: string): void => {
    const count = (ipConnections.get(ip) ?? 1) - 1;
    if (count <= 0) ipConnections.delete(ip);
    else ipConnections.set(ip, count);
  };

  const upgradeHandler = (request: IncomingMessage, socket: import("node:stream").Duplex, head: Buffer) => {
    let pathname = "";
    try {
      pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    } catch {
      pathname = "";
    }

    if (pathname !== "/ws") {
      socket.destroy();
      return;
    }

    // Per-IP connection cap. Behind a proxy, set TRUST_PROXY so the real client address is used.
    const ip = clientIp(request);

    // Per-IP upgrade flood control: a small token bucket per address.
    const now = Date.now();
    let hash = 0;
    for (let i = 0; i < ip.length; i += 1) hash = (hash * 31 + ip.charCodeAt(i)) >>> 0;
    const bucketKey = hash % 1024;
    // Sweep idle buckets at most once a minute, independently of whether
    // this request creates a bucket: when every later address finds an
    // existing (shared) bucket, a creation-only sweep would never run and
    // stale primary entries would block new addresses indefinitely. The
    // once-a-minute bound keeps overflow retries from rescanning all
    // 5,000 primary entries on every request.
    if (
      now - lastIpAttemptSweep >= 60_000 &&
      (ipAttemptBuckets.size >= 5000 || ipAttemptOverflow.size > 0)
    ) {
      lastIpAttemptSweep = now;
      for (const [key, bucket] of ipAttemptBuckets) {
        if (bucket.idleFor(now) > 10 * 60 * 1000) ipAttemptBuckets.delete(key);
      }
      for (const [key, entry] of ipAttemptOverflow) {
        if (entry.bucket.idleFor(now) > 10 * 60 * 1000) ipAttemptOverflow.delete(key);
      }
    }
    // An existing overflow bucket is reused regardless of primary-map
    // size, even by a colliding address that is not its recorded owner:
    // that address may already have spent tokens from the shared bucket
    // while the primary map was full, and handing it a fresh primary
    // bucket once capacity frees would discard that spent quota before
    // refill. The idle sweep above is what eventually expires the entry.
    const overflow = ipAttemptOverflow.get(bucketKey);
    let attempts = ipAttemptBuckets.get(ip) ?? overflow?.bucket;
    if (!attempts) {
      attempts = new TokenBucket(
        config.perIpRateMax,
        config.perIpRateMax / config.perIpRateWindowMs,
        now
      );
      if (ipAttemptBuckets.size >= 5000) {
        ipAttemptOverflow.set(bucketKey, { ip, bucket: attempts });
      } else {
        ipAttemptBuckets.set(ip, attempts);
      }
    }
    if (!attempts.take(now)) {
      app.log.warn({ ip }, "ws upgrade rate limited");
      socket.write("HTTP/1.1 429 Too Many Requests\r\nRetry-After: 1\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    if ((ipConnections.get(ip) ?? 0) >= config.perIpMaxConnections) {
      app.log.warn({ ip }, "ws connection cap reached");
      socket.write("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    // Browsers always send Origin. Reject a page from another site that opens our socket.
    const origin = request.headers.origin;
    if (origin) {
      let originHost = "";
      try {
        originHost = new URL(origin).host;
      } catch {
        originHost = "";
      }
      if (!originHost || originHost !== request.headers.host) {
        app.log.warn({ ip }, "ws origin rejected");
        socket.destroy();
        return;
      }
    }

    ipConnections.set(ip, (ipConnections.get(ip) ?? 0) + 1);
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      releaseIp(ip);
    };
    // handleUpgrade destroys the socket without calling the callback when the
    // handshake is invalid (for example, no Sec-WebSocket-Key). Listening on the
    // raw socket too makes sure a failed handshake gives its slot back.
    socket.once("close", release);

    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.once("close", release);
      wss.emit("connection", ws, request);
    });
  };
  app.server.on("upgrade", upgradeHandler);

  wss.on("connection", (ws: WebSocket, request: IncomingMessage) => {
    alive.set(ws, true);
    ws.on("pong", () => alive.set(ws, true));

    let state: ConnectionState | undefined;
    const connection: Connection = {
      id: randomUUID(),
      ip: clientIp(request),
      // Live view for the service: a queued session that sends
      // nothing more still drops out of matching while it drains.
      get credentialDraining() {
        return hasPendingCredentialClose(ws);
      },
      // Terminal from the moment a close is issued or deferred,
      // including after a credential drain finishes and its close
      // is sent: the session must not become eligible again during
      // the closing handshake.
      get closing() {
        return closingSockets.has(ws) || ws.readyState !== ws.OPEN;
      },
      canQueue: (frameBytes) => socketCanQueue(ws, frameBytes),
      send: (payload) => {
        const sent = sendSocket(ws, payload);
        // Tell the service as soon as this socket starts draining a
        // queued credential, so it never closes the socket early (for
        // example on a frame flood) and loses that credential.
        if (state && hasPendingCredentialClose(ws)) {
          state.credentialDraining = true;
        }
        return sent;
      },
      close: (code, reason) => {
        // While a credential drains, the requested close is recorded
        // and sent once the backlog empties, with its own code: a
        // replaced session still ends 4001 and a signed-out device
        // 4003, instead of both collapsing into a retryable 4008.
        if (deferCredentialClose(ws, code, reason)) return;
        markSocketClosing(ws);
        try {
          ws.close(code, reason);
        } catch {
          // The socket may already be closed.
        }
      }
    };

    const attached: ConnectionState = service.attach(connection);
    state = attached;
    // Withdraw presence as soon as this socket turns terminal,
    // even when the drain or close starts from a direct sendSocket
    // call rather than through the service.
    terminalListeners.set(ws, () => service.noteConnectionTerminal(attached));

    ws.on("message", (data, isBinary) => {
      // Monotonic: once draining, always terminal until detach.
      // Clearing the flag when the drain poll removes its entry
      // would make the session eligible again mid-handshake.
      if (hasPendingCredentialClose(ws)) attached.credentialDraining = true;
      routeInboundFrame(ws, data.toString(), isBinary, (raw) =>
        service.handleRaw(attached, raw)
      );
    });

    ws.on("close", () => service.detach(attached));
    ws.on("error", () => {
      // A close event follows and runs detach.
    });
  });

  heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      // A socket draining a queued credential is closed by
      // scheduleCredentialClose once its backlog empties (or at its
      // deadline). Its ping would sit behind that backlog, so the
      // heartbeat must not terminate it for a pong it cannot send yet.
      if (hasPendingCredentialClose(ws) || closingSockets.has(ws)) {
        alive.set(ws, true);
        continue;
      }
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }
  }, 30_000);
  heartbeat.unref?.();

  // preClose runs before Fastify waits for open connections. Upgraded
  // WebSockets are not tracked by the HTTP server, so they must be ended here
  // or app.close() would wait on them forever.
  app.addHook("preClose", async () => {
    loopLag.stop();
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = undefined;
    }
    app.server.off("upgrade", upgradeHandler);
    for (const ws of wss.clients) {
      // Teardown ends every socket now; its allowance timer must
      // not outlive the server that armed it.
      clearOversizedFrameAllowance(ws);
      try {
        ws.terminate();
      } catch {
        // Already closed.
      }
    }
    wss.close();
    service.shutdown();
  });

  app.addHook("onClose", async () => {
    app.server.closeAllConnections?.();
    store.close();
  });

  return { app, store, service, config, sockets: wss.clients };
}
