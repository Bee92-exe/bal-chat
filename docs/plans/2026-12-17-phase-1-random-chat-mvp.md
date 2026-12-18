# BAL-Chat Phase 1: Random-Chat MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking. Status: complete for Phase 0 and Phase 1.

**Goal:** Two strangers can open BAL-Chat, get matched at random, send text in a private one-to-one room, survive a short connection drop, retry a message safely, and leave without an account.

**Architecture:** One Node.js process serves a Fastify HTTP service, a `ws` WebSocket endpoint at `/ws`, and the built Vite page. `ChatService` keeps matching, active chats, and grace timers in memory; `Store` persists sessions, chats, and messages in SQLite. Every state change is a typed JSON message described in `src/protocol.ts`. The page is plain TypeScript with a small state store and DOM renderer.

**Tech Stack:** TypeScript (NodeNext for server, ESM for web), Node.js 22+, Fastify 5, `ws` 8, `better-sqlite3`, SQLite, dotenv, Vite 8, Vitest 5, plain HTML/CSS, Docker.

**Spec:** [PRODUCT.md](../../PRODUCT.md), [DESIGN.md](../../DESIGN.md), [README.md](../../README.md)

## Global Constraints

- Project name is **BAL-Chat**. Folder is the existing `bal-chat` workspace. No push, remote, or deploy.
- License is MIT. No copied code, text, logo, or images from any other product.
- No user accounts. Session token in tab `sessionStorage`; token hash in SQLite.
- No framework on the page. No inline scripts or inline styles under the CSP.
- Default message limit 500 characters; default grace 30000 ms; default retention 24 hours; default rate limit 20 new messages per 10 seconds per session.
- `clientMsgId` matches `^[A-Za-z0-9_-]{8,64}$`. A retry must never store or forward a second copy.
- Keep the server single-process for Phase 1. Document that live chats do not survive a restart.

## Review Focus

- A retry that arrives after the chat ended must still return the original ack, not `not_in_chat`.
- A retry that arrives after reconnect must bypass the rate limit and partner-presence checks.
- A second socket for the same session must not tell the partner "away", and the old socket must stop acting immediately.
- A client that disconnects while waiting must leave the queue before the next pair is formed.
- Messages stored while the partner is away must appear once in `resumed.messages`, with `from` set from the viewer's side.
- All user text reaches the DOM through `textContent`; no `innerHTML`.
- Client retry timers must be cleared on ack, send error, chat end, and reset.

---

