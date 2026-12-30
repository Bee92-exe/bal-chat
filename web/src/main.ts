import "@fontsource-variable/fraunces";
import "@fontsource-variable/instrument-sans";
import "./styles.css";
import type {
  ClientMessage,
  FriendRequestView,
  FriendView,
  LeftReason,
  MessageView,
  ReportCategory,
  ServerMessage
} from "../../src/protocol.js";
import { mixPowTable } from "../../src/pow.js";

type View = "idle" | "searching" | "chat";
type NetState = "connecting" | "online" | "reconnecting" | "replaced" | "limited";
type MessageStatus = "pending" | "sent" | "failed";
type BannerMode = "" | "find" | "reconnect";
type ThemeSetting = "light" | "dusk" | "system";

interface UserSettings {
  theme: ThemeSetting;
  sound: boolean;
  notify: boolean;
  saveChats: boolean;
}

interface SavedChatMessage {
  from: "you" | "them";
  text: string;
  createdAt: number;
  // Server message id when known, so merging a partial replay
  // into an existing archive can tell the same message apart
  // from a repeated text. Absent in archives saved before this.
  id?: string;
  // Server sequence within the chat when known, so the archive
  // keeps the displayed order even if the server clock stepped
  // backward between messages. Absent in older archives.
  seq?: number;
}

interface SavedChatEntry {
  chatId: string;
  updatedAt: number;
  ended: boolean;
  messages: SavedChatMessage[];
}

interface FriendsState {
  friends: FriendView[];
  incoming: FriendRequestView[];
  outgoing: FriendRequestView[];
  invites: FriendRequestView[];
}

interface PendingUndo {
  seatId: string;
  label: string;
  timer: number;
}

interface UiMessage {
  key: string;
  serverId?: string;
  clientMsgId?: string;
  from: "you" | "them";
  text: string;
  createdAt: number;
  seq?: number;
  status: MessageStatus;
  /** Set when the server or transport will never accept this message (for example, too large). */
  permanent?: boolean;
  /**
   * Set when this entry first reached the page as resumed
   * history rather than as a live message. A replay chunk can
   * arrive after the user asks to clear the saved archive, and
   * its messages are history from before that click even though
   * they were received after it, so a save submitted after the
   * click must be able to tell them apart from live messages
   * that genuinely arrived after the click (see writeSavedChat).
   */
  replayed?: boolean;
  order: number;
}

interface AppState {
  view: View;
  net: NetState;
  online: number;
  token: string | null;
  chatId: string | null;
  // Chat whose resumed history is still arriving in chunks.
  historyIncompleteFor: string | null;
  partnerPresent: boolean;
  chatEnded: boolean;
  endedReason: "left" | "timeout" | null;
  messages: UiMessage[];
  partnerTyping: boolean;
  notice: string;
  maxMessageLength: number;
  maxRawMessageLength: number;
  reportSnapshotEnabled: boolean;
  bannedUntil: number | null;
  appealSent: boolean;
  seatToken: string | null;
  friends: FriendsState;
  settings: UserSettings;
}

const TOKEN_KEY = "bal_token";
const SEAT_KEY = "bal_seat";
const SETTINGS_KEY = "bal_settings";
const SAVED_CHATS_KEY = "bal_saved_chats";
const SAVED_CHATS_LOCK = "bal_saved_chats_lock";
const SAVED_CHATS_EPOCH_KEY = "bal_saved_chats_epoch";
const SAVED_CHAT_LIMIT = 20;
const DEFAULT_MAX_LENGTH = 500;
const DEFAULT_MAX_RAW_LENGTH = 16 * 1024;
const PENDING_RETRY_MS = 6000;
const HEARTBEAT_MS = 25_000;
const END_CONFIRM_MS = 3000;
const BASE_TITLE = "BAL-Chat — Say something to a stranger";

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing page element #${id}`);
  return node as T;
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    // Private mode or quota limits can block storage. The feature stays in memory for this page load.
    return false;
  }
}

function removeStorage(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Nothing to clear when storage is blocked.
  }
}

function loadSettings(): UserSettings {
  const defaults: UserSettings = { theme: "light", sound: false, notify: false, saveChats: false };
  const raw = readStorage(SETTINGS_KEY);
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as Partial<Record<keyof UserSettings, unknown>>;
    return {
      theme: parsed.theme === "dusk" || parsed.theme === "system" ? parsed.theme : "light",
      sound: parsed.sound === true,
      notify: parsed.notify === true,
      saveChats: parsed.saveChats === true
    };
  } catch {
    return defaults;
  }
}

function loadSavedChats(): SavedChatEntry[] {
  const raw = readStorage(SAVED_CHATS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is SavedChatEntry =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as SavedChatEntry).chatId === "string" &&
          Array.isArray((entry as SavedChatEntry).messages)
      )
      .slice(0, SAVED_CHAT_LIMIT);
  } catch {
    return [];
  }
}

const refs = {
  friendsBtn: byId<HTMLButtonElement>("friendsBtn"),
  friendCount: byId<HTMLSpanElement>("friendCount"),
  settingsBtn: byId<HTMLButtonElement>("settingsBtn"),
  friendBtn: byId<HTMLButtonElement>("friendBtn"),
  friendsDialog: byId<HTMLDialogElement>("friendsDialog"),
  friendsBody: byId<HTMLDivElement>("friendsBody"),
  friendsNote: byId<HTMLParagraphElement>("friendsNote"),
  friendsClose: byId<HTMLButtonElement>("friendsClose"),
  undoBar: byId<HTMLDivElement>("undoBar"),
  undoText: byId<HTMLSpanElement>("undoText"),
  undoBtn: byId<HTMLButtonElement>("undoBtn"),
  invitePanel: byId<HTMLDivElement>("invitePanel"),
  inviteText: byId<HTMLParagraphElement>("inviteText"),
  inviteAccept: byId<HTMLButtonElement>("inviteAccept"),
  inviteDecline: byId<HTMLButtonElement>("inviteDecline"),
  logoutOthersBtn: byId<HTMLButtonElement>("logoutOthersBtn"),
  settingsDialog: byId<HTMLDialogElement>("settingsDialog"),
  settingsClose: byId<HTMLButtonElement>("settingsClose"),
  themeSelect: byId<HTMLSelectElement>("themeSelect"),
  soundToggle: byId<HTMLInputElement>("soundToggle"),
  notifyToggle: byId<HTMLInputElement>("notifyToggle"),
  notifyStatus: byId<HTMLParagraphElement>("notifyStatus"),
  saveChatsToggle: byId<HTMLInputElement>("saveChatsToggle"),
  backupCreateBtn: byId<HTMLButtonElement>("backupCreateBtn"),
  backupCode: byId<HTMLParagraphElement>("backupCode"),
  backupInput: byId<HTMLInputElement>("backupInput"),
  backupRedeemBtn: byId<HTMLButtonElement>("backupRedeemBtn"),
  backupStatus: byId<HTMLParagraphElement>("backupStatus"),
  savedChats: byId<HTMLDivElement>("savedChats"),
  clearChatsBtn: byId<HTMLButtonElement>("clearChatsBtn"),
  savedChatsStatus: byId<HTMLParagraphElement>("savedChatsStatus"),
  netStatus: byId<HTMLSpanElement>("netStatus"),
  netLabel: byId<HTMLSpanElement>("netLabel"),
  headerOnline: byId<HTMLSpanElement>("headerOnline"),
  threadFigure: byId<HTMLElement>("threadFigure"),
  threadStatus: byId<HTMLSpanElement>("threadStatus"),
  stage: byId<HTMLElement>("stage"),
  stageNote: byId<HTMLSpanElement>("stageNote"),
  screenIdle: byId<HTMLElement>("screenIdle"),
  screenSearching: byId<HTMLElement>("screenSearching"),
  screenChat: byId<HTMLElement>("screenChat"),
  findBtn: byId<HTMLButtonElement>("findBtn"),
  cancelBtn: byId<HTMLButtonElement>("cancelBtn"),
  idleActions: byId<HTMLDivElement>("idleActions"),
  idleNotice: byId<HTMLParagraphElement>("idleNotice"),
  banPanel: byId<HTMLDivElement>("banPanel"),
  banText: byId<HTMLParagraphElement>("banText"),
  appealForm: byId<HTMLFormElement>("appealForm"),
  appealInput: byId<HTMLTextAreaElement>("appealInput"),
  appealBtn: byId<HTMLButtonElement>("appealBtn"),
  appealStatus: byId<HTMLParagraphElement>("appealStatus"),
  idlePresence: byId<HTMLParagraphElement>("idlePresence"),
  searchingPresence: byId<HTMLParagraphElement>("searchingPresence"),
  partnerDot: byId<HTMLSpanElement>("partnerDot"),
  partnerStatus: byId<HTMLParagraphElement>("partnerStatus"),
  reportBtn: byId<HTMLButtonElement>("reportBtn"),
  blockBtn: byId<HTMLButtonElement>("blockBtn"),
  endBtn: byId<HTMLButtonElement>("endBtn"),
  chatBanner: byId<HTMLDivElement>("chatBanner"),
  bannerText: byId<HTMLParagraphElement>("bannerText"),
  bannerAction: byId<HTMLButtonElement>("bannerAction"),
  messages: byId<HTMLDivElement>("messages"),
  emptyChat: byId<HTMLDivElement>("emptyChat"),
  typingLine: byId<HTMLParagraphElement>("typingLine"),
  composer: byId<HTMLFormElement>("composer"),
  composerNotice: byId<HTMLParagraphElement>("composerNotice"),
  messageInput: byId<HTMLTextAreaElement>("messageInput"),
  sendBtn: byId<HTMLButtonElement>("sendBtn"),
  charCount: byId<HTMLSpanElement>("charCount"),
  reportDialog: byId<HTMLDialogElement>("reportDialog"),
  reportForm: byId<HTMLFormElement>("reportForm"),
  reportCategory: byId<HTMLSelectElement>("reportCategory"),
  reportNote: byId<HTMLTextAreaElement>("reportNote"),
  reportSnapshotRow: byId<HTMLLabelElement>("reportSnapshotRow"),
  reportSnapshot: byId<HTMLInputElement>("reportSnapshot"),
  reportSnapshotHelp: byId<HTMLParagraphElement>("reportSnapshotHelp"),
  reportCancel: byId<HTMLButtonElement>("reportCancel")
};

function readStoredToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function saveToken(token: string): void {
  try {
    sessionStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Private mode can block storage. The in-memory token still works for this page load.
  }
}

const state: AppState = {
  view: "idle",
  net: "connecting",
  online: 0,
  token: readStoredToken(),
  chatId: null,
  historyIncompleteFor: null,
  partnerPresent: false,
  chatEnded: false,
  endedReason: null,
  messages: [],
  partnerTyping: false,
  notice: "",
  maxMessageLength: DEFAULT_MAX_LENGTH,
  maxRawMessageLength: DEFAULT_MAX_RAW_LENGTH,
  reportSnapshotEnabled: false,
  bannedUntil: null,
  appealSent: false,
  seatToken: readStorage(SEAT_KEY),
  friends: { friends: [], incoming: [], outgoing: [], invites: [] },
  settings: loadSettings()
};

let savedChats: SavedChatEntry[] = loadSavedChats();
// Transcript of a chat that left the screen while its history
// replay was still arriving (the recipient left, blocked, or
// reported, or a reconnect found the chat ended). The remaining
// chunks arrive marked ended and merge into this buffer and the
// saved archive instead of reopening the chat.
let endedReplay: { chatId: string; messages: UiMessage[] } | null = null;
// Chats whose storage write failed, or whose write could not be
// made atomic across tabs, stay in memory until a later write
// stores them durably. The cache is capped like the archive
// itself, and each entry carries the archive epoch it belongs
// to: clearing the archive in any tab starts a new epoch, so a
// cached entry from before the clear is dropped instead of
// resurrecting cleared chats on this tab's next write.
const unsavedChats = new Map<
  string,
  { entry: SavedChatEntry; epoch: string | null }
>();
let savedChatsEpoch: string | null = readStorage(SAVED_CHATS_EPOCH_KEY);
// A clear requested in this tab whose locked callback has not
// run yet. The epoch only changes when that callback runs, so a
// save submitted after the click -- a new match and message
// arriving while the archive lock is occupied -- still carries
// the old epoch and would look exactly like a pre-clear
// snapshot to the epoch check in writeSavedChat. Recording
// which chats and messages already existed at click time lets
// that check tell the two apart: messages that arrived after
// the click are a new save and are kept, while the recorded
// ones belong to the cleared archive and stay rejected.
interface PendingSavedChatsClear {
  epochBefore: string | null;
  existingChatIds: Set<string>;
  // Identity counts of the messages on screen and in the
  // ended-replay buffer at click time, by server id and by the
  // sender/text/time fallback, so a repeated text is counted
  // with multiplicity instead of collapsing into one entry.
  existingMessages: Map<string, number>;
  // Server ids of live messages that arrived after the click.
  // One can later be repeated to this page as resumed history
  // (the chat left the screen and was resumed), which would
  // otherwise make it look like cleared history arriving late.
  liveMessageIds: Set<string>;
}
let pendingSavedChatsClear: PendingSavedChatsClear | null = null;
// Replayed messages a write omitted because a clear landed
// ahead of it, by chat. The omission outlives that write: the
// epoch transition drops the ended-replay buffer, so a later
// chunk's snapshot no longer carries the omitted message, and
// acknowledging that later chunk would release the server's
// whole retained replay -- acknowledgements are cumulative --
// including the message this page never stored. A write for
// the chat therefore resolves false while any omitted id is
// still missing from the stored archive, and only a write
// that verifiably stores every omitted id (a fresh replay
// after reconnect carries them again) clears the record. A
// clear does not clear this map; that is the point of it.
const omittedReplayByChat = new Map<string, Set<string>>();

