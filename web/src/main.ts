import "@fontsource-variable/fraunces";
import "@fontsource-variable/instrument-sans";
import "./styles.css";
import type {
  ClientMessage,
  LeftReason,
  MessageView,
  ReportCategory,
  ServerMessage
} from "../../src/protocol.js";

type View = "idle" | "searching" | "chat";
type NetState = "connecting" | "online" | "reconnecting" | "replaced";
type MessageStatus = "pending" | "sent" | "failed";
type BannerMode = "" | "find" | "reconnect";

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
  order: number;
}

interface AppState {
  view: View;
  net: NetState;
  online: number;
  token: string | null;
  chatId: string | null;
  partnerPresent: boolean;
  chatEnded: boolean;
  endedReason: "left" | "timeout" | null;
  messages: UiMessage[];
  partnerTyping: boolean;
  notice: string;
  maxMessageLength: number;
  maxRawMessageLength: number;
  bannedUntil: number | null;
  appealSent: boolean;
}

const TOKEN_KEY = "bal_token";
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

const refs = {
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
  partnerPresent: false,
  chatEnded: false,
  endedReason: null,
  messages: [],
  partnerTyping: false,
  notice: "",
  maxMessageLength: DEFAULT_MAX_LENGTH,
  maxRawMessageLength: DEFAULT_MAX_RAW_LENGTH,
  bannedUntil: null,
  appealSent: false
};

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
    const hello: ClientMessage = state.token ? { type: "hello", token: state.token } : { type: "hello" };
    socket.send(JSON.stringify(hello));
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
    case "online":
      state.online = message.count;
      renderChrome();
      break;
    case "resumed":
      onResumed(message);
      break;
    case "searching":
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
  const previousChatId = state.chatId;
  const keepLocal = previousChatId !== null && previousChatId === message.chatId;

  if (!keepLocal) clearPendingTimers();

  const historyItems: UiMessage[] = message.messages.map((entry) => ({
    key: `srv:${entry.id}`,
    serverId: entry.id,
    clientMsgId: entry.clientMsgId,
    from: entry.from,
    text: entry.text,
    createdAt: entry.createdAt,
    seq: entry.seq,
    status: "sent",
    order: nextOrder()
  }));

  const ownClientIds = new Set(
    message.messages
      .filter((entry) => entry.from === "you" && typeof entry.clientMsgId === "string")
      .map((entry) => entry.clientMsgId as string)
  );

  const leftovers = keepLocal
    ? state.messages.filter(
        (entry) =>
          entry.from === "you" &&
          entry.status !== "sent" &&
          typeof entry.clientMsgId === "string" &&
          !ownClientIds.has(entry.clientMsgId)
      )
    : [];

  state.chatId = message.chatId;
  state.partnerPresent = message.partnerPresent;
  state.chatEnded = false;
  state.endedReason = null;
  state.partnerTyping = false;
  state.messages = sortMessages([...historyItems, ...leftovers]);
  if (!keepLocal) state.notice = "";
  disarmBlock();
  closeReportDialog();

  setView("chat");

  // Anything still pending was not confirmed before the drop. Resend it with the same clientMsgId.
  const pending = state.messages.filter((entry) => entry.from === "you" && entry.status === "pending");
  for (const entry of pending) transmit(entry);
}

function onMatched(chatId: string): void {
  clearPendingTimers();
  state.chatId = chatId;
  state.partnerPresent = true;
  state.chatEnded = false;
  state.endedReason = null;
  state.partnerTyping = false;
  state.messages = [];
  state.notice = "";
  disarmEnd();
  disarmBlock();
  closeReportDialog();
  setView("chat");
}

function onLeft(reason: LeftReason): void {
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
  renderChrome();
  renderMessages(false);
}

function onAck(message: Extract<ServerMessage, { type: "ack" }>): void {
  clearPendingTimer(message.clientMsgId);
  const entry = state.messages.find(
    (candidate) => candidate.from === "you" && candidate.clientMsgId === message.clientMsgId
  );
  if (!entry) return;

  entry.serverId = message.messageId;
  entry.seq = message.seq;
  entry.createdAt = message.createdAt;
  entry.status = "sent";
  entry.key = `srv:${message.messageId}`;

  state.messages = sortMessages(
    state.messages.filter((candidate) => candidate === entry || candidate.serverId !== message.messageId)
  );
  renderChrome();
  renderMessages(false);
}

function onError(message: Extract<ServerMessage, { type: "error" }>): void {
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
  clearPendingTimers();
  closeReportDialog();
  state.chatId = null;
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
    replaced: "Paused"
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
  if (!socketSend({ type: "report", chatId, category, note })) {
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

// --- Config and boot --------------------------------------------------------

async function loadPublicConfig(): Promise<void> {
  try {
    const response = await fetch("/api/config", { headers: { Accept: "application/json" } });
    if (!response.ok) return;
    const config = (await response.json()) as {
      maxMessageLength?: unknown;
      maxRawMessageLength?: unknown;
    };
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
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) resetTitleOnFocus();
});

renderAll(true);
void loadPublicConfig();
connect();