### Task 1: Project foundations and test harness

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsconfig.test.json`, `vitest.config.ts`, `.gitignore`, `.env.example`, `LICENSE`
- Create: `tests/helpers.ts`

**Interfaces:**
- Produces: `startTestServer(overrides?: Partial<Config>)`, `TestClient.connect(url)`, `.hello(token?)`, `.next(type, pred?, timeoutMs?)`, `.send()`, `.sendRaw()`, `.expectNo()`, `.terminate()`, `.close()`, `.waitClose()`, `connectClient(server, bag, token?)`, `matchPair(server, bag)`.
- `TestServer` exposes `url`, `wsUrl`, `app`, `store`, `service`, `config`, and `close()`.

- [x] Write the test helper against the intended `buildApp` and protocol types.
- [x] Start a real server on port 0 with a temp database and `logger: false`.
- [x] Run `npm test` before implementation. Expected: suites fail because `src/app.ts` does not exist yet.
- [x] Run `npm install` and approve the `better-sqlite3` and `esbuild` install scripts for npm 11.
- [x] Verify helper compiles with `npx tsc -p tsconfig.test.json`.

### Task 2: Config, protocol, and SQLite store

**Files:**
- Create: `src/config.ts`, `src/protocol.ts`, `src/store.ts`
- Test: `tests/app.test.ts`

**Interfaces:**
- `loadConfig(env?): Config` with `host`, `port`, `dbPath`, `publicDir`, `reconnectGraceMs`, `messageMaxLength`, `retentionHours`, `rateLimitWindowMs`, `rateLimitMax`, `logLevel`.
- `parseClientMessage(raw): ParseResult`; `PROTOCOL_VERSION = 1`; `CLIENT_MESSAGE_ID_PATTERN`.
- `new Store(dbPath)` with `createSession`, `findSessionByToken`, `touchSession`, `createChat`, `getActiveChatForSession`, `endChat`, `endAllActiveChats`, `findMessageByClientId`, `insertMessage`, `getMessages`, `cleanup`, `close`.

- [x] Write failing tests for `/api/health`, `/api/config`, and security headers.
- [x] Implement `Config` with integer ranges and log-level validation.
- [x] Implement `parseClientMessage` with size limit, JSON object check, type switch, field checks, and error details.
- [x] Implement SQLite schema with `UNIQUE(sender_session, client_msg_id)` and `UNIQUE(chat_id, seq)`, cascading message delete when a chat is removed, and foreign keys enabled.
- [x] Implement `insertMessage` as a transaction: existing `(sender, clientMsgId)` returns `duplicate: true`; new rows take `MAX(seq) + 1`.
- [x] Implement cleanup of ended chats older than cutoff, then unreferenced sessions.

### Task 3: Matching and chat service

**Files:**
- Create: `src/chat-service.ts`
- Test: `tests/matching.test.ts`

**Interfaces:**
- `Connection { id; send(message): boolean; close(code, reason): void }`.
- `ChatService`: `attach`, `handleRaw`, `detach`, `getOnlineCount`, `shutdown`.
- Options: `{ graceMs; maxMessageLength; rateLimitWindowMs; rateLimitMax }`.

- [x] Write failing tests for pairing, opposite roles, no self-match on double `find`, cancel, disconnect while waiting, leave, and search again after leave.
- [x] Implement `handleHello`: token lookup or new session, takeover of a live socket with close code 4001, clear queued state, send `ready`, broadcast `online`, optionally resume.
- [x] Implement `find`, `cancel_find`, and `tryMatch` over a lazily filtered FIFO queue. Reject `find` during an active chat.
- [x] Implement `leave` and timeout with a shared `endChat` that clears both `chatId`s and grace timers and tells each side the right event.
- [x] Run `npx vitest run tests/matching.test.ts`. Expected: passes.

### Task 4: Protocol validation, rate limiting, and HTTP/WS app

**Files:**
- Create: `src/app.ts`, `src/server/main.ts`
- Test: `tests/protocol.test.ts`, `tests/app.test.ts`

**Interfaces:**
- `buildApp({ config?, logger? }): Promise<{ app, store, service, config }>`.
- `/api/health` returns `{ ok: true, name: "BAL-Chat", version: "0.1.0" }`.
- `/api/config` returns `{ protocol: 1, maxMessageLength, reconnectGraceMs, retentionHours }`.

- [x] Write failing tests for bad JSON, hello first, second hello, unknown types, ping/pong, empty/too-long/badly-typed messages, short client id, send before a partner, and rate limiting with a short custom window.
- [x] Implement `ChatService.handleSend`: duplicate check first, then active chat, normalize line endings and trim, code-point length check, rolling per-session rate window, transaction insert, ack, forward once.
- [x] Implement `typing` forwarding only to a present partner.
- [x] Configure Fastify: static files from `PUBLIC_DIR` when present, CSP and security headers, no-store for API, immutable assets, no-cache for HTML.
- [x] Attach `WebSocketServer({ noServer: true, maxPayload: 16384 })` to the Fastify server's `upgrade` event for `/ws` only.
- [x] Add server heartbeat (30 s), connection wrapper, binary frame rejection, `shutdown()` on close.
- [x] Implement `src/server/main.ts`: dotenv, listen, startup and hourly retention cleanup, SIGINT/SIGTERM close.
- [x] Run `npm test`. Expected: all protocol and app tests pass.

### Task 5: Reconnect and duplicate-message retry

**Files:**
- Modify: `src/chat-service.ts`
- Test: `tests/reconnect.test.ts`, `tests/duplicate-retry.test.ts`

**Interfaces:**
- Disconnect schedules `setTimeout(graceMs)` only when the closed socket is still the session's current socket.
- Resume cancels the timer, marks the seat present, sends `resumed` with up to 500 history rows mapped to `you`/`them`, and sends `partner_back` only if the seat was marked away.
- Retry lookup precedes chat-state, text, and rate-limit checks.

- [x] Write failing tests for resume and replay, ack with `delivered: false` while away, grace timeout and re-match, socket takeover without `partner_away`.
- [x] Write failing tests for same-id retry, retry after reconnect, and retry of a message stored while the partner was away.
- [x] Implement detach: remove from queue, mark absent, notify partner with `partner_away`, schedule timer, broadcast `online`.
- [x] Implement timeout expiry: end only if the session is still disconnected, still in the same chat, and the chat still exists.
- [x] Implement resume and correct history projection (`from: "you"` with `clientMsgId`, `from: "them"` without).
- [x] Run `npm test`. Expected: all 22 tests pass, including both reconnect and duplicate files.

### Task 6: Plain TypeScript chat page and visual direction

**Files:**
- Create: `web/index.html`, `web/src/main.ts`, `web/src/styles.css`, `web/public/favicon.svg`, `web/vite.config.ts`, `web/tsconfig.json`
- Read direction from: `DESIGN.md`

- [x] Write the page structure: header, intro with thread figure, house notes, chat panel with idle/searching/chat screens, chat banner, message log, composer, footer.
- [x] Use locally bundled Fraunces and Instrument Sans; no remote font or script request.
- [x] Implement the client state store and full-state render functions using DOM APIs and `textContent`.
- [x] Implement socket lifecycle: hello on open, heartbeat, exponential reconnect 500 ms to 8 s, 4001 takeover pause with "Use this tab".
- [x] Implement message lifecycle: optimistic pending row, `clientMsgId`, ack matching, delayed idempotent resend, failed row with Retry only while the chat is active.
- [x] Implement resumed history merge: server history wins; local own pending/failed rows remain only if their `clientMsgId` is absent; pending rows are resent after render.
- [x] Implement two-step End chat and "Find someone new" after partner leave or timeout.
- [x] Implement typing signal with a 1.5 s start throttle and 2.2 s stop timer; stop on submit, blur, leave, and chat end.
- [x] Style idle, searching, chat, away, ended, and connection banners; honor reduced motion; stack below 980px and tighten below 600px.
- [x] Add Vite proxy for `/api` and `/ws` to `127.0.0.1:3000`.
- [x] Check `npm run typecheck` and `npm run build`. Expected: CSS, JS, fonts, and hashed assets are emitted to `web/dist`.

### Task 7: Phase 0 delivery files

**Files:**
- Create: `README.md`, `PRODUCT.md`, `DESIGN.md`, `Dockerfile`, `docker-compose.yml`, `.github/workflows/ci.yml`, `.dockerignore`

- [x] Write README with quick start, config table, protocol tables, reconnect and retry behavior, storage limits, tests, Docker, layout, roadmap, and credits.
- [x] Write `PRODUCT.md` for scope and constraints and `DESIGN.md` for direction, tokens, states, motion, and accessibility.
- [x] Add a multi-stage Node 22 Dockerfile with non-root user, data volume, and health check.
- [x] Add Compose with loopback port binding and env values matching `.env.example`.
- [x] Add GitHub Actions CI: Node 22, `npm ci`, typecheck, test, build.
- [x] Do not add a remote or push.

## Final verification

```bash
npm run typecheck   # exit 0
npm test            # 5 files, 22 tests passed
npm run build       # exit 0
npm start           # serves page, /api, /ws from one process
```

## Follow-ups for Phase 2+

- Moderation tiers, allowlist, and context rules for Bangla, Banglish, and English (write original lists; do not copy another site's rules).
- Reports, blocks, strike ladder, ban page and appeal, moderator controls.
- Per-IP rate limits and bot checks before any public launch.
- Multi-instance design (shared queue and pub/sub, or sticky sessions with shared chat state) if one process is not enough.