function recordOmittedReplayMessages(
  chatId: string,
  messageIds: Iterable<string>
): void {
  const ids = [...messageIds];
  if (ids.length === 0) return;
  const existing = omittedReplayByChat.get(chatId);
  if (existing) {
    for (const id of ids) existing.add(id);
    return;
  }
  omittedReplayByChat.set(chatId, new Set(ids));
  // Bound the record like the archive itself; the oldest
  // chat's omission is the one whose retained replay is
  // closest to expiring on the server anyway.
  while (omittedReplayByChat.size > SAVED_CHAT_LIMIT) {
    const oldest = omittedReplayByChat.keys().next().value;
    if (oldest === undefined) break;
    omittedReplayByChat.delete(oldest);
  }
}
// The saved-chat archive is one localStorage value that every
// tab reads, merges into, and rewrites whole, so each
// read-merge-write must be atomic across tabs and take its turn
// in operation-call order (see runSavedChatsWrite): without
// that, a tab that read the archive before a replay chunk was
// saved can write its stale copy back over the acknowledged
// prefix, and the server would already have released its
// retained replay.
let friendRequestPending = false;
let knownIncomingIds: Set<string> | null = null;
let pendingUndo: PendingUndo | null = null;
let audioContext: AudioContext | null = null;

let ws: WebSocket | null = null;
let reconnectTimer: number | null = null;
let reconnectAttempt = 0;
let heartbeatTimer: number | null = null;
let gotReadyThisSocket = false;
let hasConnectedOnce = false;

const pendingTimers = new Map<string, number>();
let noticeTimer: number | null = null;
let orderCounter = 0;
let unreadCount = 0;

let endArmed = false;
let endArmTimer: number | null = null;

let blockArmed = false;
let blockArmTimer: number | null = null;
let banExpiryTimer: number | null = null;

let typingActive = false;
let typingStopTimer: number | null = null;
let lastTypingSentAt = 0;

const timeFormatter = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit"
});

function nextOrder(): number {
  orderCounter += 1;
  return orderCounter;
}

function frameBytes(message: ClientMessage): number {
  return new TextEncoder().encode(JSON.stringify(message)).length;
}

function socketSend(message: ClientMessage): boolean {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(message));
    return true;
  } catch {
    return false;
  }
}

// --- Socket and reconnect ---------------------------------------------------

function clearReconnectTimer(): void {
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function stopHeartbeat(): void {
  if (heartbeatTimer !== null) {
    window.clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function startHeartbeat(socket: WebSocket): void {
  stopHeartbeat();
  heartbeatTimer = window.setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify({ type: "ping", t: Date.now() }));
    } catch {
      // The close handler will reconnect.
    }
  }, HEARTBEAT_MS);
}

function sendHello(socket: WebSocket, pow?: string): void {
  const hello: ClientMessage = {
    type: "hello",
    // This client merges chunked resumed history; declaring it
    // lets the server pace a large replay instead of sending the
    // whole window in one frame.
    historyChunks: true,
    ...(state.token ? { token: state.token } : {}),
    ...(state.seatToken ? { seatToken: state.seatToken } : {}),
    ...(pow ? { pow } : {})
  };
  socket.send(JSON.stringify(hello));
}

function digestHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

// Bot check: memory-mixed proof of work, the same mix as src/pow.ts.
async function powDigestHex(challenge: string, nonce: string): Promise<string> {
  const encoder = new TextEncoder();
  const seed = await crypto.subtle.digest("SHA-256", encoder.encode(`${challenge}:${nonce}`));
  const mixed = new Uint8Array(32);
  mixed.set(mixPowTable(new Uint8Array(seed)));
  const finalDigest = await crypto.subtle.digest("SHA-256", mixed.buffer);
  return digestHex(finalDigest);
}

// The server caps BOT_CHECK_DIFFICULTY at 6 (src/config.ts). Clamp here too, so a
// malformed challenge frame cannot make the page build a huge prefix or hang.
const MAX_BOT_CHECK_DIFFICULTY = 6;
const MAX_CHALLENGE_LENGTH = 128;
const ZERO_PREFIXES = ["", "0", "00", "000", "0000", "00000", "000000"];

// Find a nonce so the final digest starts with the needed hex zeros.
// Returns null when shouldStop asks to give up (the socket closed or was replaced).
async function solveChallenge(
  challenge: string,
  difficulty: number,
  shouldStop: () => boolean
): Promise<string | null> {
  const level = Number.isInteger(difficulty)
    ? Math.max(0, Math.min(MAX_BOT_CHECK_DIFFICULTY, difficulty))
    : 0;
  const prefix = ZERO_PREFIXES[level] ?? "";
  for (let nonce = 0; ; nonce += 1) {
    if (shouldStop()) return null;
    if ((await powDigestHex(challenge, String(nonce))).startsWith(prefix)) return String(nonce);
  }
}

async function answerChallenge(challenge: string, difficulty: number): Promise<void> {
  const socket = ws;
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  if (
    typeof challenge !== "string" ||
    challenge.length === 0 ||
    challenge.length > MAX_CHALLENGE_LENGTH
  ) {
    return;
  }
  const pow = await solveChallenge(
    challenge,
    difficulty,
    () => ws !== socket || socket.readyState !== WebSocket.OPEN
  );
  if (pow === null) return;
  if (ws !== socket || socket.readyState !== WebSocket.OPEN) return;
  sendHello(socket, pow);
}

function scheduleReconnect(): void {
  clearReconnectTimer();
  const delay = Math.min(8000, 500 * 2 ** reconnectAttempt);
  reconnectAttempt += 1;
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
}

function connect(): void {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

  clearReconnectTimer();
  setNet(hasConnectedOnce ? "reconnecting" : "connecting");
  gotReadyThisSocket = false;

  const scheme = window.location.protocol === "https:" ? "wss" : "ws";
  const socket = new WebSocket(`${scheme}://${window.location.host}/ws`);
  ws = socket;

  socket.addEventListener("open", () => {
    if (ws !== socket) return;
    reconnectAttempt = 0;
    sendHello(socket);
    startHeartbeat(socket);
  });

  socket.addEventListener("message", (event) => {
    if (ws !== socket) return;
    let message: ServerMessage;
    try {
      message = JSON.parse(String(event.data)) as ServerMessage;
    } catch {
      return;
    }
    handleServerMessage(message);
  });

  socket.addEventListener("close", (event) => {
    if (ws !== socket) return;
    ws = null;
    stopHeartbeat();
    state.partnerTyping = false;

    if (event.code === 4001) {
      setNet("replaced");
      return;
    }

    if (event.code === 4029) {
      failPendingMessages();
      setNet("limited");
      return;
    }

    if (event.code === 1009) {
      // The frame exceeded the server's transport limit. Never replay it after reconnect.
      failPendingMessages(true);
      showNotice("That message is too long to send. Shorten it and try again.");
    }

    setNet("reconnecting");
    scheduleReconnect();
  });

  socket.addEventListener("error", () => {
    // The close handler owns reconnect logic.
  });
}

function manualReconnect(): void {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  clearReconnectTimer();
  reconnectAttempt = 0;
  connect();
}

function setNet(net: NetState): void {
  if (state.net === net) return;
  state.net = net;
  renderChrome();
}

// --- Server messages --------------------------------------------------------

function handleServerMessage(message: ServerMessage): void {
  switch (message.type) {
    case "ready":
      onReady(message);
      break;
    case "challenge":
      void answerChallenge(message.challenge, message.difficulty);
      break;
    case "online":
      state.online = message.count;
      renderChrome();
      break;
    case "resumed":
      onResumed(message);
      break;
    case "searching":
      // A matched frame could not be delivered and that chat was
      // rolled back: clear exactly that chat (partner_left kept it
      // on screen as ended) before restoring the searching view,
      // or this frame would be ignored and the page would stay on
      // a chat the server no longer has.
      if (message.recoveredChatId && state.chatId === message.recoveredChatId) {
        resetChatState();
      }
      if (state.chatId === null && state.view !== "searching") setView("searching");
      break;
    case "idle":
      if (state.view === "searching") setView("idle");
      break;
    case "matched":
      onMatched(message.chatId);
      break;
    case "message":
      onIncoming(message.message);
      break;
    case "ack":
      onAck(message);
      break;
    case "typing":
      state.partnerTyping = message.on && state.partnerPresent && !state.chatEnded;
      renderChrome();
      break;
    case "partner_away":
      state.partnerPresent = false;
      state.partnerTyping = false;
      renderAll(false);
      break;
    case "partner_back":
      state.partnerPresent = true;
      state.chatEnded = false;
      state.endedReason = null;
      renderAll(false);
      if (state.view === "chat" && canChat()) refs.messageInput.focus();
      break;
    case "partner_left":
      state.partnerPresent = false;
      state.partnerTyping = false;
      state.chatEnded = true;
      state.endedReason = message.reason;
      void persistCurrentChat(true);
      failPendingMessages();
      stopTyping();
      disarmEnd();
      disarmBlock();
      renderAll(true);
      break;
    case "left":
      onLeft(message.reason);
      break;
    case "banned":
      onBanned(message.until);
      break;
    case "appeal_received":
      state.appealSent = true;
      renderChrome();
      break;
    case "friends": {
      const incomingIds = new Set(message.incoming.map((request) => request.seatId));
      if (knownIncomingIds) {
        for (const request of message.incoming) {
          if (!knownIncomingIds.has(request.seatId) && !refs.friendsDialog.open) {
            showNotice(`New friend request from ${request.label}. Open Friends to answer.`);
          }
        }
      }
      knownIncomingIds = incomingIds;
      state.friends = {
        friends: message.friends,
        incoming: message.incoming,
        outgoing: message.outgoing,
        invites: message.invites
      };
      renderFriends();
      break;
    }
    case "invite_answered":
      showNotice(
        message.accepted
          ? `${message.label} accepted your invite.`
          : `${message.label} declined your invite.`
      );
      break;
    case "seat_logout_done":
      refs.backupStatus.textContent = "Other devices were signed out of this seat.";
      break;
    case "unbanned":
      state.bannedUntil = null;
      state.appealSent = false;
      renderAll(false);
      showNotice("Your pause was lifted. You can find someone again.");
      break;
    case "backup_code":
      refs.backupCode.textContent = message.code;
      refs.backupCode.hidden = false;
      refs.backupStatus.textContent = "New code created. Save it now. It replaces any older code.";
      break;
    case "seat_restored":
      state.seatToken = message.seatToken;
      writeStorage(SEAT_KEY, message.seatToken);
      refs.backupCode.textContent = "";
      refs.backupCode.hidden = true;
      refs.backupInput.value = "";
      state.bannedUntil = typeof message.bannedUntil === "number" ? message.bannedUntil : null;
      state.appealSent = false;
      if (banExpiryTimer !== null) {
        window.clearTimeout(banExpiryTimer);
        banExpiryTimer = null;
      }
      if (state.bannedUntil !== null) scheduleBanExpiry(state.bannedUntil);
      refs.backupStatus.textContent = "Seat restored. Your friends are back.";
      showNotice("Seat restored. Your friends are back.");
      renderAll(false);
      break;
    case "pong":
      break;
    case "error":
      onError(message);
      break;
  }
}

function onReady(message: Extract<ServerMessage, { type: "ready" }>): void {
  if (!gotReadyThisSocket) {
    state.token = message.token;
    saveToken(message.token);
  }
  gotReadyThisSocket = true;
  hasConnectedOnce = true;
  reconnectAttempt = 0;
  clearReconnectTimer();
  setNet("online");

  if (message.seatToken) {
    state.seatToken = message.seatToken;
    writeStorage(SEAT_KEY, message.seatToken);
  }

  state.bannedUntil = message.bannedUntil ?? null;
  state.appealSent = false;
  if (state.bannedUntil !== null) scheduleBanExpiry(state.bannedUntil);

  if (!message.activeChat) {
    // The old chat ended while this page was offline, or this is a fresh session.
    resetChatState();
    if (state.view !== "idle") setView("idle");
    else renderAll(true);
    return;
  }

  // The server sends "resumed" next. It rebuilds the chat with the saved history.
  renderChrome();
}

