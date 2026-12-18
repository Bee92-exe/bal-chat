# BAL-Chat

Anonymous one-to-one text chat for two strangers. No account, no profile, no photos. Open a seat, talk to one person, leave when you want.

This folder holds Phase 0 (foundations), Phase 1 (core random-chat MVP), and Phase 2 (safety tools) of the BAL-Chat rebuild. It is a clean TypeScript implementation. It does not copy code, text, logos, or images from any other chat site.

## What works now

- **Random matching.** One waiting person is paired with the next waiting person. A person cannot match with themselves or with someone already in a chat.
- **One-to-one text chat.** Messages have server sequence numbers. Typical text rules apply: trimmed text, 1 to 500 characters, basic per-session rate limit.
- **Typing signal and leave.** The other person sees "Stranger is typing…". Ending a chat frees both people to search again.
- **Reconnect in a short window.** If a socket drops, the partner sees "holding their seat". The chat stays open for `RECONNECT_GRACE_MS` (default 30 seconds). A return with the session token restores the same chat and replays missed messages. If time runs out, the chat ends for both.
- **Safe retry.** Each outgoing message has a `clientMsgId`. The sender can resend it after a lost ack or a reconnect. The server stores it once and returns the first ack.
- **Plain TypeScript chat page.** Idle, searching, chat, partner away, partner left, and reconnecting states. No frontend framework.
- **Single-machine storage.** SQLite keeps sessions, chats, and messages. Ended chats older than `RETENTION_HOURS` (default 24) are removed on startup and then once per hour.
- **Safety rules.** Messages pass original rules for English, Banglish, and Bangla before they are stored. Contact details, links, and social handles are blocked with a notice. Abuse gets a warning and a strike. Severe threats pause the seat at once. Three strikes in 24 hours pause the seat.
- **Timed pauses and appeals.** A paused seat can still connect, read its status, and send one short appeal per pause. The pause steps up: 30 minutes, 24 hours, then 7 days.
- **Report and block.** Both buttons sit in the chat header. Report stores a category and optional note, ends the chat, and blocks the pair from matching again. Block ends the chat and does the same. The page shows a clear notice after each.
- **Live moderation settings.** Rows in the `settings` table (`moderation_enabled`, `strike_limit`, `strike_window_hours`) override the environment defaults without a restart.
- **Hardening basics.** Strict message parsing, frame size limit, per-session message rate limit, origin check on WebSocket upgrades, security headers, WebSocket heartbeat, and graceful shutdown.
- **Tests, CI, Docker.** 46 tests cover matching, protocol, reconnect, duplicate retries, safety rules, pauses, appeals, reports, blocks, retention, and the origin check. GitHub Actions runs typecheck, tests, and build. A multi-stage Dockerfile and Compose file build one service.

## Not in this build

These stay out until later phases: friends, backup codes, saved chats, themes and sound settings, admin pages to read reports and review appeals, CAPTCHA and bot checks, image sharing, multi-node sync, per-IP limits, and email or password sign-in.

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
| `BAL_CHAT_PORT` | `3000` | Compose only. Host port that maps to the container port. |
| `BAL_CHAT_BIND` | `127.0.0.1` | Compose only. Host address for the published port. |
| `RECONNECT_GRACE_MS` | `30000` | Time a partner waits for a disconnected person. Min 100, max 600000. |
| `MESSAGE_MAX_LENGTH` | `500` | Max characters in one message, counted as Unicode code points. |
| `RETENTION_HOURS` | `24` | Ended chats and their messages are deleted after this many hours. |
| `RATE_LIMIT_WINDOW_MS` | `10000` | Window for the per-session message limit. |
| `RATE_LIMIT_MAX` | `20` | Max new messages per session in one window. Retries are not counted. |
| `MODERATION_ENABLED` | `true` | Turn the safety rules on or off. |
| `STRIKE_LIMIT` | `3` | Abuse strikes inside the window that pause a seat. Min 1, max 20. |
| `STRIKE_WINDOW_HOURS` | `24` | Window for counting strikes. Min 1, max 720. |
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
| `block` | `chatId` | Ends the chat and stops this session from matching with the partner again. `chatId` must match the chat the page is showing. |
| `report` | `chatId`, `category`, `note?` | Stores a report, ends the chat, and blocks the pair. `chatId` must match the chat the page is showing. `category` is `harassment`, `sexual`, `threats`, `spam`, or `other`. `note` is up to 500 characters. |
| `appeal` | `text` | Sends one appeal for the current pause. `text` is 1 to 500 characters. |
| `ping` | `t` | Liveness check. Server answers with `pong` and the same `t`. |

### Server to client

