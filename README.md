# BAL-Chat

Anonymous one-to-one text chat for two strangers. No account, no profile, no photos. Open a seat, talk to one person, leave when you want.

This folder holds Phase 0 (foundations) and Phase 1 (core random-chat MVP) of the BAL-Chat rebuild. It is a clean TypeScript implementation. It does not copy code, text, logos, or images from any other chat site.

## What works now

- **Random matching.** One waiting person is paired with the next waiting person. A person cannot match with themselves or with someone already in a chat.
- **One-to-one text chat.** Messages have server sequence numbers. Typical text rules apply: trimmed text, 1 to 500 characters, basic per-session rate limit.
- **Typing signal and leave.** The other person sees "Stranger is typing…". Ending a chat frees both people to search again.
- **Reconnect in a short window.** If a socket drops, the partner sees "holding their seat". The chat stays open for `RECONNECT_GRACE_MS` (default 30 seconds). A return with the session token restores the same chat and replays missed messages. If time runs out, the chat ends for both.
- **Safe retry.** Each outgoing message has a `clientMsgId`. The sender can resend it after a lost ack or a reconnect. The server stores it once and returns the first ack.
- **Plain TypeScript chat page.** Idle, searching, chat, partner away, partner left, and reconnecting states. No frontend framework.
- **Single-machine storage.** SQLite keeps sessions, chats, and messages. Ended chats older than `RETENTION_HOURS` (default 24) are removed on startup and then once per hour.
- **Hardening basics.** Strict message parsing, frame size limit, per-session message rate limit, security headers, WebSocket heartbeat, and graceful shutdown.
- **Tests, CI, Docker.** 22 tests cover matching, protocol, reconnect, and duplicate retries. GitHub Actions runs typecheck, tests, and build. A multi-stage Dockerfile and Compose file build one service.

## Not in Phase 1

These stay out until later phases: moderation rules, reports, blocking, bans and appeals, friends, backup codes, saved chats, themes and sound settings, admin pages, CAPTCHA and bot checks, image sharing, multi-node sync, and email or password sign-in.

BAL-Chat has no user accounts by design. A session is a random token kept in the browser tab's `sessionStorage`.

## Quick start

Needs Node.js 22 or newer.

```bash
npm install
npm run build
npm start
```

Open <http://127.0.0.1:3000>. To try a chat on one computer, open the site in two separate browser profiles, or in a normal window and a private window. Each tab gets its own session.

For development with hot reload:

```bash
npm run dev
```

The page runs at <http://127.0.0.1:5173> and proxies `/api` and `/ws` to the server on port 3000.

Copy `.env.example` to `.env` to change local settings. The server loads `.env` with `dotenv`.

## Configuration

All settings come from environment variables. Invalid numbers stop the server at startup with a clear error.

| Variable | Default | Meaning |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Address the server binds to. Use `0.0.0.0` inside Docker. |
| `PORT` | `3000` | HTTP port. |
| `DB_PATH` | `./data/bal-chat.db` | SQLite file. Its parent folder is created when needed. |
| `PUBLIC_DIR` | `./web/dist` | Built chat page served by the server. |
| `RECONNECT_GRACE_MS` | `30000` | Time a partner waits for a disconnected person. Min 100, max 600000. |
| `MESSAGE_MAX_LENGTH` | `500` | Max characters in one message, counted as Unicode code points. |
| `RETENTION_HOURS` | `24` | Ended chats and their messages are deleted after this many hours. |
| `RATE_LIMIT_WINDOW_MS` | `10000` | Window for the per-session message limit. |
| `RATE_LIMIT_MAX` | `20` | Max new messages per session in one window. Retries are not counted. |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, or `silent`. |

## How matching works

1. A client opens a WebSocket to `/ws` and sends `hello`, with an optional saved `token`.
2. `find` puts the session at the end of the waiting queue and sends `searching`.
3. When two valid sessions are waiting, the server creates a chat in SQLite and sends `matched` with the same `chatId` and opposite roles (`a` and `b`).
4. Waiting sessions leave the queue when they send `cancel_find`, disconnect, or get matched.
5. Chat state lives in one server process. After a server restart, chats that were open are marked `server_restart` and clients start from the idle screen.

## WebSocket protocol

Endpoint: `/ws`. Every frame is a JSON object with a `type`. A frame must be valid JSON, text, and no larger than 16 KiB. `hello` must be the first frame. Unknown types and bad fields return an `error` frame.

### Client to server