function onResumed(message: Extract<ServerMessage, { type: "resumed" }>): void {
  // The acknowledgement for this chunk must go out on the socket
  // that received it, and only while that socket is still the
  // current one. Persistence can wait behind another tab's
  // archive lock while this page reconnects; acknowledging then,
  // on the replacement socket, would confirm a fresh replay
  // chunk whose own messages are not stored yet, and the server
  // would release history this page has not durably saved. A
  // suppressed acknowledgement is safe: the chunk stays
  // unacknowledged and is resent on the next hello.
  const receivingSocket = ws;
  const previousChatId = state.chatId;
  const keepLocal = previousChatId !== null && previousChatId === message.chatId;

  // Chunks of a replay whose chat already ended, arriving after
  // that chat left the screen: merge them into the retained
  // transcript and the saved archive only. They must not reopen
  // the chat, replace a newer one, or interrupt searching.
  if (message.ended && !keepLocal) {
    // Acknowledge only once the chunk is safely stored when chat
    // saving is on: acknowledging a chunk whose archive write
    // failed would release the server's retained replay, and a
    // reload would lose the transcript for good. Withholding the
    // acknowledgement keeps it recoverable on the next hello,
    // subject to the server's expiry and eviction limits.
    void mergeEndedReplayChunk(message).then((persisted) => {
      if (persisted && ws === receivingSocket) ackHistoryChunk(message);
    });
    return;
  }

  // A continuation only completes the replay its first chunk
  // started, on the chat still on screen. One for a chat already
  // left or replaced must not reopen or replace the current view.
  if (message.continuation && !keepLocal) return;

  if (!keepLocal) clearPendingTimers();

  // A message this page already held as a live entry keeps
  // that origin when a later resume repeats it as history:
  // only entries first seen in a replay chunk are replayed.
  const liveIds = new Set(
    keepLocal
      ? state.messages
          .filter((entry) => !entry.replayed && entry.serverId !== undefined)
          .map((entry) => entry.serverId as string)
      : []
  );
  const historyItems: UiMessage[] = message.messages.map((entry) => ({
    key: `srv:${entry.id}`,
    serverId: entry.id,
    clientMsgId: entry.clientMsgId,
    from: entry.from,
    text: entry.text,
    createdAt: entry.createdAt,
    seq: entry.seq,
    status: "sent",
    replayed: !liveIds.has(entry.id),
    order: nextOrder()
  }));

  const ownClientIds = new Set(
    message.messages
      .filter((entry) => entry.from === "you" && typeof entry.clientMsgId === "string")
      .map((entry) => entry.clientMsgId as string)
  );

  // A continuation chunk merges into the history already shown;
  // a fresh resume replaces it, keeping only unsent local entries.
  const continuation =
    keepLocal &&
    (message.continuation || state.historyIncompleteFor === message.chatId);
  const historyIds = new Set(historyItems.map((entry) => entry.serverId));
  const leftovers = keepLocal
    ? state.messages.filter(
        (entry) =>
          (continuation &&
            entry.serverId !== undefined &&
            !historyIds.has(entry.serverId)) ||
          (entry.from === "you" &&
            entry.status !== "sent" &&
            typeof entry.clientMsgId === "string" &&
            !ownClientIds.has(entry.clientMsgId))
      )
    : [];

  // The partner may have ended the chat between chunks; the
  // remaining replay still completes the transcript, but it must
  // not resurrect the ended chat as live.
  const wasEnded = Boolean(message.ended) || (continuation && state.chatEnded);
  const endedReason = wasEnded ? (state.endedReason ?? "left") : null;

  state.chatId = message.chatId;
  state.historyIncompleteFor = message.moreHistory ? message.chatId : null;
  state.partnerPresent = wasEnded ? false : message.partnerPresent;
  state.chatEnded = wasEnded;
  state.endedReason = endedReason;
  // A continuation chunk only completes the replay; a typing
  // notification that arrived between chunks is still live, and
  // the next one is throttled, so clearing it here would hide
  // the indicator while the partner is still typing. A fresh
  // resume, an ended chat, or an absent partner clears it.
  state.partnerTyping =
    continuation && !wasEnded && message.partnerPresent
      ? state.partnerTyping
      : false;
  state.messages = sortMessages([...historyItems, ...leftovers]);
  if (!keepLocal) state.notice = "";
  if (!continuation) {
    // Fresh-resume resets only. A later chunk arriving while the
    // user is composing a report, arming Block, or using Friends
    // must not interrupt what they started after the first chunk.
    friendRequestPending = false;
    disarmBlock();
    closeReportDialog();
    if (refs.friendsDialog.open) refs.friendsDialog.close();
  }

  setView("chat");

  // Archive every chunk, not only the final one: while chunks are
  // still arriving, persistCurrentChat merges the partial history
  // into the archive instead of replacing it, and the final chunk
  // persists the completed transcript.
  const persisted = persistCurrentChat(state.chatEnded);

  // Anything still pending was not confirmed before the drop. Resend it with the same clientMsgId.
  const pending = state.messages.filter((entry) => entry.from === "you" && entry.status === "pending");
  for (const entry of pending) transmit(entry);

  // The chunk is merged, so the server can stop retaining it for a
  // reconnect — but only once it is safely stored when chat
  // saving is on. Acknowledging a chunk that lives only in page
  // memory, or whose archive write failed, would release the
  // server's retained replay; a reload before a later save would
  // then lose that part of the transcript even though the server
  // still had it. Withholding the acknowledgement keeps it
  // recoverable on the next hello, subject to the server's expiry
  // and eviction limits. A chunk that was not merged above is not
  // acknowledged either and will be sent again.
  void persisted.then((durable) => {
    if (durable && ws === receivingSocket) ackHistoryChunk(message);
  });
}

/**
 * Confirm a resumed-history chunk was received and merged. The
 * server retains an ended chat's replay until the final chunk is
 * acknowledged, because queueing a chunk on a socket does not
 * prove this page got it.
 */
function ackHistoryChunk(
  message: Extract<ServerMessage, { type: "resumed" }>
): void {
  if (typeof message.chunk !== "number") return;
  socketSend({
    type: "history_ack",
    chatId: message.chatId,
    chunk: message.chunk
  });
}

function onMatched(chatId: string): void {
  clearPendingTimers();
  state.chatId = chatId;
  state.historyIncompleteFor = null;
  state.partnerPresent = true;
  state.chatEnded = false;
  state.endedReason = null;
  state.partnerTyping = false;
  state.messages = [];
  state.notice = "";
  friendRequestPending = false;
  disarmEnd();
  disarmBlock();
  closeReportDialog();
  if (refs.friendsDialog.open) refs.friendsDialog.close();
  setView("chat");
}

function onLeft(reason: LeftReason): void {
  void persistCurrentChat(true);
  const note =
    reason === "reported"
      ? "Report sent. You will not meet that person again."
      : reason === "blocked"
        ? "Person blocked. You will not meet them again."
        : "";
  resetToIdle();
  if (note) showNotice(note);
}

function onBanned(until: number): void {
  void persistCurrentChat(true);
  state.bannedUntil = until;
  state.appealSent = false;
  resetChatState();
  setView("idle");
  scheduleBanExpiry(until);
  renderAll(false);
}

function scheduleBanExpiry(until: number): void {
  if (banExpiryTimer !== null) window.clearTimeout(banExpiryTimer);
  banExpiryTimer = window.setTimeout(
    () => {
      banExpiryTimer = null;
      if (state.bannedUntil !== null && state.bannedUntil <= Date.now()) {
        state.bannedUntil = null;
        state.appealSent = false;
        renderAll(false);
      }
    },
    Math.max(0, until - Date.now()) + 50
  );
}

function onIncoming(view: MessageView): void {
  if (view.from !== "them" || !state.chatId) return;
  if (state.messages.some((entry) => entry.serverId === view.id)) return;
  // A live message arriving while a clear is still queued is a
  // post-click save, even if a later resume repeats it as
  // history (see PendingSavedChatsClear.liveMessageIds).
  pendingSavedChatsClear?.liveMessageIds.add(view.id);

  state.messages.push({
    key: `srv:${view.id}`,
    serverId: view.id,
    from: "them",
    text: view.text,
    createdAt: view.createdAt,
    seq: view.seq,
    status: "sent",
    order: nextOrder()
  });
  state.messages = sortMessages(state.messages);
  state.partnerTyping = false;
  bumpUnreadIfHidden();
  playIncomingSound();
  notifyIncoming(view.text);
  void persistCurrentChat(false);
  renderChrome();
  renderMessages(false);
}

function onAck(message: Extract<ServerMessage, { type: "ack" }>): void {
  clearPendingTimer(message.clientMsgId);
  const entry = state.messages.find(
    (candidate) => candidate.from === "you" && candidate.clientMsgId === message.clientMsgId
  );
  if (!entry) return;

  // As in onIncoming: an own message confirmed while a clear
  // is still queued arrived after the click.
  pendingSavedChatsClear?.liveMessageIds.add(message.messageId);
  entry.serverId = message.messageId;
  entry.seq = message.seq;
  entry.createdAt = message.createdAt;
  entry.status = "sent";
  entry.key = `srv:${message.messageId}`;

  state.messages = sortMessages(
    state.messages.filter((candidate) => candidate === entry || candidate.serverId !== message.messageId)
  );
  void persistCurrentChat(false);
  renderChrome();
  renderMessages(false);
}

function onError(message: Extract<ServerMessage, { type: "error" }>): void {
  if (message.code === "bad_code" || message.code === "friend_error") {
    if (message.code === "bad_code") {
      refs.backupStatus.textContent = message.message;
    } else {
      // The request was rejected, so let the button be used again.
      friendRequestPending = false;
      renderComposer();
      if (refs.friendsDialog.open) {
        refs.friendsNote.textContent = message.message;
      } else {
        showNotice(message.message);
      }
    }
    return;
  }

  const entry = message.clientMsgId
    ? state.messages.find(
        (candidate) => candidate.from === "you" && candidate.clientMsgId === message.clientMsgId
      )
    : undefined;

  if (entry && entry.clientMsgId) clearPendingTimer(entry.clientMsgId);

  if (message.code === "blocked_content" && entry) {
    // The server did not store this message. Remove it from the thread and explain why.
    state.messages = state.messages.filter((candidate) => candidate !== entry);
    showNotice(message.message);
    renderAll(true);
    return;
  }

  if (entry) entry.status = "failed";

  if (message.code === "not_in_chat" && !message.clientMsgId) {
    resetToIdle();
    return;
  }

  if (
    state.view === "searching" &&
    (message.code === "already_in_chat" || message.code === "not_in_chat" || message.code === "not_ready")
  ) {
    setView("idle");
  }

  showNotice(message.message);
  if (entry) renderMessages(false);
  renderChrome();
}

// --- Message sending and retry ---------------------------------------------

function canChat(): boolean {
  return (
    state.view === "chat" &&
    state.net === "online" &&
    state.chatId !== null &&
    state.partnerPresent &&
    !state.chatEnded
  );
}

function makeClientMsgId(): string {
  if (typeof crypto.randomUUID === "function") return `c-${crypto.randomUUID()}`;
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function clearPendingTimer(clientMsgId: string): void {
  const timer = pendingTimers.get(clientMsgId);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    pendingTimers.delete(clientMsgId);
  }
}

function clearPendingTimers(): void {
  for (const timer of pendingTimers.values()) window.clearTimeout(timer);
  pendingTimers.clear();
}

function transmit(entry: UiMessage): void {
  if (entry.from !== "you" || entry.status !== "pending" || !entry.clientMsgId) return;

  const sent = socketSend({ type: "send", clientMsgId: entry.clientMsgId, text: entry.text });
  if (!sent) return;

  clearPendingTimer(entry.clientMsgId);
  const clientMsgId = entry.clientMsgId;
  const timer = window.setTimeout(() => {
    pendingTimers.delete(clientMsgId);
    const current = state.messages.find(
      (candidate) => candidate.from === "you" && candidate.clientMsgId === clientMsgId
    );
    if (current && current.status === "pending" && canChat()) {
      // Same id, same text. The server returns the first ack instead of storing a second copy.
      transmit(current);
    }
  }, PENDING_RETRY_MS);
  pendingTimers.set(clientMsgId, timer);
}

function enqueueMessage(text: string, clientMsgId: string): void {
  const entry: UiMessage = {
    key: `local:${clientMsgId}`,
    clientMsgId,
    from: "you",
    text,
    createdAt: Date.now(),
    status: "pending",
    order: nextOrder()
  };
  state.messages.push(entry);
  state.messages = sortMessages(state.messages);
  renderChrome();
  renderMessages(true);
  transmit(entry);
}

function retryMessage(clientMsgId: string): void {
  const entry = state.messages.find(
    (candidate) => candidate.from === "you" && candidate.clientMsgId === clientMsgId
  );
  if (!entry || entry.status !== "failed" || !canChat()) return;
  entry.status = "pending";
  entry.permanent = false;
  state.notice = "";
  renderChrome();
  renderMessages(false);
  transmit(entry);
}

function failPendingMessages(permanent = false): void {
  for (const entry of state.messages) {
    if (entry.from === "you" && entry.status === "pending" && entry.clientMsgId) {
      clearPendingTimer(entry.clientMsgId);
      entry.status = "failed";
      if (permanent) entry.permanent = true;
    }
  }
}

// --- Typing signal ----------------------------------------------------------

function stopTyping(): void {
  if (typingStopTimer !== null) {
    window.clearTimeout(typingStopTimer);
    typingStopTimer = null;
  }
  if (typingActive) {
    typingActive = false;
    socketSend({ type: "typing", on: false });
  }
}

function resetTypingState(): void {
  if (typingStopTimer !== null) {
    window.clearTimeout(typingStopTimer);
    typingStopTimer = null;
  }
  typingActive = false;
  lastTypingSentAt = 0;
}