| Type | Fields | Meaning |
| --- | --- | --- |
| `ready` | `protocol`, `token`, `sessionId`, `activeChat`, `bannedUntil?` | Reply to `hello`. Keep `token` for reconnects. `bannedUntil` is present while the seat is paused. |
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
| `left` | `reason` | Reply to the leaver: `you_left`, `blocked`, or `reported`. |
| `banned` | `until`, `reason`, `message` | The seat is paused. The chat ends and the page shows the pause panel. |
| `appeal_received` | — | The appeal is stored. A repeated send returns the same reply. |
| `error` | `code`, `message`, `clientMsgId?` | Request failed. `clientMsgId` is present for send errors. |
| `pong` | `t` | Reply to `ping`. |

### Error codes

`bad_json`, `bad_message`, `unknown_type`, `not_ready`, `already_hello`, `already_in_chat`, `not_in_chat`, `empty_message`, `message_too_long`, `rate_limited`, `blocked_content`, `banned`, `bad_appeal`, `not_banned`, `stale_chat`.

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

A failed message shows **Not sent** with a **Retry** button while the chat is still active. A message blocked by the safety rules keeps its `clientMsgId`: a retry returns the same notice without adding another strike.

## Safety and moderation

Rules run on the server in `src/moderation.ts` before a message is stored. Text is normalized first: full-width characters fold, zero-width characters drop, common leet digits map to letters, and repeated characters squeeze. Rules use the same function.

| Tier | Kind | What happens |
| --- | --- | --- |
| 1 | Contact and spam: phone numbers, email, links, social handles | Message is not stored. The sender sees a notice. No strike. |
| 2 | Abuse in English, Banglish, or Bangla | Message is not stored. One strike. The sender sees a warning count. At the limit the seat is paused. |
| 3 | Threats, sexual violence, and encouraging self-harm | Message is not stored. One strike. The seat is paused at once. |

- A paused seat cannot search or send. The chat ends and the partner gets `partner_left` with reason `left`.
- Pause length uses the number of pauses in the last 30 days: first 30 minutes, second 24 hours, third and later 7 days.
- A paused seat sends an `appeal` with 1 to 500 characters. One open appeal is kept per pause. Admin review is Phase 4.
- `report` stores `chat_id`, reporter, reported session, category, and trimmed note. It then adds a block and ends the chat. The report and block are written in one transaction. Reports are kept for 30 days.
- `block` adds a row in `blocks`. Matching never pairs two sessions when either one blocked the other.
- `report` and `block` stay available for five minutes after a chat ends, so the person still at the table can act on the chat that just closed. Each action carries the `chatId` the page is showing; an old dialog aimed at a different or expired chat gets `stale_chat` and changes nothing.
- Live settings live in the `settings` table. Example: `INSERT INTO settings (key, value) VALUES ('strike_limit', '2') ON CONFLICT(key) DO UPDATE SET value = excluded.value;` takes effect on the next message. Use `moderation_enabled` (`true` or `false`), `strike_limit` (1 to 20), and `strike_window_hours` (1 to 720).
- Limits to know: a new tab makes a new session, so a pause tied to a session does not follow a person to a new tab. Per-IP limits are Phase 5. The rules are simple lists and can miss cases or catch harmless text; reports cover the gap.

## Storage and privacy

- Session tokens are random 256-bit values. The database stores only their SHA-256 hash.
- Message rows live in the SQLite file until the chat ends and the retention window passes. Delete or protect `data/bal-chat.db` as private data.
- Ended chats are removed on startup and once per hour after that. Active chats from a crash are marked ended at startup and then age out normally. Strikes, pauses, appeals, and blocks go with their session when it is removed. Reports stay for 30 days, and expired pauses are kept for 30 days to back the pause escalation window. Cleanup never removes a session that still has a live socket.
- Messages are sent over the WebSocket in plain JSON. Put the app behind HTTPS (a reverse proxy with TLS) before you open it to the internet, so browsers use `wss://`.
- Moderation is a first guard, not a full review team. Read reports and review appeals by hand until Phase 4 adds admin tools.

## Safety rules in detail