| Type | Fields | Effect |
| --- | --- | --- |
| `hello` | `token?` | Starts or resumes a session. An unknown token starts a new session. |
| `find` | — | Joins the waiting queue. Errors with `already_in_chat` when the session is in a chat. |
| `cancel_find` | — | Leaves the waiting queue. |
| `send` | `clientMsgId`, `text` | Stores and sends one message. `clientMsgId` is 8–64 chars of `A-Z a-z 0-9 _ -`. |
| `typing` | `on` | Sends typing state to the partner. |
| `leave` | — | Ends the current chat for both people. |
| `ping` | `t` | Liveness check. Server answers with `pong` and the same `t`. |

### Server to client

| Type | Fields | Meaning |
| --- | --- | --- |
| `ready` | `protocol`, `token`, `sessionId`, `activeChat` | Reply to `hello`. Keep `token` for reconnects. |
| `online` | `count` | Number of connected sessions. Sent after presence changes. |
| `resumed` | `chatId`, `partnerPresent`, `messages[]` | Same chat restored. Includes saved history up to 500 messages. |
| `searching` / `idle` | — | Queue state changed. |
| `matched` | `chatId`, `role`, `partner` | A chat started. Partner label is `Stranger`. |
| `message` | `message` | Incoming message from the partner: `id`, `seq`, `text`, `from: "them"`, `createdAt`. |
| `ack` | `clientMsgId`, `messageId`, `seq`, `createdAt`, `duplicate`, `delivered` | The message is stored. A retry gets the first ids and `duplicate: true`. `delivered` is false if the partner was away. |
| `typing` | `on` | Partner typing state. |
| `partner_away` | `graceMs` | Partner lost connection. Their seat is held for this long. |
| `partner_back` | — | Partner returned within the grace time. |
| `partner_left` | `reason` | Chat ended by the partner leaving (`left`) or not returning in time (`timeout`). |
| `left` | `reason` | Reply to the leaver: `you_left`. |
| `error` | `code`, `message`, `clientMsgId?` | Request failed. `clientMsgId` is present for send errors. |
| `pong` | `t` | Reply to `ping`. |

### Error codes

`bad_json`, `bad_message`, `unknown_type`, `not_ready`, `already_hello`, `already_in_chat`, `not_in_chat`, `empty_message`, `message_too_long`, `rate_limited`.

## Reconnect behavior

- When the socket of a person in a chat closes, the server marks that seat empty, tells the partner `partner_away`, and starts a grace timer.
- Messages sent to an away partner are still stored. The sender gets `ack` with `delivered: false`. The away person gets them in `resumed.messages` when they return.
- A new socket sends `hello` with the saved token inside the grace time. The server cancels the timer, binds the new socket to the same session, sends `resumed` with history, and tells the partner `partner_back`.
- If a second socket sends `hello` for a live session, it takes over. The old socket is closed with code `4001`. This does not count as the partner going away.
- If the grace time passes, the chat is marked ended with `timeout`, the waiting partner gets `partner_left`, and both sessions are free to search again.
- Reconnect works within one running server process. A restart or a second server instance does not keep live chats.

## Duplicate-message retry

The browser adds a `clientMsgId` when you press Send. It keeps the message as **Sending…** until an `ack` arrives. If the connection drops or no ack arrives in 6 seconds, it sends the same `clientMsgId` and text again.

The server checks for an existing `(sender session, clientMsgId)` before chat state and rate limits:

- First time: store the row, return `ack` with `duplicate: false`, and forward it once to the partner.
- Retry: return `ack` with the original `messageId`, `seq`, and `createdAt`, plus `duplicate: true`. Nothing new is stored or forwarded.
- A database unique key on `(sender_session, client_msg_id)` backs this up.

A failed message shows **Not sent** with a **Retry** button while the chat is still active.

## Storage and privacy

- Session tokens are random 256-bit values. The database stores only their SHA-256 hash.
- Message rows live in the SQLite file until the chat ends and the retention window passes. Delete or protect `data/bal-chat.db` as private data.
- Ended chats are removed on startup and once per hour after that. Active chats from a crash are marked ended at startup and then age out normally.
- Messages are sent over the WebSocket in plain JSON. Put the app behind HTTPS (a reverse proxy with TLS) before you open it to the internet, so browsers use `wss://`.
- There is no content moderation in Phase 1. Do not expose it to the public before Phase 2 adds reports, blocking, and rules.

## Tests and checks