function notifyTyping(): void {
  if (!canChat()) return;
  const now = Date.now();
  if (!typingActive || now - lastTypingSentAt > 1500) {
    if (!socketSend({ type: "typing", on: true })) return;
    typingActive = true;
    lastTypingSentAt = now;
  }
  if (typingStopTimer !== null) window.clearTimeout(typingStopTimer);
  typingStopTimer = window.setTimeout(() => {
    typingStopTimer = null;
    stopTyping();
  }, 2200);
}

// --- Local chat state helpers -----------------------------------------------

function sortMessages(list: UiMessage[]): UiMessage[] {
  return [...list].sort((a, b) => {
    if (a.seq !== undefined && b.seq !== undefined) return a.seq - b.seq;
    if (a.seq !== undefined) return -1;
    if (b.seq !== undefined) return 1;
    return a.order - b.order;
  });
}

function resetChatState(): void {
  // A replay still arriving for the chat leaving the screen is
  // retained, with any live messages already received, so its
  // remaining ended chunks can complete the archive. Saving now
  // merges into the existing archive instead of replacing it
  // with the partial transcript.
  if (
    state.chatId &&
    state.historyIncompleteFor === state.chatId &&
    state.messages.length > 0
  ) {
    endedReplay = { chatId: state.chatId, messages: [...state.messages] };
    void persistCurrentChat(true);
  }
  clearPendingTimers();
  closeReportDialog();
  state.chatId = null;
  state.historyIncompleteFor = null;
  state.messages = [];
  state.chatEnded = false;
  state.endedReason = null;
  state.partnerPresent = false;
  state.partnerTyping = false;
  state.notice = "";
  if (noticeTimer !== null) {
    window.clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  refs.messageInput.value = "";
  resetTypingState();
  disarmEnd();
  disarmBlock();
}

function resetToIdle(): void {
  resetChatState();
  setView("idle");
}

function setView(view: View): void {
  state.view = view;
  renderChrome();
  renderMessages(true);
  if (view === "chat" && canChat()) {
    window.setTimeout(() => refs.messageInput.focus(), 0);
  }
}

// --- Rendering --------------------------------------------------------------

function peopleOnlineLabel(count: number): string {
  return count === 1 ? "1 person is online now" : `${count} people are online now`;
}

function renderChrome(): void {
  renderNetAndPresence();
  renderThread();
  renderScreens();
  renderPartner();
  renderBanner();
  renderTypingLine();
  renderBan();
  renderInvite();
  renderComposer();
  renderNotice();
}

function renderAll(scroll: boolean): void {
  renderChrome();
  renderMessages(scroll);
}

function renderNetAndPresence(): void {
  const labels: Record<NetState, string> = {
    connecting: "Connecting",
    online: "Online",
    reconnecting: "Reconnecting",
    replaced: "Paused",
    limited: "Wait"
  };
  refs.netStatus.dataset.state = state.net;
  refs.netLabel.textContent = labels[state.net];
  refs.headerOnline.textContent = `${state.online} online`;
  const presence = peopleOnlineLabel(state.online);
  refs.idlePresence.textContent = presence;
  refs.searchingPresence.textContent = presence;
}

function renderThread(): void {
  let threadState: "idle" | "searching" | "connected" | "away" = "idle";
  let label = "Not connected";

  if (state.view === "searching") {
    threadState = "searching";
    label = "Looking for someone";
  } else if (state.view === "chat") {
    if (state.net !== "online") {
      threadState = "away";
      label = "Reconnecting";
    } else if (state.chatEnded) {
      threadState = "away";
      label = "Conversation ended";
    } else if (!state.partnerPresent) {
      threadState = "away";
      label = "They stepped away";
    } else {
      threadState = "connected";
      label = state.partnerTyping ? "They are typing" : "Connected";
    }
  }

  refs.threadFigure.dataset.state = threadState;
  refs.threadStatus.textContent = label;
}

function renderScreens(): void {
  refs.screenIdle.hidden = state.view !== "idle";
  refs.screenSearching.hidden = state.view !== "searching";
  refs.screenChat.hidden = state.view !== "chat";
  refs.stage.dataset.view = state.view;
  document.body.dataset.view = state.view;
  refs.stageNote.textContent =
    state.view === "idle"
      ? "No account needed"
      : state.view === "searching"
        ? "Keep this tab open"
        : "Just the two of you";
}

function renderPartner(): void {
  let dotState: "here" | "away" | "gone" = "here";
  let label = "Here with you";

  if (state.net !== "online") {
    dotState = "away";
    label = "Reconnecting…";
  } else if (state.chatEnded) {
    dotState = "gone";
    label = state.endedReason === "timeout" ? "Did not come back" : "Left the table";
  } else if (!state.partnerPresent) {
    dotState = "away";
    label = "Reconnecting…";
  } else if (state.partnerTyping) {
    label = "Typing…";
  }

  refs.partnerDot.dataset.state = dotState;
  refs.partnerStatus.textContent = label;
}

function renderBanner(): void {
  let text = "";
  let mode: BannerMode = "";
  let actionLabel = "";

  if (state.net === "replaced") {
    text =
      state.view === "chat"
        ? "This chat is open in another tab or window."
        : "This page is open in another tab or window.";
    mode = "reconnect";
    actionLabel = "Use this tab";
  } else if (state.net === "limited") {
    text = "Too many tabs or sessions from this network. Wait a minute and try again.";
    mode = "reconnect";
    actionLabel = "Try again";
  } else if (state.view === "chat") {
    if (state.net !== "online") {
      text = "Connection lost. Trying to reconnect…";
      mode = "reconnect";
      actionLabel = "Reconnect now";
    } else if (state.chatEnded) {
      text =
        state.endedReason === "timeout"
          ? "They did not come back in time. The table is free again."
          : "The other person left. The table is free again.";
      mode = "find";
      actionLabel = "Find someone new";
    } else if (!state.partnerPresent) {
      text = "They lost connection. We are holding their seat for a moment.";
    }
  }

  refs.chatBanner.hidden = text === "";
  refs.bannerText.textContent = text;
  refs.bannerAction.hidden = mode === "";
  refs.bannerAction.dataset.mode = mode;
  if (mode) refs.bannerAction.textContent = actionLabel;
}

function renderTypingLine(): void {
  const show = state.view === "chat" && state.net === "online" && !state.chatEnded && state.partnerPresent && state.partnerTyping;
  refs.typingLine.textContent = show ? "Stranger is typing…" : "";
}

function renderNotice(): void {
  refs.composerNotice.hidden = state.notice === "";
  refs.composerNotice.textContent = state.notice;
  refs.idleNotice.hidden = state.notice === "";
  refs.idleNotice.textContent = state.notice;
}

function isBanned(): boolean {
  return state.bannedUntil !== null && state.bannedUntil > Date.now();
}

function renderBan(): void {
  const banned = isBanned();
  refs.screenIdle.classList.toggle("is-banned", banned);
  refs.idleActions.hidden = banned;
  refs.banPanel.hidden = !banned;
  if (!banned) return;

  refs.banText.textContent = `You broke a safety rule. Your seat is paused until ${dateTimeFormatter.format(
    new Date(state.bannedUntil as number)
  )}.`;
  refs.appealForm.hidden = state.appealSent;
  refs.appealStatus.hidden = !state.appealSent;
  refs.appealStatus.textContent = state.appealSent ? "Appeal sent. We will look at it." : "";
  refs.appealBtn.disabled = state.net !== "online";
}

function renderComposer(): void {
  const active = canChat();

  refs.messageInput.disabled = !active;
  if (active) {
    refs.messageInput.placeholder = "Write a message…";
  } else if (state.net !== "online" && state.net !== "connecting") {
    refs.messageInput.placeholder = "Reconnecting…";
  } else if (state.chatEnded) {
    refs.messageInput.placeholder = "This chat has ended";
  } else if (!state.partnerPresent) {
    refs.messageInput.placeholder = "Waiting for them to reconnect…";
  } else {
    refs.messageInput.placeholder = "Write a message…";
  }

  const length = Array.from(refs.messageInput.value).length;
  refs.charCount.textContent = `${length}/${state.maxMessageLength}`;
  refs.charCount.classList.toggle("is-near", length >= state.maxMessageLength - 40);
  refs.sendBtn.disabled = !active || refs.messageInput.value.trim().length === 0;

  const inChat = state.view === "chat" && state.net === "online" && state.chatId !== null && !state.chatEnded;
  // Report and Block stay available for a short window after the chat ends, so
  // someone who leaves right after breaking a rule can still be reported.
  const canAct = state.view === "chat" && state.net === "online" && state.chatId !== null;
  refs.friendBtn.disabled = !canChat() || friendRequestPending;
  refs.friendBtn.textContent = friendRequestPending ? "Request sent" : "Add friend";
  refs.findBtn.disabled = state.net !== "online" || isBanned();
  refs.cancelBtn.disabled = state.net !== "online";
  refs.endBtn.disabled = !inChat;
  refs.endBtn.hidden = state.view === "chat" && state.chatEnded;
  refs.reportBtn.disabled = !canAct;
  refs.blockBtn.disabled = !canAct;
}

function renderMessages(scroll: boolean): void {
  const box = refs.messages;
  const wasNearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 96;
  const previousTop = box.scrollTop;

  for (const row of box.querySelectorAll(".msg-row")) row.remove();
  refs.emptyChat.hidden = state.messages.length > 0;

  for (const entry of state.messages) {
    box.append(createMessageRow(entry));
  }

  if (scroll || wasNearBottom) {
    box.scrollTop = box.scrollHeight;
  } else {
    // Removing the rows collapsed the scroll height. Restore the reading position.
    box.scrollTop = Math.min(previousTop, box.scrollHeight);
  }
}

function createMessageRow(entry: UiMessage): HTMLDivElement {
  const row = document.createElement("div");
  row.className = `msg-row msg-${entry.from}`;
  row.dataset.status = entry.status;

  const bubble = document.createElement("div");
  bubble.className = "bubble";

  const text = document.createElement("p");
  text.className = "bubble-text";
  text.textContent = entry.text;
  bubble.append(text);

  const meta = document.createElement("div");
  meta.className = "bubble-meta";

  if (entry.from === "you") {
    const status = document.createElement("span");
    status.className = "msg-status";
    status.textContent =
      entry.status === "pending"
        ? "Sending…"
        : entry.status === "failed"
          ? entry.permanent
            ? "Too long"
            : "Not sent"
          : "Sent";
    meta.append(status);
  }

  const time = document.createElement("time");
  time.dateTime = new Date(entry.createdAt).toISOString();
  time.textContent = timeFormatter.format(new Date(entry.createdAt));
  meta.append(time);

  if (entry.from === "you" && entry.status === "failed" && !entry.permanent && canChat() && entry.clientMsgId) {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "retry-btn";
    retry.dataset.retry = entry.clientMsgId;
    retry.textContent = "Retry";
    meta.append(retry);
  }

  bubble.append(meta);
  row.append(bubble);
  return row;
}

// --- Notice, unread title, and end confirmation -----------------------------

function showNotice(text: string): void {
  state.notice = text;
  if (noticeTimer !== null) window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => {
    noticeTimer = null;
    state.notice = "";
    renderNotice();
  }, 5000);
  renderNotice();
}