See [Safety and moderation](#safety-and-moderation). The plan for this phase is in `docs/plans/2026-12-17-phase-2-safety.md`.

## Tests and checks

```bash
npm run typecheck   # server, tests, and web type check
npm test            # 46 integration tests against a real HTTP + WebSocket server and temp SQLite
npm run build       # compiles the server and builds the page into web/dist
```

The tests use real sockets and a temporary database. They do not mock the chat service.

| File | Covers |
| --- | --- |
| `tests/matching.test.ts` | Pairing, opposite roles, no self-match, cancel, disconnect while waiting, leave and search again |
| `tests/protocol.test.ts` | Bad JSON, hello first, second hello, unknown type, ping/pong, text and id validation, sending without a chat, rate limit |
| `tests/reconnect.test.ts` | Resume and replay, partner away/back, grace timeout and re-match, socket takeover |
| `tests/duplicate-retry.test.ts` | Retry before reconnect, retry after reconnect, retry of a message stored while the partner was away |
| `tests/moderation.test.ts` | Contact blocking, warnings and pauses, Bangla and Banglish rules, severe threats, live settings, appeals, reports, blocks, blocked rematch, report and block after a partner leaves, stale-chat rejection, retry idempotency |
| `tests/retention.test.ts` | Report retention, pause history retention, live sessions excluded from cleanup |
| `tests/app.test.ts` | Health route, public config, security headers, WebSocket origin check, prompt shutdown with open sockets, session state eviction |

## Docker

Single-machine deployment with one service and one named volume for SQLite:

```bash
docker compose up --build -d
```

Then open <http://127.0.0.1:3000>. The Compose port binds to loopback only. Put a TLS reverse proxy in front for public use. If port 3000 is busy, set `BAL_CHAT_PORT=3080` before the same command. `BAL_CHAT_BIND` changes the host address. App data stays in the `bal-chat-data` volume.

Without Compose:

```bash
docker build -t bal-chat:local .
docker run -d --name bal-chat -p 127.0.0.1:3000:3000 -v bal-chat-data:/app/data bal-chat:local
```

## Project layout

```text
bal-chat/
├─ .coderabbit.yaml               CodeRabbit review settings
├─ .github/
│  ├─ workflows/ci.yml            CI: typecheck, tests, build
│  ├─ workflows/review-fallback.yml  Ask Devin Review when CodeRabbit skips
│  ├─ CODEOWNERS                  Owner review on every file
│  ├─ dependabot.yml              Grouped weekly dependency updates
│  ├─ pull_request_template.md
│  └─ ISSUE_TEMPLATE/             Bug report and feature request forms
├─ src/
│  ├─ app.ts                      Fastify routes, static files, /ws upgrade, headers
│  ├─ chat-service.ts             Matching, chat state, reconnect, retry, rate limit
│  ├─ config.ts                   Environment parsing and validation
│  ├─ moderation.ts               Original safety rules and text normalization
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
├─ docs/plans/                    Implementation plans (Phase 1, Phase 2)
├─ PRODUCT.md                     Product scope and constraints
├─ DESIGN.md                      Visual direction and tokens
├─ CONTRIBUTING.md                How to contribute and customize your fork
├─ CODE_OF_CONDUCT.md             Contributor Covenant 2.1
├─ SECURITY.md                    Private vulnerability reporting
├─ Dockerfile, docker-compose.yml
├─ .env.example
├─ .editorconfig, .nvmrc
├─ LICENSE                        MIT
└─ README.md
```

## Make it your own

BAL-Chat is MIT licensed and built to be forked. To run your own copy under your own name:

1. **Rename it.** Change the brand text and page title in `web/index.html`, `web/src/main.ts`, and `package.json`. Colors, type, and spacing live in `web/src/styles.css` and `DESIGN.md`.
2. **Change the rules.** Safety tiers, words, and contact patterns live in `src/moderation.ts`. Keep them original and update `tests/moderation.test.ts` to match.
3. **Change the defaults.** Ports, retention, rate limits, and strike settings are environment variables — see [Configuration](#configuration), `.env.example`, and `docker-compose.yml`.
4. **Deploy it.** `docker compose up --build -d` on one machine, with a TLS reverse proxy in front for public use. Data stays in the `bal-chat-data` volume.
5. **Keep the license.** MIT lets you use, change, and sell your copy. Keep the existing copyright notice in `LICENSE` and add your own line for your changes.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before you start and follow the [Code of Conduct](CODE_OF_CONDUCT.md). Every pull request runs typecheck, tests, build, CodeQL, and CodeRabbit (with Devin Review stepping in when CodeRabbit skips), and needs the owner's review with all threads resolved before merge.

CodeRabbit only reviews repositories with 10 or more stars automatically. Below that, a maintainer or contributor can ask for a review with `@coderabbitai review`, and Devin Review picks up pull requests that CodeRabbit skips.

Do not report security problems in a public issue. Follow [SECURITY.md](SECURITY.md) and use GitHub's private vulnerability reporting.

## Roadmap

- **Phase 0 — Foundations (done):** MIT license, README, env config, CI, Docker, project layout.
- **Phase 1 — Core chat (done):** random matching, one-to-one text chat, protocol validation, reconnect, duplicate-safe retry, responsive UI, integration tests.
- **Phase 2 — Safety (done):** rule tiers for Bangla, Banglish, and English; reports; blocking; strikes and timed bans; appeal flow; live moderation settings. Safety text and thresholds are original.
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