```bash
npm run typecheck   # server, tests, and web type check
npm test            # 22 integration tests against a real HTTP + WebSocket server and temp SQLite
npm run build       # compiles the server and builds the page into web/dist
```

The tests use real sockets and a temporary database. They do not mock the chat service.

| File | Covers |
| --- | --- |
| `tests/matching.test.ts` | Pairing, opposite roles, no self-match, cancel, disconnect while waiting, leave and search again |
| `tests/protocol.test.ts` | Bad JSON, hello first, second hello, unknown type, ping/pong, text and id validation, sending without a chat, rate limit |
| `tests/reconnect.test.ts` | Resume and replay, partner away/back, grace timeout and re-match, socket takeover |
| `tests/duplicate-retry.test.ts` | Retry before reconnect, retry after reconnect, retry of a message stored while the partner was away |
| `tests/app.test.ts` | Health route, public config, security headers |

## Docker

Single-machine deployment with one service and one named volume for SQLite:

```bash
docker compose up --build -d
```

Then open <http://127.0.0.1:3000>. The Compose port binds to loopback only. Put a TLS reverse proxy in front for public use, or change the port mapping on purpose. App data stays in the `bal-chat-data` volume.

Without Compose:

```bash
docker build -t bal-chat:local .
docker run -d --name bal-chat -p 127.0.0.1:3000:3000 -v bal-chat-data:/app/data bal-chat:local
```

## Project layout

```text
bal-chat/
├─ .github/workflows/ci.yml       CI: typecheck, tests, build
├─ src/
│  ├─ app.ts                      Fastify routes, static files, /ws upgrade, headers
│  ├─ chat-service.ts             Matching, chat state, reconnect, retry, rate limit
│  ├─ config.ts                   Environment parsing and validation
│  ├─ protocol.ts                 Shared message types and parser
│  ├─ store.ts                    SQLite schema and queries
│  └─ server/main.ts              Process entry, listen, cleanup timer, shutdown
├─ tests/                         Vitest integration tests and helpers
├─ web/
│  ├─ index.html                  Chat page markup
│  ├─ public/favicon.svg
│  ├─ src/main.ts                 Socket, reconnect, retry, UI state, DOM rendering
│  ├─ src/styles.css              Visual system and responsive layout
│  └─ vite.config.ts              Dev server proxy and production build
├─ docs/plans/                    Superpowers-style implementation plan
├─ PRODUCT.md                     Product scope and constraints
├─ DESIGN.md                      Visual direction and tokens
├─ Dockerfile, docker-compose.yml
├─ .env.example
├─ LICENSE                        MIT
└─ README.md
```

## Roadmap

- **Phase 0 — Foundations (done):** MIT license, README, env config, CI, Docker, project layout.
- **Phase 1 — Core chat (done):** random matching, one-to-one text chat, protocol validation, reconnect, duplicate-safe retry, responsive UI, integration tests.
- **Phase 2 — Safety:** rule tiers for Bangla, Banglish, and English; reports; blocking; strikes and timed bans; appeal flow; live moderation settings. Keep safety text and thresholds original.
- **Phase 3 — Comfort features:** friends list, backup code, local chat saving, sound and theme settings, browser notifications, shareable safety pages.
- **Phase 4 — Operations:** admin controls for queue pause, auto rules, and speed; live counts; structured audit logs.
- **Phase 5 — Hardening:** bot checks, per-IP throttling, abuse metrics, load tests, backup and restore, multi-instance plan or documented single-node limit.
- **Phase 6 — Launch:** legal pages, privacy review, domain and TLS, monitoring, rollout plan, public repository release.

## Credits and references

UI direction was informed by these works. No source code was copied from them.

- [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky, CC BY 4.0 — audit for generic AI-looking UI, one clear direction, quiet chrome, one signature detail.
- [Impeccable](https://github.com/pbakaus/impeccable) by Paul Bakaus, Apache-2.0 — design vocabulary, `PRODUCT.md` / `DESIGN.md` context files, and checks for slop patterns.
- [Superpowers](https://github.com/obra/superpowers) by Jesse Vincent and contributors, MIT — plan-first work, tests before code, and verification before completion.

Fonts are self-hosted through `@fontsource-variable/fraunces` and `@fontsource-variable/instrument-sans` (SIL Open Font License). The serif warmth of Fraunces and the compact Instrument Sans are bundled into the page; no font requests leave the user's browser.

## License

[MIT](LICENSE) © 2026 BAL-Chat contributors.