function clearNotice(): void {
  if (noticeTimer !== null) {
    window.clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  state.notice = "";
  renderNotice();
}

function bumpUnreadIfHidden(): void {
  if (!document.hidden) return;
  unreadCount += 1;
  document.title = `(${unreadCount}) New message · BAL-Chat`;
}

function resetTitleOnFocus(): void {
  if (unreadCount === 0) return;
  unreadCount = 0;
  document.title = BASE_TITLE;
}

function disarmEnd(): void {
  endArmed = false;
  if (endArmTimer !== null) {
    window.clearTimeout(endArmTimer);
    endArmTimer = null;
  }
  refs.endBtn.textContent = "End chat";
  refs.endBtn.classList.remove("is-armed");
}

function disarmBlock(): void {
  blockArmed = false;
  if (blockArmTimer !== null) {
    window.clearTimeout(blockArmTimer);
    blockArmTimer = null;
  }
  refs.blockBtn.textContent = "Block";
  refs.blockBtn.classList.remove("is-armed");
}

function closeReportDialog(): void {
  if (refs.reportDialog.open) refs.reportDialog.close();
}

// --- User actions -----------------------------------------------------------

function onFindClick(): void {
  if (state.net !== "online") return;
  socketSend({ type: "find" });
}

function onCancelClick(): void {
  if (state.net !== "online") return;
  socketSend({ type: "cancel_find" });
}

function onEndClick(): void {
  const canEnd =
    state.view === "chat" && state.net === "online" && state.chatId !== null && !state.chatEnded;
  if (!canEnd) return;

  if (!endArmed) {
    endArmed = true;
    refs.endBtn.textContent = "Click again to end";
    refs.endBtn.classList.add("is-armed");
    endArmTimer = window.setTimeout(disarmEnd, END_CONFIRM_MS);
    return;
  }

  disarmEnd();
  stopTyping();
  socketSend({ type: "leave" });
}

function onBlockClick(): void {
  const chatId = state.chatId;
  const canAct = state.view === "chat" && state.net === "online" && chatId !== null;
  if (!canAct || !chatId) return;

  if (!blockArmed) {
    blockArmed = true;
    refs.blockBtn.textContent = "Click again to block";
    refs.blockBtn.classList.add("is-armed");
    blockArmTimer = window.setTimeout(disarmBlock, END_CONFIRM_MS);
    return;
  }

  disarmBlock();
  stopTyping();
  socketSend({ type: "block", chatId });
}

function onReportClick(): void {
  const canAct = state.view === "chat" && state.net === "online" && state.chatId !== null;
  if (!canAct) return;
  refs.reportForm.reset();
  refs.reportSnapshotRow.hidden = !state.reportSnapshotEnabled;
  refs.reportSnapshotHelp.hidden = !state.reportSnapshotEnabled;
  refs.reportDialog.showModal();
}

function onReportSubmit(event: SubmitEvent): void {
  event.preventDefault();
  const chatId = state.chatId;
  if (!chatId) {
    closeReportDialog();
    return;
  }
  const category = refs.reportCategory.value as ReportCategory;
  const note = refs.reportNote.value.trim();
  const includeSnapshot = state.reportSnapshotEnabled && refs.reportSnapshot.checked;
  const report = {
    type: "report" as const,
    chatId,
    category,
    note,
    ...(includeSnapshot ? { includeSnapshot: true } : {})
  };
  if (!socketSend(report)) {
    showNotice("Still offline. Try again when the status says Online.");
    return;
  }
  closeReportDialog();
}

function onAppealSubmit(event: SubmitEvent): void {
  event.preventDefault();
  if (!isBanned()) return;

  const text = refs.appealInput.value.trim();
  if (!text) {
    showNotice("Write one short line for your appeal.");
    return;
  }
  if (!socketSend({ type: "appeal", text })) {
    showNotice("You are offline. Try again when the status says Online.");
    return;
  }
  refs.appealInput.value = "";
}

function onBannerAction(): void {
  const mode = refs.bannerAction.dataset.mode;
  if (mode === "reconnect") {
    manualReconnect();
    return;
  }
  if (mode === "find") {
    if (state.net !== "online") return;
    resetChatState();
    setView("searching");
    socketSend({ type: "find" });
  }
}

function onComposerSubmit(event: SubmitEvent): void {
  event.preventDefault();
  if (!canChat()) return;

  const text = refs.messageInput.value.replace(/\r\n/g, "\n").trim();
  if (!text) return;

  if (Array.from(text).length > state.maxMessageLength) {
    showNotice(`Keep each message to ${state.maxMessageLength} characters or fewer.`);
    return;
  }

  const clientMsgId = makeClientMsgId();
  if (frameBytes({ type: "send", clientMsgId, text }) > state.maxRawMessageLength) {
    showNotice("That message is too long to send. Shorten it and try again.");
    return;
  }

  clearNotice();
  refs.messageInput.value = "";
  stopTyping();
  enqueueMessage(text, clientMsgId);
  renderComposer();
  refs.messageInput.focus();
}

function onInput(): void {
  if (state.notice) clearNotice();
  renderComposer();

  if (canChat() && refs.messageInput.value.trim().length > 0) {
    notifyTyping();
  } else {
    stopTyping();
  }
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  refs.composer.requestSubmit();
}

function onMessagesClick(event: MouseEvent): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const button = target.closest<HTMLButtonElement>("button[data-retry]");
  if (!button) return;
  const clientMsgId = button.dataset.retry;
  if (clientMsgId) retryMessage(clientMsgId);
}

// --- Comfort: theme, sound, notifications, local saving, friends ------------

function applyTheme(setting: ThemeSetting): void {
  const prefersDark =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  const resolved = setting === "system" ? (prefersDark ? "dusk" : "light") : setting;
  document.documentElement.dataset.theme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", resolved === "dusk" ? "#141a19" : "#f4eee2");
}

function saveSettings(): void {
  writeStorage(SETTINGS_KEY, JSON.stringify(state.settings));
}

function renderNotifyStatus(): void {
  if (!("Notification" in window)) {
    refs.notifyStatus.textContent = "This browser does not support notifications.";
    return;
  }
  if (Notification.permission === "denied") {
    refs.notifyStatus.textContent = "Notifications are blocked in this browser's settings.";
    return;
  }
  refs.notifyStatus.textContent = state.settings.notify
    ? "Notifications are on for messages that arrive while this tab is in the background."
    : "Turn on to allow notifications for messages that arrive while this tab is in the background.";
}

function renderSettingsForm(): void {
  refs.themeSelect.value = state.settings.theme;
  refs.soundToggle.checked = state.settings.sound;
  refs.notifyToggle.checked = state.settings.notify;
  refs.saveChatsToggle.checked = state.settings.saveChats;
  renderNotifyStatus();
}

function playIncomingSound(): void {
  if (!state.settings.sound) return;
  try {
    type AudioWindow = Window & { webkitAudioContext?: typeof AudioContext };
    const Ctor = window.AudioContext ?? (window as AudioWindow).webkitAudioContext;
    if (!Ctor) return;
    if (!audioContext) audioContext = new Ctor();
    if (audioContext.state === "suspended") void audioContext.resume();
    const now = audioContext.currentTime;
    const gain = audioContext.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.07, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
    gain.connect(audioContext.destination);
    const osc = audioContext.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(620, now);
    osc.frequency.setValueAtTime(820, now + 0.09);
    osc.connect(gain);
    osc.start(now);
    osc.stop(now + 0.26);
  } catch {
    // Sound is optional. A blocked audio context must not stop the chat.
  }
}

function notifyIncoming(text: string): void {
  if (!state.settings.notify || !document.hidden) return;
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try {
    const note = new Notification("New message on BAL-Chat", {
      body: text.slice(0, 120),
      tag: "bal-chat-message"
    });
    note.onclick = () => {
      window.focus();
      note.close();
    };
  } catch {
    // Notifications are optional and can fail in some browsers.
  }
}

function toSavedMessages(messages: UiMessage[]): SavedChatMessage[] {
  return messages
    .filter((entry) => entry.from === "them" || entry.status === "sent")
    .map((entry) => ({
      from: entry.from,
      text: entry.text,
      createdAt: entry.createdAt,
      ...(entry.serverId ? { id: entry.serverId } : {}),
      ...(entry.seq !== undefined && Number.isFinite(entry.seq)
        ? { seq: entry.seq }
        : {})
    }));
}

/** A usable server sequence, or undefined for a legacy message. */
function savedSeq(message: SavedChatMessage): number | undefined {
  return typeof message.seq === "number" && Number.isFinite(message.seq)
    ? message.seq
    : undefined;
}

/**
 * Index saved messages for one-to-one matching in linear time:
 * queues by server id, and counted fallback queues by sender,
 * text, and time for legacy messages without an id, so a
 * repeated text is matched with multiplicity instead of being
 * collapsed. Each stored message can be taken at most once,
 * whichever queue reaches it first. Ordinary saves carry the
 * full transcript, so rescanning the archive for every message
 * would make each live save quadratic in the chat length.
 */
function indexSavedMessages(messages: SavedChatMessage[]): {
  takeById: (id: string) => number;
  takeFallback: (message: SavedChatMessage, idlessOnly: boolean) => number;
} {
  const matched = new Set<number>();
  const byId = new Map<string, number[]>();
  const fallbackAll = new Map<string, number[]>();
  const fallbackIdless = new Map<string, number[]>();
  const enqueue = (
    queues: Map<string, number[]>,
    key: string,
    index: number
  ): void => {
    const queue = queues.get(key);
    if (queue) queue.push(index);
    else queues.set(key, [index]);
  };
  messages.forEach((message, index) => {
    if (message.id) enqueue(byId, message.id, index);
    const key = JSON.stringify([message.from, message.text, message.createdAt]);
    enqueue(fallbackAll, key, index);
    if (!message.id) enqueue(fallbackIdless, key, index);
  });
  // Queues are consumed from the front by position, not shift(),
  // so taking stays constant time however long the queue is.
  const positions = new Map<number[], number>();
  const take = (queue: number[] | undefined): number => {
    if (!queue) return -1;
    let position = positions.get(queue) ?? 0;
    while (position < queue.length && matched.has(queue[position]!)) {
      position += 1;
    }
    if (position >= queue.length) {
      positions.set(queue, position);
      return -1;
    }
    const index = queue[position]!;
    positions.set(queue, position + 1);
    matched.add(index);
    return index;
  };
  return {
    takeById: (id) => take(byId.get(id)),
    takeFallback: (message, idlessOnly) =>
      take(
        (idlessOnly ? fallbackIdless : fallbackAll).get(
          JSON.stringify([message.from, message.text, message.createdAt])
        )
      )
  };
}

/**
 * Order key for every position in one saved list, in server
 * sequence space: a sequenced message keys by its sequence, and
 * a run of legacy messages without one keys between the
 * sequenced neighbours it sits between in the list, before the
 * first of them, or after the last, keeping its relative order.
 * A legacy prefix the replay window no longer reaches therefore
 * stays at the front instead of moving behind every sequenced
 * message. With no sequenced message in the list at all there
 * is no anchor and every key is undefined.
 */
function savedOrderKeys(
  seqs: ReadonlyArray<number | undefined>
): Array<number | undefined> {
  const keys: Array<number | undefined> = [...seqs];
  let start = 0;
  while (start < seqs.length) {
    if (seqs[start] !== undefined) {
      start += 1;
      continue;
    }
    let end = start;
    while (end < seqs.length && seqs[end] === undefined) end += 1;
    const previousSeq = start > 0 ? seqs[start - 1] : undefined;
    const nextSeq = end < seqs.length ? seqs[end] : undefined;
    const count = end - start;
    for (let offset = 0; offset < count; offset += 1) {
      if (previousSeq !== undefined && nextSeq !== undefined) {
        const fraction = (offset + 1) / (count + 1);
        // Neighbours out of sequence order (a backward server
        // clock step left the list in time order) still bound
        // the run, but interpolating towards the smaller
        // sequence would reverse the run itself, so key around
        // the midpoint in list order instead.
        keys[start + offset] =
          nextSeq > previousSeq
            ? previousSeq + (nextSeq - previousSeq) * fraction
            : (previousSeq + nextSeq) / 2 +
              (fraction - 0.5) * Math.min(1, previousSeq - nextSeq);
      } else if (nextSeq !== undefined) {
        keys[start + offset] = nextSeq - (count - offset);
      } else if (previousSeq !== undefined) {
        keys[start + offset] = previousSeq + offset + 1;
      }
    }
    start = end;
  }
  return keys;
}

/**
 * Union of an existing archive and newly received messages, so a
 * partial replay never replaces a fuller archive and live
 * messages received while chunks were still arriving are kept.
 * The same message is recognised by server id when both sides
 * have one, otherwise by sender, text, and time, counted with
 * multiplicity so a repeated text is not collapsed. The merged
 * archive keeps server sequence order, so a backward server
 * clock step cannot reorder it; legacy messages without a
 * sequence keep the position they held relative to the
 * sequenced messages around them, in whichever list they came
 * from, instead of moving behind every sequenced message.
 */
function mergeSavedMessages(
  existing: SavedChatMessage[],
  incoming: SavedChatMessage[]
): SavedChatMessage[] {
  const result = existing.map((message) => ({ ...message }));
  const index = indexSavedMessages(result);
  // Where each incoming message landed in the result, or -1 when
  // it was appended as a new message, and the incoming position
  // of every appended message, so its order key can come from
  // its neighbours in the incoming list.
  const incomingMatch: number[] = [];
  const incomingPositionOf = new Map<number, number>();
  incoming.forEach((message, incomingPosition) => {
    // A message with an id may still be the legacy copy saved
    // before ids were kept, so fall back to an idless match;
    // a stored message with a different id is a different one.
    const matchedIndex = message.id
      ? index.takeById(message.id)
      : index.takeFallback(message, false);
    const found =
      matchedIndex >= 0
        ? matchedIndex
        : message.id
          ? index.takeFallback(message, true)
          : -1;
    if (found >= 0) {
      const kept = result[found]!;
      if (message.id && !kept.id) kept.id = message.id;
      if (savedSeq(kept) === undefined && savedSeq(message) !== undefined) {
        kept.seq = message.seq;
      }
      incomingMatch.push(found);
    } else {
      incomingMatch.push(-1);
      incomingPositionOf.set(result.length, incomingPosition);
      result.push({ ...message });
    }
  });
  // Keys are taken after matching, so a legacy copy the replay
  // just gave a sequence anchors the legacy messages around it.
  // An appended message keys from the incoming list, where a
  // matched neighbour anchors it by the sequence either copy
  // carries.
  const existingKeys = savedOrderKeys(
    existing.map((_, position) => savedSeq(result[position]!))
  );
  const incomingKeys = savedOrderKeys(
    incoming.map((message, incomingPosition) => {
      const matched = incomingMatch[incomingPosition]!;
      return matched >= 0
        ? (savedSeq(result[matched]!) ?? savedSeq(message))
        : savedSeq(message);
    })
  );
  const keyed = result.map((message, position) => {
    const incomingPosition = incomingPositionOf.get(position);
    return {
      message,
      position,
      key:
        incomingPosition === undefined
          ? existingKeys[position]
          : incomingKeys[incomingPosition]
    };
  });
  // A list with no sequenced message at all gives its messages
  // no key. When the other list anchored some, place the
  // unkeyed ones by their saved time among the anchored ones,
  // the only ordering a legacy list carries; with no anchor
  // anywhere they simply sort by that time below.
  const anchored = keyed.filter((entry) => entry.key !== undefined);
  if (anchored.length > 0 && anchored.length < keyed.length) {
    const byTime = [...anchored].sort(
      (left, right) =>
        left.message.createdAt - right.message.createdAt ||
        left.key! - right.key! ||
        left.position - right.position
    );
    const firstTime = byTime[0]!.message.createdAt;
    const lastTime = byTime[byTime.length - 1]!.message.createdAt;
    let minKey = anchored[0]!.key!;
    let maxKey = minKey;
    for (const entry of anchored) {
      if (entry.key! < minKey) minKey = entry.key!;
      if (entry.key! > maxKey) maxKey = entry.key!;
    }
    const unkeyed = keyed
      .filter((entry) => entry.key === undefined)
      .sort(
        (left, right) =>
          left.message.createdAt - right.message.createdAt ||
          left.position - right.position
      );
    const beforeCount = unkeyed.filter(
      (entry) => entry.message.createdAt < firstTime
    ).length;
    let beforeSeen = 0;
    let afterSeen = 0;
    for (const entry of unkeyed) {
      const time = entry.message.createdAt;
      if (time < firstTime) {
        entry.key = minKey - (beforeCount - beforeSeen);
        beforeSeen += 1;
      } else if (time > lastTime) {
        afterSeen += 1;
        entry.key = maxKey + afterSeen;
      } else {
        // Binary search for the anchored neighbours in time, so
        // placing many unkeyed messages stays linearithmic.
        let low = 0;
        let high = byTime.length;
        while (low < high) {
          const middle = (low + high) >> 1;
          if (byTime[middle]!.message.createdAt <= time) low = middle + 1;
          else high = middle;
        }
        const before = byTime[low - 1]!;
        const after = byTime[low];
        if (!after) {
          entry.key = before.key;
        } else {
          const fraction =
            (time - before.message.createdAt) /
            (after.message.createdAt - before.message.createdAt);
          entry.key =
            after.key! > before.key!
              ? before.key! + (after.key! - before.key!) * fraction
              : (before.key! + after.key!) / 2 +
                (fraction - 0.5) *
                  Math.min(1, before.key! - after.key!);
        }
      }
    }
  }
  return keyed
    .sort((left, right) => {
      if (left.key !== undefined && right.key !== undefined) {
        const bothSequenced =
          savedSeq(left.message) !== undefined &&
          savedSeq(right.message) !== undefined;
        return (
          left.key - right.key ||
          (bothSequenced
            ? left.position - right.position
            : left.message.createdAt - right.message.createdAt ||
              left.position - right.position)
        );
      }
      return (
        left.message.createdAt - right.message.createdAt ||
        left.position - right.position
      );
    })
    .map(({ message }) => message);
}

/** Union of two archive entries for the same chat. */
function mergeSavedEntry(
  existing: SavedChatEntry,
  incoming: SavedChatEntry
): SavedChatEntry {
  return {
    chatId: existing.chatId,
    updatedAt: Math.max(existing.updatedAt, incoming.updatedAt),
    ended: existing.ended || incoming.ended,
    messages: mergeSavedMessages(existing.messages, incoming.messages)
  };
}

/** True when every message of `entry` is already in `stored`. */
function archiveContains(
  stored: SavedChatEntry,
  entry: SavedChatEntry
): boolean {
  const index = indexSavedMessages(stored.messages);
  return entry.messages.every((message) =>
    message.id
      ? index.takeById(message.id) >= 0
      : index.takeFallback(message, false) >= 0
  );
}

/**
 * Keep one chat in the in-memory fallback cache, bounded to the
 * archive limit with the oldest entries dropped first, exactly
 * as archive trimming drops them.
 */
function rememberUnsavedChat(entry: SavedChatEntry): void {
  unsavedChats.delete(entry.chatId);
  unsavedChats.set(entry.chatId, { entry, epoch: savedChatsEpoch });
  while (unsavedChats.size > SAVED_CHAT_LIMIT) {
    const oldest = unsavedChats.keys().next().value;
    if (oldest === undefined) break;
    unsavedChats.delete(oldest);
  }
}

/**
 * Drop cached entries from before another tab cleared the
 * archive. The clear starts a new epoch under the same lock;
 * a tab that still holds pre-clear entries learns about it
 * here, on its next write or storage event, instead of merging
 * them back into the cleared archive.
 */
function dropPreClearUnsavedChats(): void {
  const current = readStorage(SAVED_CHATS_EPOCH_KEY);
  if (current === savedChatsEpoch) return;
  savedChatsEpoch = current;
  unsavedChats.clear();
  // The retained ended-replay buffer is pre-clear too: its next
  // chunk would merge into it and store the cleared transcript
  // again. Chunks arriving after the clear start a new buffer.
  endedReplay = null;
}

/**
 * Reconcile the fallback cache against the archive another tab
 * just stored: an entry the stored archive already holds in
 * full is durable there and leaves the cache, and a stored
 * entry newer than the cached copy is merged into it, so a
 * stale cached copy can never override the newer stored one.
 */
function reconcileUnsavedChats(stored: SavedChatEntry[]): void {
  for (const [chatId, cached] of [...unsavedChats]) {
    const storedEntry = stored.find((item) => item.chatId === chatId);
    if (!storedEntry) continue;
    if (
      storedEntry.updatedAt >= cached.entry.updatedAt &&
      archiveContains(storedEntry, cached.entry)
    ) {
      unsavedChats.delete(chatId);
    } else {
      unsavedChats.set(chatId, {
        entry: mergeSavedEntry(cached.entry, storedEntry),
        epoch: cached.epoch
      });
    }
  }
}

/**
 * Run one saved-archive read-merge-write atomically across tabs.
 * The Web Lock is requested immediately, in operation-call
 * order, not after a per-tab queue: the lock manager grants
 * exclusive requests in the order they were made, so a clear
 * submitted after two writes in another tab runs after both of
 * them and discards them, instead of jumping ahead of a write
 * that was still waiting for its turn in its own tab and then
 * being undone when that write landed. Where Web Locks are
 * unavailable (an old browser or a non-secure context) the work
 * runs synchronously in call order within this tab; that is
 * best-effort across tabs, so `crossTabLocked` is false and
 * callers must not treat the write as durable enough to
 * acknowledge a replay chunk to the server.
 */
function runSavedChatsWrite<T>(
  work: (crossTabLocked: boolean) => T
): Promise<T> {
  const locks =
    typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (locks && typeof locks.request === "function") {
    return locks.request(SAVED_CHATS_LOCK, async () => work(true));
  }
  try {
    return Promise.resolve(work(false));
  } catch (error) {
    return Promise.reject(error);
  }
}

/**
 * Record what a clear requested now is about to delete: every
 * chat already saved, cached, on screen, or retained for
 * replay, and the messages those last two hold. A second clear
 * requested while the first is still queued unions into the
 * first record, because both deletes are still ahead of any
 * save submitted after either click.
 */
function capturePendingSavedChatsClear(
  previous: PendingSavedChatsClear | null
): PendingSavedChatsClear {
  const existingChatIds = new Set(previous?.existingChatIds);
  for (const chat of savedChats) existingChatIds.add(chat.chatId);
  for (const chatId of unsavedChats.keys()) existingChatIds.add(chatId);
  if (state.chatId) existingChatIds.add(state.chatId);
  if (endedReplay) existingChatIds.add(endedReplay.chatId);
  const existingMessages = new Map(previous?.existingMessages);
  const record = (messages: SavedChatMessage[]): void => {
    for (const message of messages) {
      const fallback = JSON.stringify([
        message.from,
        message.text,
        message.createdAt
      ]);
      existingMessages.set(fallback, (existingMessages.get(fallback) ?? 0) + 1);
      if (message.id) {
        const byId = `id:${message.id}`;
        existingMessages.set(byId, (existingMessages.get(byId) ?? 0) + 1);
      }
    }
  };
  record(toSavedMessages(state.messages));
  if (endedReplay) record(toSavedMessages(endedReplay.messages));
  return {
    epochBefore: previous?.epochBefore ?? savedChatsEpoch,
    existingChatIds,
    existingMessages,
    // Not carried over from a previous queued clear: a message
    // live after that click but before this one is part of
    // what this clear deletes.
    liveMessageIds: new Set()
  };
}

/**
 * The part of `messages` that arrived after a clear was
 * requested: everything the clear record does not already
 * account for. A message with a server id the record does not
 * hold is new even when its text and time repeat an older one;
 * a message without an id matches the record by sender, text,
 * and time, counted with multiplicity.
 */
function messagesAfterClear(
  messages: SavedChatMessage[],
  clear: PendingSavedChatsClear
): SavedChatMessage[] {
  const remaining = new Map(clear.existingMessages);
  return messages.filter((message) => {
    const fallback = JSON.stringify([
      message.from,
      message.text,
      message.createdAt
    ]);
    if (message.id) {
      const byId = `id:${message.id}`;
      if ((remaining.get(byId) ?? 0) === 0) return true;
      remaining.set(byId, remaining.get(byId)! - 1);
      if ((remaining.get(fallback) ?? 0) > 0) {
        remaining.set(fallback, remaining.get(fallback)! - 1);
      }
      return false;
    }
    if ((remaining.get(fallback) ?? 0) === 0) return true;
    remaining.set(fallback, remaining.get(fallback)! - 1);
    return false;
  });
}

/**
 * Write one chat into the saved archive. Resolves true only when
 * the transcript is durably stored -- written under the cross-tab
 * lock, still present after archive trimming, and verified by
 * reading the archive back -- or when there is nothing to store
 * because chat saving is off or the chat is empty. Resolves
 * false when storage rejected the write, when the entry did not
 * survive, or when the write could not be made atomic across
 * tabs; the entry is then kept in memory for this page, and a
 * replay chunk must not be acknowledged to the server, whose
 * retained copy stays recoverable on the next hello. It also
 * resolves false, without keeping the entry, when the snapshot
 * predates a clear: `capturedEpoch` is the archive epoch at the
 * moment the caller captured `messages`, and a clear that was
 * already queued ahead of this write changes the epoch before
 * the locked callback runs, so checking the epoch only before
 * queueing would let the stale snapshot restore the cleared
 * prefix. The epoch is therefore re-read inside the lock and
 * a mismatched snapshot is rejected outright -- unless it was
 * submitted after a clear requested in this tab, in which case
 * only its pre-clear messages are rejected and the messages
 * that arrived after the click are stored in the new epoch,
 * so a new chat that started while the clear was still queued
 * is not discarded with the old archive. Messages that reached
 * the page as resumed history (`replayedIds`) for a chat that
 * already existed at click time are rejected even when their
 * chunk arrived after the click: they are cleared history
 * arriving late, not new saves, while live messages in the
 * same snapshot that arrived after the click are kept. That
 * filter cannot tell cleared history from a partner message
 * sent after the click while this page was disconnected, so
 * when it removes any replayed message the write still stores
 * what remains but resolves false: the chunk stays
 * unacknowledged and the server keeps its retained copy
 * recoverable until expiry, instead of releasing a message
 * that exists only on screen. The omitted ids are recorded
 * per chat (see omittedReplayByChat), because the epoch
 * transition drops the ended-replay buffer and a later
 * chunk's snapshot no longer carries them: acknowledging
 * that later chunk would release the whole retained replay
 * cumulatively, omitted prefix included. Writes for the
 * chat keep resolving false until one of them verifiably
 * stores every omitted id.
 */
function writeSavedChat(
  chatId: string,
  messages: SavedChatMessage[],
  ended: boolean,
  capturedEpoch: string | null,
  replayedIds: ReadonlySet<string> = new Set()
): Promise<boolean> {
  if (!state.settings.saveChats || messages.length === 0) {
    return Promise.resolve(true);
  }
  // Captured at submit time, before queueing: a clear already
  // requested in this tab runs ahead of this write in lock
  // order, and this record is what separates the messages that
  // arrived after that request from the cleared ones.
  const clearAtSubmit =
    pendingSavedChatsClear &&
    capturedEpoch === pendingSavedChatsClear.epochBefore
      ? pendingSavedChatsClear
      : null;
  return runSavedChatsWrite((crossTabLocked) => {
    // Saving may have been turned off while this write queued
    // behind another tab's; honour that instead of storing a
    // transcript the user just opted out of keeping.
    if (!state.settings.saveChats) return true;
    // A clear may have landed while this write waited for the
    // lock, including one queued ahead of it before the caller
    // captured the snapshot: the snapshot then belongs to the
    // cleared epoch and storing it would resurrect cleared
    // messages. Reject it without caching it, so a replay chunk
    // stays unacknowledged and recoverable from the server.
    const currentEpoch = readStorage(SAVED_CHATS_EPOCH_KEY);
    if (currentEpoch !== capturedEpoch) {
      savedChatsEpoch = currentEpoch;
      // Cached entries and a retained replay buffer from before
      // the clear are dropped; ones for a chat that only
      // started after the clear was requested belong to the new
      // epoch and are kept, retagged so later writes merge them.
      // An entry already tagged with the current epoch was
      // cached by a save that ran after the clear landed, so it
      // is post-clear data even when its chat existed at click
      // time, and this later save must not discard it.
      for (const [savedId, cached] of [...unsavedChats]) {
        if (cached.epoch === currentEpoch) continue;
        if (!clearAtSubmit || clearAtSubmit.existingChatIds.has(savedId)) {
          unsavedChats.delete(savedId);
        } else {
          unsavedChats.set(savedId, {
            entry: cached.entry,
            epoch: currentEpoch
          });
        }
      }
      if (
        !clearAtSubmit ||
        !endedReplay ||
        clearAtSubmit.existingChatIds.has(endedReplay.chatId)
      ) {
        endedReplay = null;
      }
      savedChats = loadSavedChats();
      if (!clearAtSubmit) {
        // The whole snapshot is rejected, replayed messages
        // included. Record them like a filter omission: a
        // later chunk captured in the new epoch no longer
        // carries them once the replay buffer above is
        // dropped, and acknowledging it would release them.
        recordOmittedReplayMessages(
          chatId,
          messages
            .map((message) => message.id)
            .filter(
              (id): id is string =>
                typeof id === "string" && replayedIds.has(id)
            )
        );
        return false;
      }
      // Submitted after the clear was requested in this tab:
      // keep only the messages that arrived after the click
      // and store those in the new epoch below. Resumed-history
      // messages for a chat that already existed at click time
      // are dropped first, however late their chunk arrived:
      // the click-time record cannot list history that had not
      // been received yet, so messagesAfterClear alone would
      // mistake it for new messages and restore the cleared
      // archive. Live messages in the same snapshot still go
      // through messagesAfterClear, so one that arrived after
      // the click is kept. Nothing left means the snapshot was
      // cleared history only, and returning false keeps a
      // replay chunk unacknowledged and recoverable.
      if (clearAtSubmit.existingChatIds.has(chatId)) {
        // A removed replayed message may have been sent after
        // the click while disconnected rather than being
        // cleared history; it is not stored below, so record
        // it as omitted for this chat: this write must not
        // let its chunk be acknowledged, and neither must a
        // later chunk whose snapshot no longer carries it.
        recordOmittedReplayMessages(
          chatId,
          messages
            .map((message) => message.id)
            .filter(
              (id): id is string =>
                typeof id === "string" &&
                replayedIds.has(id) &&
                !clearAtSubmit.liveMessageIds.has(id)
            )
        );
        messages = messages.filter(
          (message) =>
            !message.id ||
            !replayedIds.has(message.id) ||
            clearAtSubmit.liveMessageIds.has(message.id)
        );
      }
      messages = messagesAfterClear(messages, clearAtSubmit);
      if (messages.length === 0) return false;
    } else {
      savedChatsEpoch = currentEpoch;
    }
    // Cached entries from before a clear must not come back with
    // this write either; only entries captured in the current
    // epoch may merge into the archive.
    for (const [savedId, cached] of [...unsavedChats]) {
      if (cached.epoch !== currentEpoch) unsavedChats.delete(savedId);
    }
    // Read the latest archive inside the lock, so another tab's
    // saved chats are kept and cannot be overwritten by a stale
    // copy this tab read earlier. Cached entries merge into the
    // stored archive by union, never replace it: a stale cached
    // copy must not override a newer stored one.
    const latest = loadSavedChats();
    const merged = new Map<string, SavedChatEntry>();
    for (const item of latest) merged.set(item.chatId, item);
    for (const [savedId, cached] of unsavedChats) {
      const storedEntry = merged.get(savedId);
      merged.set(
        savedId,
        storedEntry ? mergeSavedEntry(storedEntry, cached.entry) : cached.entry
      );
    }
    const existing = merged.get(chatId);
    // Always union with the existing entry, even for a completed
    // transcript: this snapshot was captured before the write
    // took its turn, so a replacement tab may already have
    // stored and acknowledged newer messages for this chat, and
    // replacing the entry would delete them. Messages are only
    // ever added to a chat, so the union is the transcript.
    const entry: SavedChatEntry = {
      chatId,
      updatedAt: Date.now(),
      ended: ended || Boolean(existing?.ended),
      messages: existing
        ? mergeSavedMessages(existing.messages, messages)
        : messages
    };
    // Reserve one archive slot for this entry: after a backward
    // clock step, saved chats with later updatedAt values could
    // otherwise push it out of the sorted, trimmed archive while
    // the storage write still succeeds, and acknowledging the
    // chunk would release the server's retained replay for a
    // transcript that was never saved.
    const others = [...merged.values()]
      .filter((item) => item.chatId !== chatId)
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, SAVED_CHAT_LIMIT - 1);
    savedChats = [entry, ...others]
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, SAVED_CHAT_LIMIT);
    const survived = savedChats.some((item) => item.chatId === chatId);
    const stored =
      survived &&
      writeStorage(SAVED_CHATS_KEY, JSON.stringify(savedChats));
    // Verify by reading back inside the lock: the entry that
    // would be acknowledged must be in the stored archive with
    // every message this write carried.
    const readBack = stored
      ? loadSavedChats().find((item) => item.chatId === chatId)
      : undefined;
    const storedIds = new Set(
      (readBack?.messages ?? [])
        .map((message) => message.id)
        .filter((id): id is string => typeof id === "string")
    );
    const verified =
      stored &&
      readBack !== undefined &&
      entry.messages.every(
        (message) => message.id === undefined || storedIds.has(message.id)
      );
    if (verified && crossTabLocked) {
      // Entries that survived trimming are durable now; any the
      // trim dropped stay in memory for a later write.
      for (const item of savedChats) unsavedChats.delete(item.chatId);
      // An earlier write may have omitted replayed messages
      // for this chat that a later chunk's snapshot no longer
      // carries. The omission is only over once the stored
      // archive verifiably holds every omitted id -- this
      // write carried them again, or another tab stored them
      // -- because acknowledging any chunk before that would
      // release the server's retained replay cumulatively,
      // omitted prefix included. Until then resolve false so
      // no chunk of this chat is acknowledged.
      const omitted = omittedReplayByChat.get(chatId);
      if (omitted && [...omitted].every((id) => storedIds.has(id))) {
        omittedReplayByChat.delete(chatId);
      }
      return !omittedReplayByChat.has(chatId);
    }
    // Not durable: storage rejected it, verification failed, or
    // another tab could still overwrite it with a stale copy.
    // Keep this chat in the bounded fallback cache for the page
    // until a later write stores it durably or another tab's
    // stored archive is seen to hold it in full.
    rememberUnsavedChat(entry);
    return false;
  }).then((durable) => {
    if (refs.settingsDialog.open) renderSavedChats();
    return durable;
  });
}

/** Server ids of the entries that reached the page as resumed history. */
function replayedIdsOf(messages: UiMessage[]): Set<string> {
  return new Set(
    messages
      .filter((entry) => entry.replayed && entry.serverId !== undefined)
      .map((entry) => entry.serverId as string)
  );
}

function persistCurrentChat(ended: boolean): Promise<boolean> {
  if (!state.chatId) return Promise.resolve(false);
  // The transcript on screen may be partial while history is
  // still arriving in chunks; writeSavedChat unions it into the
  // existing archive, so a partial replay never replaces a
  // complete archive with a truncated one and live messages
  // received during the replay are saved even if the remaining
  // chunks never arrive. The snapshot is taken now,
  // synchronously, so a queued write cannot capture a later
  // chat's messages under this chat's id.
  return writeSavedChat(
    state.chatId,
    toSavedMessages(state.messages),
    ended,
    savedChatsEpoch,
    replayedIdsOf(state.messages)
  );
}

/**
 * Merge one ended replay chunk into the retained transcript and
 * the saved archive. The chat is not reopened; once the final
 * chunk lands, the archive holds the complete transcript,
 * including any live messages received before the chat ended.
 */
function mergeEndedReplayChunk(
  message: Extract<ServerMessage, { type: "resumed" }>
): Promise<boolean> {
  // Another tab may have cleared the archive since the buffer
  // was retained; learn that before merging, or this chunk's
  // snapshot would carry the pre-clear messages back in.
  dropPreClearUnsavedChats();
  if (!endedReplay || endedReplay.chatId !== message.chatId) {
    endedReplay = { chatId: message.chatId, messages: [] };
  }
  const known = new Set(
    endedReplay.messages
      .map((entry) => entry.serverId)
      .filter((id): id is string => typeof id === "string")
  );
  for (const entry of message.messages) {
    if (known.has(entry.id)) continue;
    known.add(entry.id);
    endedReplay.messages.push({
      key: `srv:${entry.id}`,
      serverId: entry.id,
      clientMsgId: entry.clientMsgId,
      from: entry.from,
      text: entry.text,
      createdAt: entry.createdAt,
      seq: entry.seq,
      status: "sent",
      replayed: true,
      order: nextOrder()
    });
  }
  endedReplay.messages = sortMessages(endedReplay.messages);
  const snapshot = toSavedMessages(endedReplay.messages);
  const replayedIds = replayedIdsOf(endedReplay.messages);
  if (!message.moreHistory) endedReplay = null;
  // Tag the snapshot with the epoch it was captured in: if a
  // clear queued ahead of this write lands first, writeSavedChat
  // rejects the replayed part inside the lock instead of
  // restoring the cleared prefix, and a chunk with nothing else
  // to store stays unacknowledged. Live messages retained in
  // the buffer from before the chat left the screen are not
  // tagged replayed, so one that arrived after a clear click
  // is still stored.
  return writeSavedChat(
    message.chatId,
    snapshot,
    true,
    savedChatsEpoch,
    replayedIds
  );
}

function renderSavedChats(): void {
  const box = refs.savedChats;
  box.replaceChildren();

  if (savedChats.length === 0) {
    const empty = document.createElement("p");
    empty.className = "panel-empty";
    empty.textContent = "No saved chats yet. Turn on saving to keep chats on this device.";
    box.append(empty);
    refs.clearChatsBtn.disabled = true;
    return;
  }

  refs.clearChatsBtn.disabled = false;
  for (const chat of savedChats) {
    const details = document.createElement("details");
    details.className = "saved-chat";

    const summary = document.createElement("summary");
    const count = chat.messages.length === 1 ? "1 message" : `${chat.messages.length} messages`;
    summary.textContent = `${dateTimeFormatter.format(new Date(chat.updatedAt))} · ${count}`;
    details.append(summary);

    const thread = document.createElement("div");
    thread.className = "saved-thread";
    for (const message of chat.messages) {
      const line = document.createElement("p");
      line.className = `saved-msg saved-msg-${message.from}`;
      line.textContent = `${message.from === "you" ? "You" : "Stranger"}: ${message.text}`;
      thread.append(line);
    }
    details.append(thread);
    box.append(details);
  }
}

function friendRow(label: string, actions: HTMLButtonElement[], status?: string): HTMLLIElement {
  const item = document.createElement("li");
  item.className = "friend-item";

  const text = document.createElement("span");
  text.className = "friend-name";
  text.textContent = label;
  item.append(text);

  if (status) {
    const note = document.createElement("span");
    note.className = "friend-status";
    note.textContent = status;
    item.append(note);
  }

  const box = document.createElement("span");
  box.className = "friend-actions";
  for (const action of actions) box.append(action);
  item.append(box);
  return item;
}

function friendAction(label: string, dataKey: string, seatId: string, primary = false): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `btn btn-small ${primary ? "btn-primary" : "btn-secondary"}`;
  button.textContent = label;
  button.dataset[dataKey] = seatId;
  return button;
}

function renderFriends(): void {
  const { friends, incoming, outgoing } = state.friends;
  refs.friendCount.hidden = friends.length === 0;
  refs.friendCount.textContent = String(friends.length);

  const box = refs.friendsBody;
  box.replaceChildren();
  let sections = 0;

  const addSection = (title: string, items: HTMLLIElement[]): void => {
    const heading = document.createElement("h3");
    heading.className = "panel-subtitle";
    heading.textContent = title;
    const list = document.createElement("ul");
    list.className = "friend-list";
    for (const item of items) list.append(item);
    box.append(heading, list);
    sections += 1;
  };

  if (incoming.length > 0) {
    addSection(
      "Requests for you",
      incoming.map((request) =>
        friendRow(
          request.label,
          [
            friendAction("Accept", "friendAccept", request.seatId, true),
            friendAction("Decline", "friendDecline", request.seatId)
          ],
          "wants to be friends"
        )
      )
    );
  }

  if (friends.length > 0) {
    addSection(
      "Your friends",
      friends.map((friend) => {
        const actions: HTMLButtonElement[] = [];
        if (friend.online) actions.push(friendAction("Invite", "friendInvite", friend.seatId, true));
        actions.push(friendAction("Remove", "friendRemove", friend.seatId));
        return friendRow(friend.label, actions, friend.online ? "Online now" : "Offline");
      })
    );
  }

  if (outgoing.length > 0) {
    addSection(
      "Waiting for a reply",
      outgoing.map((request) => friendRow(request.label, [], "Request sent"))
    );
  }

  if (sections === 0) {
    const empty = document.createElement("p");
    empty.className = "panel-empty";
    empty.textContent = 'No friends yet. Meet someone in a chat and press "Add friend".';
    box.append(empty);
  }

  renderInvite();
}

function renderInvite(): void {
  const invite = state.friends.invites[0];
  const atRest = state.view === "idle" || (state.view === "chat" && state.chatEnded);
  const show = Boolean(invite) && atRest && !isBanned();
  refs.invitePanel.hidden = !show;
  if (show && invite) {
    refs.inviteText.textContent = `${invite.label} invited you to a private chat.`;
    refs.inviteAccept.disabled = state.net !== "online";
    refs.inviteDecline.disabled = state.net !== "online";
  }
}

function hideUndoBar(): void {
  if (pendingUndo) {
    window.clearTimeout(pendingUndo.timer);
    pendingUndo = null;
  }
  refs.undoBar.hidden = true;
  refs.undoText.textContent = "";
}

function showUndoBar(label: string, seatId: string): void {
  hideUndoBar();
  const timer = window.setTimeout(() => {
    hideUndoBar();
  }, 8000);
  pendingUndo = { seatId, label, timer };
  refs.undoText.textContent = `${label} removed from friends.`;
  refs.undoBar.hidden = false;
}

function onUndoRemove(): void {
  if (!pendingUndo) return;
  const { seatId } = pendingUndo;
  hideUndoBar();
  if (!socketSend({ type: "friend_restore", seatId })) {
    refs.friendsNote.textContent = "You are offline. The friend could not be restored.";
  }
}

function onInviteClick(accept: boolean): void {
  const invite = state.friends.invites[0];
  if (!invite) return;
  if (!socketSend({ type: "friend_invite_respond", seatId: invite.seatId, accept })) {
    showNotice("Still offline. Try again when the status says Online.");
  }
}

function onFriendBtnClick(): void {
  const chatId = state.chatId;
  if (!canChat() || !chatId || friendRequestPending) return;
  if (!socketSend({ type: "friend_request", chatId })) {
    showNotice("Still offline. Try again when the status says Online.");
    return;
  }
  friendRequestPending = true;
  renderComposer();
  showNotice("Friend request sent.");
}

function onFriendsBodyClick(event: MouseEvent): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const button = target.closest<HTMLButtonElement>("button");
  if (!button) return;
  const dataset = button.dataset;
  refs.friendsNote.textContent = "";

  if (dataset.friendAccept && dataset.friendAccept.length > 0) {
    socketSend({ type: "friend_respond", seatId: dataset.friendAccept, accept: true });
  } else if (dataset.friendDecline && dataset.friendDecline.length > 0) {
    socketSend({ type: "friend_respond", seatId: dataset.friendDecline, accept: false });
  } else if (dataset.friendInvite && dataset.friendInvite.length > 0) {
    const friend = state.friends.friends.find((item) => item.seatId === dataset.friendInvite);
    if (socketSend({ type: "friend_invite", seatId: dataset.friendInvite })) {
      refs.friendsNote.textContent = `Invite sent to ${friend?.label ?? "your friend"}.`;
    }
  } else if (dataset.friendRemove && dataset.friendRemove.length > 0) {
    const friend = state.friends.friends.find((item) => item.seatId === dataset.friendRemove);
    if (socketSend({ type: "friend_remove", seatId: dataset.friendRemove })) {
      showUndoBar(friend?.label ?? "Friend", dataset.friendRemove);
    }
  }
}

function onThemeChange(): void {
  const value = refs.themeSelect.value;
  state.settings.theme = value === "dusk" || value === "system" ? value : "light";
  applyTheme(state.settings.theme);
  saveSettings();
}

function onNotifyToggle(): void {
  if (!("Notification" in window)) {
    refs.notifyToggle.checked = false;
    state.settings.notify = false;
    saveSettings();
    renderNotifyStatus();
    return;
  }
  if (!refs.notifyToggle.checked) {
    state.settings.notify = false;
    saveSettings();
    renderNotifyStatus();
    return;
  }
  if (Notification.permission === "granted") {
    state.settings.notify = true;
    saveSettings();
    renderNotifyStatus();
    return;
  }
  if (Notification.permission === "denied") {
    refs.notifyToggle.checked = false;
    state.settings.notify = false;
    saveSettings();
    renderNotifyStatus();
    return;
  }
  void Notification.requestPermission().then((permission) => {
    const granted = permission === "granted";
    state.settings.notify = granted;
    refs.notifyToggle.checked = granted;
    saveSettings();
    renderNotifyStatus();
  });
}

function onCreateBackupCode(): void {
  refs.backupCode.hidden = true;
  refs.backupCode.textContent = "";
  if (!socketSend({ type: "backup_code_create" })) {
    refs.backupStatus.textContent = "You are offline. Try again when the status says Online.";
    return;
  }
  refs.backupStatus.textContent = "Creating a code…";
}

function onRedeemBackupCode(): void {
  const code = refs.backupInput.value.trim();
  if (!code) {
    refs.backupStatus.textContent = "Type a backup code first.";
    return;
  }
  if (!socketSend({ type: "backup_redeem", code })) {
    refs.backupStatus.textContent = "You are offline. Try again when the status says Online.";
    return;
  }
  refs.backupStatus.textContent = "Checking code…";
}

function onClearSavedChats(): void {
  // Record what exists at click time before queueing, so a
  // save submitted after the click but before the locked
  // callback runs -- a new match and message while the lock is
  // occupied -- is recognised as a new save instead of being
  // rejected with the cleared snapshots (see writeSavedChat).
  const clearRequest = capturePendingSavedChatsClear(pendingSavedChatsClear);
  pendingSavedChatsClear = clearRequest;
  // Drop the ended-replay buffer at click time, before the
  // clear is queued: a chunk arriving after the click but
  // before the locked callback runs would otherwise merge into
  // the pre-clear buffer and queue a snapshot, after the clear,
  // that restores the cleared transcript. Writes queued before
  // the click requested the lock first and are removed by the
  // clear; chunks after the click start a new buffer.
  endedReplay = null;
  // Clear under the same cross-tab lock as the archive writes,
  // requested in call order: writes submitted before the clear
  // land first and are discarded by it, and another tab's write
  // must not interleave with the removal. The clear also starts
  // a new archive epoch, so a tab still holding cached entries
  // from before the clear drops them instead of merging them
  // back on its next write. A write submitted after the clear
  // may still store its chat; that is a new save, not a
  // resurrection.
  refs.savedChatsStatus.textContent = "";
  void runSavedChatsWrite(() => {
    try {
      const nextEpoch = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      // The new epoch is what tells other tabs to drop their
      // pre-clear caches. If it cannot be stored (for example a
      // full localStorage), removing the archive anyway would
      // leave those tabs on the old epoch, free to merge cleared
      // messages back in, so abort the clear and keep the archive
      // until the epoch write can succeed.
      if (
        !writeStorage(SAVED_CHATS_EPOCH_KEY, nextEpoch) ||
        readStorage(SAVED_CHATS_EPOCH_KEY) !== nextEpoch
      ) {
        return false;
      }
      savedChatsEpoch = nextEpoch;
      // The whole fallback cache goes with the archive. Every
      // entry in it was cached by a write that requested the
      // lock before this clear, so it predates the click --
      // including a pre-click write for a chat that had already
      // left the screen and so was missing from the click-time
      // record, which retagging by chat id would have kept as
      // post-clear data and later merged back. A save submitted
      // after the click requests the lock after this clear, so
      // it cannot have populated the cache yet; when it runs it
      // caches under the new epoch if it still cannot store.
      unsavedChats.clear();
      removeStorage(SAVED_CHATS_KEY);
      if (readStorage(SAVED_CHATS_KEY) !== null) {
        // The epoch moved but the archive itself is still stored;
        // show what is actually there instead of an empty list.
        savedChats = loadSavedChats();
        return false;
      }
      savedChats = [];
      return true;
    } finally {
      // Saves queued behind this clear captured the record at
      // submit time; saves submitted from now on carry the new
      // epoch and need no record. A second clear still queued
      // keeps its own record.
      if (pendingSavedChatsClear === clearRequest) {
        pendingSavedChatsClear = null;
      }
    }
  }).then((cleared) => {
    renderSavedChats();
    refs.savedChatsStatus.textContent = cleared
      ? ""
      : "Saved chats could not be cleared because browser storage is full or blocked. Nothing was deleted; free up space and try again.";
  });
}

// --- Config and boot --------------------------------------------------------

async function loadPublicConfig(): Promise<void> {
  try {
    const response = await fetch("/api/config", { headers: { Accept: "application/json" } });
    if (!response.ok) return;
    const config = (await response.json()) as {
      maxMessageLength?: unknown;
      maxRawMessageLength?: unknown;
      reportSnapshotEnabled?: unknown;
    };
    if (typeof config.reportSnapshotEnabled === "boolean") {
      state.reportSnapshotEnabled = config.reportSnapshotEnabled;
    }
    if (typeof config.maxMessageLength === "number" && config.maxMessageLength > 0) {
      state.maxMessageLength = config.maxMessageLength;
    }
    if (typeof config.maxRawMessageLength === "number" && config.maxRawMessageLength > 0) {
      state.maxRawMessageLength = config.maxRawMessageLength;
    }
    renderComposer();
  } catch {
    // Defaults stay in place when the config request fails.
  }
}

refs.friendsBtn.addEventListener("click", () => {
  refs.friendsNote.textContent = "";
  renderFriends();
  refs.friendsDialog.showModal();
});
refs.friendsClose.addEventListener("click", () => refs.friendsDialog.close());
refs.friendsBody.addEventListener("click", onFriendsBodyClick);
refs.undoBtn.addEventListener("click", onUndoRemove);
refs.inviteAccept.addEventListener("click", () => onInviteClick(true));
refs.inviteDecline.addEventListener("click", () => onInviteClick(false));
refs.logoutOthersBtn.addEventListener("click", () => {
  refs.backupStatus.textContent = socketSend({ type: "seat_logout_others" })
    ? "Signing out other devices…"
    : "You are offline. Try again when the status says Online.";
});
refs.settingsBtn.addEventListener("click", () => {
  refs.backupStatus.textContent = "";
  refs.savedChatsStatus.textContent = "";
  renderSettingsForm();
  renderSavedChats();
  refs.settingsDialog.showModal();
});
refs.settingsClose.addEventListener("click", () => refs.settingsDialog.close());
refs.themeSelect.addEventListener("change", onThemeChange);
refs.soundToggle.addEventListener("change", () => {
  state.settings.sound = refs.soundToggle.checked;
  saveSettings();
});
refs.notifyToggle.addEventListener("change", onNotifyToggle);
refs.saveChatsToggle.addEventListener("change", () => {
  state.settings.saveChats = refs.saveChatsToggle.checked;
  saveSettings();
  if (state.settings.saveChats) void persistCurrentChat(false);
});
refs.backupCreateBtn.addEventListener("click", onCreateBackupCode);
refs.backupRedeemBtn.addEventListener("click", onRedeemBackupCode);
refs.backupInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    onRedeemBackupCode();
  }
});
refs.clearChatsBtn.addEventListener("click", onClearSavedChats);
refs.friendBtn.addEventListener("click", onFriendBtnClick);
if (typeof window.matchMedia === "function") {
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (state.settings.theme === "system") applyTheme("system");
  });
}
refs.findBtn.addEventListener("click", onFindClick);
refs.cancelBtn.addEventListener("click", onCancelClick);
refs.endBtn.addEventListener("click", onEndClick);
refs.blockBtn.addEventListener("click", onBlockClick);
refs.reportBtn.addEventListener("click", onReportClick);
refs.reportCancel.addEventListener("click", closeReportDialog);
refs.reportForm.addEventListener("submit", onReportSubmit);
refs.appealForm.addEventListener("submit", onAppealSubmit);
refs.bannerAction.addEventListener("click", onBannerAction);
refs.composer.addEventListener("submit", onComposerSubmit);
refs.messageInput.addEventListener("input", onInput);
refs.messageInput.addEventListener("keydown", onKeyDown);
refs.messageInput.addEventListener("blur", stopTyping);
refs.messages.addEventListener("click", onMessagesClick);

window.addEventListener("online", () => {
  if (!ws || ws.readyState === WebSocket.CLOSED) manualReconnect();
});
// Keep saved chats in step when another tab adds, changes, or clears them.
window.addEventListener("storage", (event) => {
  if (
    event.key !== null &&
    event.key !== SAVED_CHATS_KEY &&
    event.key !== SAVED_CHATS_EPOCH_KEY
  ) {
    return;
  }
  // A clear in another tab starts a new epoch: cached entries
  // from before it are dropped, not merged back.
  dropPreClearUnsavedChats();
  const stored = loadSavedChats();
  if (
    stored.length === 0 &&
    (event.key === null || event.newValue === null)
  ) {
    // The archive itself was removed in another tab (or storage
    // was cleared) without an epoch this tab can see, for
    // example by an older tab: the fallback cache must not
    // resurrect it on the next write either.
    unsavedChats.clear();
    endedReplay = null;
    savedChats = [];
    if (refs.settingsDialog.open) renderSavedChats();
    return;
  }
  reconcileUnsavedChats(stored);
  const merged = new Map<string, SavedChatEntry>();
  for (const item of stored) merged.set(item.chatId, item);
  for (const [chatId, cached] of unsavedChats) {
    const storedEntry = merged.get(chatId);
    merged.set(
      chatId,
      storedEntry ? mergeSavedEntry(storedEntry, cached.entry) : cached.entry
    );
  }
  savedChats = [...merged.values()]
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, SAVED_CHAT_LIMIT);
  if (refs.settingsDialog.open) renderSavedChats();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) resetTitleOnFocus();
});

applyTheme(state.settings.theme);
renderSettingsForm();
renderFriends();
renderSavedChats();
renderAll(true);
void loadPublicConfig();
connect();
