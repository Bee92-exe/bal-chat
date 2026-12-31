<div align="center">

<img src="docs/images/mascot.svg" alt="Balu, the BAL-Chat mascot — a cheeky speech bubble in sunglasses and a fake moustache" width="300">

# BAL-Chat

**Two strangers. Zero names. One very suspicious moustache.**

A small, reusable, open-source server for anonymous one-to-one text chat —<br>
grab it, customise it, and run your own.

[![CI](https://github.com/Bee92-exe/bal-chat/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Bee92-exe/bal-chat/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node](https://img.shields.io/badge/node-%3E%3D22-5FA04E)
![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6)
![Tests](https://img.shields.io/badge/tests-139%20integration-brightgreen)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-orange.svg)](CONTRIBUTING.md)

[Quick start](#quick-start) ·
[Snapshots](#snapshots) ·
[Tech stack](#tech-stack) ·
[Architecture](#architecture) ·
[Protocol](#websocket-protocol) ·
[Safety](#safety--moderation) ·
[Configuration](#configuration) ·
[Deploy](#deploy--scale) ·
[Reuse it](#reuse-it) ·
[Contributing](#contributing--security)

🇧🇩 [বাংলায় পড়ুন](README.bn.md)

</div>

---

**BAL-Chat** is a protocol-first WebSocket server in TypeScript: random matching, reconnect grace, duplicate-safe retries, seat-based moderation, admin tools, and edge hardening — in one Node.js process with one SQLite file. Bring your own client; a plain TypeScript web page is included as an optional reference UI.

### Who is this for?

- **Universities and student clubs** that keep rebuilding the same anonymous chat for their campus — deploy this instead, brand it, and spend your time on your community, not on WebSocket plumbing.
- **Indie builders** who want a safe-by-default anonymous chat backend without accounts, Redis, or a message broker.
- **Anyone learning** real-time systems: the codebase is small, typed end to end, and covered by integration tests against real sockets.

It is MIT-licensed on purpose: fork it, rename it, restyle it, make it yours. Keep the licence notice, and the moustache is optional.


## Snapshots

The bundled reference client (optional — the server works with any WebSocket client):

| Chat page — idle | Chat page — active |
| :---: | :---: |
| ![Chat page idle](docs/images/landing.jpg) | ![Chat page active](docs/images/chat.jpg) |

| Admin page | Safety page |
| :---: | :---: |
| ![Admin page](docs/images/admin.jpg) | ![Safety page](docs/images/safety.jpg) |

---

## Why this server

- **Protocol-first.** Everything the clients need is a small JSON WebSocket protocol (`/ws`), documented below. Swap the UI, build a mobile app, or connect a bot.
- **Safe by default.** Moderation runs on the server before storage. Strikes, pauses, and blocks follow the seat, not the tab.
- **No accounts.** A tab gets a random session token; a browser gets a long-lived seat token. The server stores only SHA-256 hashes.
- **Built for abuse.** Adaptive token buckets, per-IP caps, frame limits, origin checks, proof-of-work bot check, queue caps, and a bounded write queue.
- **Runs anywhere Node runs.** One process, one SQLite file (WAL), a Dockerfile, and a Compose file. No Redis, no message broker, no external services.

---

## Tech stack

| Layer | Choice | Why |
| --- | --- | --- |
| Runtime | **Node.js ≥ 22** | One process owns live chats, queue, timers, and counters |
| Language | **TypeScript 7** (strict, ESM) | Shared protocol types between server, client, and tests |
| HTTP server | **Fastify 5** + `@fastify/static` | Static client, `/api`, `/admin`, security headers, timeouts |
| Real-time | **`ws` 8** (raw WebSocket) | Small JSON protocol on `/ws`; no framework lock-in for clients |
| Database | **SQLite (WAL)** via `better-sqlite3` | One file, in-place migrations, online backup; no external services |
| Reference client | **Plain TypeScript + Vite 8**, no framework | Optional UI you can delete or replace; self-hosted fonts |
| Tests | **Vitest 5** — 139 integration tests | Real HTTP + WebSocket sockets against a temporary SQLite DB |
| Ops | **Docker / Compose**, backup · restore · load-test scripts | Single container, loopback bind by default, non-root |
| Tooling | `tsx` for dev/scripts, GitHub Actions CI, Dependabot, CodeQL | Typecheck + tests + build on every PR |

No Redis, no message broker, no accounts service, no analytics. If Node runs there, BAL-Chat runs there.


---

## Architecture

```mermaid
flowchart LR
  subgraph Clients["Clients"]
    Web["Bundled web page<br/>(optional reference UI)"]
    Own["Any WebSocket client<br/>your UI · mobile · bot · tests"]
    Ops["Operator<br/>/admin · backup · restore · loadtest"]
  end

  Proxy["Reverse proxy + TLS<br/>(optional, recommended)"]

  subgraph Node["Node.js process — single node"]
    HTTP["Fastify HTTP<br/>static files · /api · /admin · headers · timeouts"]
    WS["/ws WebSocket server<br/>origin check · heartbeat · upgrade limits"]
    CS["ChatService<br/>sessions · queue · chats · timers · write queue"]
    RL["Adaptive token buckets"]
    MOD["Moderation rules"]
    POW["Bot check"]
    ADMIN["Admin API<br/>Bearer ADMIN_TOKEN"]
    STORE["Store<br/>SQLite WAL · migrations"]
    LOCK["Server lock<br/>SQLite exclusive"]
  end

  DB[("bal-chat.db")]

  Web --> Proxy
  Own --> Proxy
  Proxy --> HTTP
  Proxy --> WS
  HTTP --> ADMIN
  HTTP --> STORE
  WS --> CS
  CS --> RL
  CS --> MOD
  CS --> POW
  CS --> STORE
  STORE --> DB
  Ops --> HTTP
```

- **One process owns everything.** Live chats, the waiting queue, reconnect timers, rate-limit counters, and bot challenges live in memory. SQLite holds durable state.
- **Single-node by design.** Do not run two server processes against the same database file. The server holds an exclusive SQLite lock on `<db>.server.lock` and refuses a second owner. See [docs/scaling.md](docs/scaling.md) for the limits and a step-by-step scale-out plan.

---

## What the server includes

| Area | What you get | Main files |
| --- | --- | --- |
| Matching | Oldest-first fair matcher; skips same seat, blocked pairs, and recent partners when someone new is waiting; scan and queue caps; admin queue pause | `src/chat-service.ts` |
| Chat lifecycle | Typing signal, leave, server sequence numbers, reconnect grace with history replay, socket takeover | `src/chat-service.ts` |
| Delivery | `clientMsgId` retries, idempotent acks, blocked-message replay, batched write queue in one SQLite transaction | `src/chat-service.ts`, `src/store.ts` |
| Seats & identity | Browser seat, backup codes, sign out other devices, friends, requests, private invites, undo remove | `src/chat-service.ts`, `src/store.ts` |
| Safety | 3-tier moderation (English, Banglish, Bangla), strikes, stepped pauses, appeals, reports, seat blocks, auto-pause | `src/moderation.ts`, `src/chat-service.ts` |
| Edge & abuse controls | Adaptive token buckets per seat/IP/socket, per-IP connection and new-session caps, HTTP bucket, 16 KiB frame cap, origin check, security headers, timeouts, heartbeat | `src/app.ts`, `src/rate-limit.ts` |
| Bot check | Memory-mixed proof of work shared by server and browser; extra cost for repeated wrong answers | `src/pow.ts`, `src/bot-check.ts` |
| Operations | `/admin` page + API, live settings, audit log, daily metrics, event-loop lag and memory, backup/restore, load test, soak test, server lock | `src/app.ts`, `src/admin-pages.ts`, `scripts/` |
| Storage | SQLite WAL schema, in-place migrations, retention cleanup | `src/store.ts` |
| Extras | Reference web client, `/safety` and `/safety/privacy` pages, Docker | `web/`, `src/safety-pages.ts` |

---

## Quick start

Needs **Node.js 22 or newer**.

### Docker (recommended)

```bash
docker compose up --build -d
# open http://127.0.0.1:3000
```

The Compose port binds to loopback only and keeps data in the `bal-chat-data` volume. Set `BAL_CHAT_PORT=3080` if port 3000 is busy, `BAL_CHAT_BIND` to change the host address, and `ADMIN_TOKEN` to turn on `/admin`. Settings in `.env` are forwarded to the container, including `REPORT_SNAPSHOT_ENABLED`. For extra moderation rules from a file, put `words.txt` in `./moderation-words` (mounted read-only at `/app/moderation-words`) and set `MODERATION_WORDS_FILE=/app/moderation-words/words.txt`.

Without Compose:

```bash
docker build -t bal-chat:local .
docker run -d --name bal-chat -p 127.0.0.1:3000:3000 -v bal-chat-data:/app/data bal-chat:local
```

### Local

```bash
npm install
npm run build
npm start
```

Open <http://127.0.0.1:3000>. To try a chat on one computer, use two browser profiles or a normal and a private window — each tab gets its own session.

### Development

```bash
npm run dev     # web page on :5173, server on :3000 with hot reload
```

Copy `.env.example` to `.env` to change settings; the server loads `.env` with `dotenv`.

---

## How the server works

### Message pipeline

Every WebSocket frame passes the same checks before anything is stored or forwarded:

```mermaid
flowchart TD
  F["Incoming WebSocket frame"] --> FB{"Per-socket frame bucket"}
  FB -- "empty" --> FLOOD["error rate_limited<br/>close 4029"]
  FB -- "ok" --> P["Parse + validate JSON<br/>src/protocol.ts"]
  P -- "bad" --> ERR["error frame"]
  P -- "ok" --> H{"First frame?"}
  H -- "yes" --> HELLO["hello · challenge · ready"]
  H -- "no" --> T{"send?"}
  T -- "no" --> CMD["find · cancel_find · typing · leave<br/>block · report · appeal · friends · ping"]
  T -- "yes" --> R{"Seen clientMsgId?"}
  R -- "yes" --> REPLAY["ack duplicate=true<br/>or same blocked notice"]
  R -- "no" --> BAN{"Seat paused?"}
  BAN -- "yes" --> E_BAN["error banned"]
  BAN -- "no" --> CHAT{"In active chat?"}
  CHAT -- "no" --> E_CHAT["error not_in_chat"]
  CHAT -- "yes" --> LEN{"Text length ok?"}
  LEN -- "no" --> E_LEN["error empty_message / message_too_long"]
  LEN -- "yes" --> MOD{"Moderation"}
  MOD -- "tier 1" --> REJ1["blocked_content · no strike"]
  MOD -- "tier 2" --> STRIKE["strike + warning<br/>pause at limit"]
  MOD -- "tier 3" --> PAUSE["strike + pause now"]
  MOD -- "clean" --> RATE{"Seat token bucket"}
  RATE -- "empty" --> E_RL["error rate_limited<br/>heat += 1"]
  RATE -- "ok" --> Q["Push to write queue"]
  Q --> FLUSH["setImmediate or full queue:<br/>one SQLite transaction"]
  FLUSH --> ACK["ack to sender(s)<br/>message to present partner"]
```

### Matching

```mermaid
flowchart TD
  Q["Waiting queue (arrival order, capped by MAX_QUEUE_SIZE)"] --> F["Drop stale entries<br/>offline · not queued · already in a chat"]
  F --> LOOP{"2 or more waiting?"}
  LOOP -- "no" --> DONE["Wait for next find or disconnect"]
  LOOP -- "yes" --> P0["Pass 0 — prefer someone new<br/>100 oldest anchors · 1000 store checks"]
  P0 --> C1{"Compatible pair?"}
  C1 -- "yes" --> S["Create chat with captured seats<br/>send matched to both"]
  C1 -- "no" --> P1["Pass 1 — allow a recent partner<br/>same scan and check budget"]
  P1 --> C2{"Compatible pair?"}
  C2 -- "yes" --> S
  C2 -- "no" --> DONE
  S --> LOOP
```

A candidate pair is skipped when both sessions share a seat, when either seat blocked the other, or — in Pass 0 only — when the two seats shared a chat inside `RECENT_PARTNER_WINDOW_MS`. Pass 1 allows recent partners so the queue never stalls.

### Session, match, and message flow

```mermaid
sequenceDiagram
  autonumber
  participant A as Client A
  participant S as Server
  participant B as Client B
  participant D as SQLite

  A->>S: hello (no token)
  S-->>A: challenge (difficulty)
  A->>S: hello + pow
  S->>D: create session + seat
  S-->>A: ready (token, seatToken)
  B->>S: hello (saved token)
  S-->>B: ready
  A->>S: find
  S-->>A: searching
  B->>S: find
  Note over S: oldest compatible pair
  S->>D: create chat (a_seat, b_seat)
  S-->>A: matched (role a)
  S-->>B: matched (role b)
  A->>S: send (clientMsgId, text)
  S->>D: batch insert in one transaction
  S-->>A: ack (messageId, seq, delivered)
  S-->>B: message (seq, text)
```

### Reconnect window

```mermaid
sequenceDiagram
  autonumber
  participant A as Client A
  participant S as Server
  participant B as Client B

  A--xS: socket drops
  S-->>B: partner_away (graceMs)
  Note over S: grace timer = RECONNECT_GRACE_MS (default 30 s)
  alt A returns in time
    A->>S: hello (saved token)
    S-->>A: ready (activeChat) + resumed (last 500 messages)
    S-->>B: partner_back
  else grace expires
    S->>S: end chat (reason timeout)
    S-->>B: partner_left (timeout)
  end
```

- A second socket for a live session takes over; the old socket closes with code `4001`.
- Messages sent while the partner is away are stored and replayed on resume; the sender gets `ack` with `delivered: false`.
- Reconnect works inside one running process. After a restart, open chats are marked `server_restart` and clients start from idle.

### Duplicate-safe retries

- Every outgoing message carries a `clientMsgId` (8–64 chars of `A-Z a-z 0-9 _ -`).
- The server checks `(sender session, clientMsgId)` **before** chat state and rate limits.
- First time: store, return `ack` with `duplicate: false`, forward once.
- Retry: return the original `messageId`, `seq`, and `createdAt` with `duplicate: true`; nothing new is stored or forwarded.
- A blocked message keeps its `clientMsgId`; a retry replays the same notice without adding a strike.
- Backed by a unique SQLite key on `(sender_session, client_msg_id)`.

### Durable write queue

- Messages wait in a bounded array (`WRITE_QUEUE_LIMIT`). A full queue flushes immediately; otherwise one `setImmediate` callback commits the whole batch in one SQLite transaction, then sends acks and partner deliveries.
- A failed batch returns `server_busy` so the sender can retry with the same `clientMsgId`.
- On shutdown, `preClose` terminates sockets first, then `service.shutdown()` still writes queued messages to SQLite; those messages get no acks or live delivery.

### Adaptive rate limits

Each seat, IP, and socket has a token bucket. A burst that finds its bucket empty adds **heat**; each heat step halves both bucket capacity and refill speed, up to six steps. Quiet keys cool down after `max(30 s, 4 × window)`.

```mermaid
xychart-beta
    title "Message bucket capacity by heat step"
    x-axis ["heat 0", "1", "2", "3", "4", "5", "6"]
    y-axis "Capacity (% of configured max)" 0 --> 100
    bar [100, 50, 25, 12.5, 6.25, 3.1, 1.6]
```

- Seat bucket: `RATE_LIMIT_MAX` per `RATE_LIMIT_WINDOW_MS`; tabs on one seat share it. Live admin `rate_limit_*` values apply on the next message.
- Socket bucket: raw frame cap before JSON parsing (`300` burst, `0.15`/ms refill).
- IP buckets: WebSocket upgrades, HTTP `/api/*` and `/admin*` (`120` per 10 s), and new sessions per window.

### Bot check

A new session must solve a memory-mixed proof of work before the server creates it:

```text
seed   = sha256(challenge + ":" + pow)
table  = mixPowTable(seed)          # 256 words, xorshift32, two data-dependent mix passes
digest = sha256(table)              # hex must start with BOT_CHECK_DIFFICULTY zeros
```

- Default difficulty `2`; `0` turns the check off. `src/pow.ts` is shared by the server and the browser, and `src/bot-check.ts` exports `solveBotCheck` for Node clients.
- Wrong answers from one IP cost more: every two failures inside five minutes raise that IP's challenge difficulty by one, up to `+3`.
- A valid saved session token skips the challenge.

---

## WebSocket protocol

**Endpoint:** `ws://<host>/ws` (or `wss://` behind TLS). Every frame is a JSON object with a `type`. Frames must be valid JSON, text, and **no larger than 16 KiB**. `hello` must be the first frame.

### Client → server

| Type | Fields | Effect |
| --- | --- | --- |
| `hello` | `token?`, `seatToken?`, `pow?`, `historyChunks?` | Start or resume a session. Unknown token starts a new session; unknown `seatToken` starts a new seat. New sessions get `challenge` first, then `hello` again with `pow`. Set `historyChunks: true` only if the client merges chunked `resumed` history (below); without it, the whole replay window arrives in one frame. |
| `find` | — | Join the waiting queue. Errors with `already_in_chat` when in a chat. |
| `cancel_find` | — | Leave the waiting queue. |
| `send` | `clientMsgId`, `text` | Store and send one message. |
| `typing` | `on` | Send typing state to the partner. |
| `leave` | — | End the current chat for both people. |
| `block` | `chatId` | End the chat and stop matching with the partner. `chatId` must match the chat the client is showing. |
| `report` | `chatId`, `category`, `note?`, `includeSnapshot?` | Store a report, end the chat, and block the pair. `category`: `harassment`, `sexual`, `threats`, `spam`, `other`. `note`: up to 500 chars. Send `includeSnapshot: true` to ask for the last 10 messages; the server attaches them only when `REPORT_SNAPSHOT_ENABLED` is on. |
| `appeal` | `text` | Send one appeal for the current pause (1–500 chars). |
| `backup_code_create` | — | Make a new backup code for this seat; the old code stops working. |
| `backup_redeem` | `code` | Move this session to the seat that owns the code. Five bad tries lock tries for one minute. While the active chat's history is still loading, a different-seat recovery is refused with `bad_code` (not counted as a bad try); retry once loading finishes. |
| `friend_request` | `chatId` | Ask the partner to be a friend. Mutual requests become a friendship at once. |
| `friend_respond` | `seatId`, `accept` | Accept or decline a request from that seat. |
| `friend_remove` | `seatId` | Remove a friend or clear a request. Undo stays possible for 60 seconds. |
| `friend_restore` | `seatId` | Undo a recent removal. |
| `friend_invite` | `seatId` | Invite an online friend to a private chat. |
| `friend_invite_respond` | `seatId`, `accept` | Accept or decline an invite. Accepting starts a chat for both. |
| `seat_logout_others` | — | Remove every other seat token for this seat and disconnect other devices (close `4003`). This device keeps its token. |
| `history_ack` | `chatId`, `chunk` | Confirm a chunked `resumed` chunk was received and merged. The server retains an ended chat's replay until its final chunk is acknowledged, then releases it; an unacknowledged replay resumes from the last acknowledged chunk on the next `hello`, so merge resent chunks by message `id`. Acknowledgement is not the only limit on recoverability: an ended replay is retained for only 15 minutes once it is marked ended, and enqueueing a fifth retained replay for the session can evict an unacknowledged ended replay, so a client that needs the transcript must merge (and, when it saves chats, store) each chunk promptly instead of relying on a later resume. Acknowledge only once that store is durable: if the archive is shared (for example one `localStorage` value rewritten whole by every browser tab), the read-merge-write must be atomic across tabs -- the reference client serialises it with the Web Locks API and withholds the acknowledgement where that lock is unavailable -- or another tab's stale copy can overwrite the acknowledged prefix after the server has released it. Send the acknowledgement only on the connection that received the chunk, and only while it is still current: if storing the chunk finishes after a reconnect, withhold it instead of confirming the replacement replay's same-index chunk, whose own messages may not be stored yet -- the server likewise ignores an acknowledgement for a chunk last handed to a different connection, and the unacknowledged chunk is resent. Tabs still running an older client that rewrites the shared archive without the lock can overwrite an acknowledged prefix the same way, so reload or close older tabs sharing the archive before relying on a saved transcript during a rollout. |
| `ping` | `t` | Liveness check; server answers `pong` with the same `t`. |

### Server → client

| Type | Fields | Meaning |
| --- | --- | --- |
| `challenge` | `challenge`, `difficulty` | Solve the proof of work for a new session, then send `hello` again with `pow`. |
| `ready` | `protocol`, `token`, `sessionId`, `seatToken`, `activeChat`, `bannedUntil?` | Reply to `hello`. Keep `token` for reconnects and `seatToken` for the seat. |
| `online` | `count` | Connected session count after presence changes. |
| `resumed` | `chatId`, `partnerPresent`, `messages[]`, `moreHistory`, `chunk`, `continuation`, `ended?` | Restored chat, with up to 500 saved messages, oldest first. For `historyChunks` clients a large history arrives in several frames: merge chunks while `moreHistory` is true, answer each with `history_ack` carrying its zero-based `chunk` index, and merge by message `id` because unacknowledged chunks are resent after a reconnect; `continuation: true` marks every chunk after the first. If the chat ends during the replay — the partner leaves, or the recipient leaves, blocks, or reports — the remaining chunks still arrive, marked `ended: true`, finish ahead of any newer chat's replay, and resume from the last acknowledged chunk on the next `hello` if the socket drops first; merge them into the saved transcript without reopening the chat. That recovery is bounded: an ended replay is retained for only 15 minutes once it is marked ended, and enqueueing a fifth retained replay for the session can evict an unacknowledged ended replay, so acknowledgement alone does not guarantee a later resume. Other clients get one frame with `moreHistory: false`. |
| `searching` / `idle` | `recoveredChatId?` (searching only) | Queue state changed. `recoveredChatId` is set when searching is restored after a matched frame could not be delivered and that chat was rolled back: clear exactly that chat before showing the searching view. |
| `matched` | `chatId`, `role`, `partner` | Chat started; roles are `a` and `b`, partner label is `Stranger`. |
| `message` | `message` | Incoming message: `id`, `seq`, `text`, `from: "them"`, `createdAt`. |
| `ack` | `clientMsgId`, `messageId`, `seq`, `createdAt`, `duplicate`, `delivered` | Message stored. Retries return the first ids with `duplicate: true`. |
| `typing` | `on` | Partner typing state. |
| `partner_away` | `graceMs`, `graceStarted` | Partner lost connection. `graceStarted: false` is an early presence notice while the partner socket is closing but has not detached; only `graceStarted: true` starts the `graceMs` countdown. |
| `partner_back` | — | Partner returned inside the grace time. |
| `partner_left` | `reason` | Chat ended: `left` or `timeout`. |
| `left` | `reason` | Reply to the leaver: `you_left`, `blocked`, or `reported`. |
| `banned` | `until`, `reason`, `message` | Seat is paused; chat ends and the client should show the pause panel. |
| `appeal_received` | — | Appeal stored; repeated sends return the same reply. |
| `backup_code` | `code` | Reply to `backup_code_create`; shown once, stored hashed. |
| `seat_restored` | `seatToken`, `bannedUntil?` | Reply to `backup_redeem`. Store the new token; `bannedUntil` is present while paused. |
| `friends` | `friends[]`, `incoming[]`, `outgoing[]`, `invites[]` | Current friends, pending requests, and incoming invites with online state. |
| `invite_answered` | `seatId`, `label`, `accepted` | A friend declined an invite. Accepting sends `matched` instead. |
| `seat_logout_done` | — | Reply to `seat_logout_others`. |
| `unbanned` | — | Admin lifted this seat's pause. |
| `error` | `code`, `message`, `clientMsgId?` | Request failed. |
| `pong` | `t` | Reply to `ping`. |

### Error codes

`bad_json`, `bad_message`, `unknown_type`, `not_ready`, `already_hello`, `already_in_chat`, `not_in_chat`, `empty_message`, `message_too_long`, `rate_limited`, `blocked_content`, `banned`, `bad_appeal`, `not_banned`, `stale_chat`, `bad_code`, `friend_error`, `queue_paused`, `server_busy`.

### Close codes

| Code | Meaning |
| --- | --- |
| `4001` | Session taken over by another socket. The old client should stop and not auto-reconnect. |
| `4003` | Seat signed out by another device. Reconnect starts on a fresh seat. |
| `4029` | Rate limited (frame flood or per-IP new-session cap). Back off and retry later. |
| `1009` | Frame exceeded the 16 KiB limit. |
| `4008` | Slow consumer: the socket send buffer grew past 1 MiB, so the server closed it. |

---

## Safety & moderation

Rules run on the server in `src/moderation.ts` before a message is stored. Text is normalized first: full-width characters fold, zero-width characters drop, common leet digits map to letters, and repeated characters squeeze.

| Tier | Kind | Result |
| --- | --- | --- |
| 1 | Contact and spam: phone numbers, email, links, social handles | Not stored. Sender sees a notice. No strike. |
| 2 | Abuse in English, Banglish, or Bangla | Not stored. One strike and a warning. At `STRIKE_LIMIT` the seat is paused. |
| 3 | Threats, sexual violence, encouraging self-harm | Not stored. One strike and an immediate pause. |

```mermaid
stateDiagram-v2
  [*] --> Active
  Active --> Pause30m: strike limit · tier 3 · auto-pause
  Pause30m --> Pause24h: paused again within 30 days
  Pause24h --> Pause7d: paused again within 30 days
  Pause30m --> Active: time passes or admin lift
  Pause24h --> Active: time passes or admin lift
  Pause7d --> Active: time passes or admin lift
```

- **Seat-scoped.** Strikes, pauses, and blocks follow the seat token, not the tab. A pause applies to every live tab of the seat, ends its chats, and removes it from the queue.
- **Auto-pause.** A seat is paused after reports from `AUTO_PAUSE_REPORTS` different seats inside `AUTO_PAUSE_WINDOW_HOURS` (default 3 in 24 h; `0` turns it off). Tabs on one seat count once.
- **Appeals.** A paused seat can connect and send one `appeal` per pause. An admin lifts or dismisses it on `/admin`; lifting sends `unbanned`.
- **Reports.** `report` stores chat id, sessions, seat ids, category, and trimmed note, adds the block, and ends the chat in one transaction. Reports stay 30 days.
- **Report snapshots.** Off by default. With `REPORT_SNAPSHOT_ENABLED=true`, the report form shows a checkbox. If the reporter ticks it, the server saves the last 10 chat messages with the report as "reporter" and "reported" lines. Only `/admin` reads them. The report stays 30 days; the snapshot text is cleared after 7 days.
- **Custom words.** Built-in rules live in `src/moderation.ts`. Extra rules come from `MODERATION_WORDS_FILE` at startup and from the admin page (saved as the `moderation_words` setting). Both add to the built-in rules and apply to the next message. The admin page shows the saved list only; file rules stay active too. Each source can hold up to 500 severe and 500 abuse rules, and merging never discards one source for the other.
- **Blocks.** `block` writes a session block and a seat block. Matching and private invites both refuse blocked pairs; block/report also delete pending invites between the pair.
- **Safety window.** `report` and `block` stay available for five minutes after a chat ends. A stale or mismatched `chatId` returns `stale_chat` and changes nothing.
- **Live settings.** `settings` rows override environment defaults on the next message or search, e.g. `INSERT INTO settings (key, value) VALUES ('strike_limit', '2') ON CONFLICT(key) DO UPDATE SET value = excluded.value;`.

---

## Seats, friends, and backup codes

- **Session** — a tab identity kept in `sessionStorage`; reconnect with its token.
- **Seat** — a long-lived browser identity kept in `localStorage`; owns friends, requests, backup codes, strikes, pauses, and blocks. Tabs on one seat share them.
- **Backup code** — 16 characters in four groups (`XXXX-XXXX-XXXX-XXXX`), one active code per seat, stored hashed. Redeeming it on another device moves that session to the seat. Recovering the seat a tab is already on keeps its token.
- **Sign out other devices** — revokes other seat tokens, clears seat access for those sessions, and closes their live sockets (`4003`); they reconnect on a fresh seat.
- **Friends & invites** — add a friend from an active chat, accept or decline requests, see online state, remove with undo, and invite an online friend to a private chat. Invites are bound to the tab that sent them and re-check blocks on acceptance.

---

## Admin & operations

Set `ADMIN_TOKEN` to a long random value. With an empty value, `/admin`, its assets, and `/api/admin/*` return `404`. The admin page keeps the token only in `sessionStorage` for that tab.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/admin/overview` | Live counts, event-loop lag, memory, saved custom word lists, current settings, 7-day metrics, newest 50 audit rows |
| `GET /api/admin/reports` | Newest reports, with any consent snapshot |
| `GET /api/admin/appeals` | Appeals with pause reason and end time |
| `POST /api/admin/appeals/:id` | `{"action":"lift"}` or `{"action":"dismiss"}` |
| `POST /api/admin/settings` | Update any live setting below |

**Live settings:** `moderation_enabled`, `strike_limit` (1–20), `strike_window_hours` (1–720), `queue_paused`, `auto_pause_reports` (0–20), `auto_pause_window_hours` (1–168), `rate_limit_max` (1–1000), `rate_limit_window_ms` (1000–600000), `moderation_words` (JSON `{"severe":[],"abuse":[]}`).

**Word lists:** the admin page edits the custom severe and abuse lists and saves them live through `POST /api/admin/settings` as `moderation_words`. Rules from `MODERATION_WORDS_FILE` stay active too.

**Audit & metrics:** admin actions and auto-pauses write structured rows to `audit_log`. Daily counters in `daily_metrics` cover `sessions`, `messages`, `blocked_messages`, `reports`, `appeals`, `bans`, `rate_limited`, `frame_floods`, `bot_check_failed`, and `write_batches`.

### Backup, restore, and load test

```bash
npm run backup                          # online SQLite backup to ./backups/bal-chat-<time>.db
npm run restore -- backups/<file>.db    # stop the server first
npm run loadtest -- ws://127.0.0.1:3000/ws
npm run soak -- ws://127.0.0.1:3000/ws    # repeated chats for a set time
```

- **Backup** uses the SQLite online backup API and is safe while the server runs. Both scripts load `.env`, and explicit environment values win.
- **Restore** refuses while the server holds the lock database (`<db>.server.lock`), checkpoints the stopped database, refuses if stale `-wal`/`-shm` sidecars remain, stages the copy next to the target, swaps it in, and keeps the previous database as `<db>.before-restore`.
- **Load test** env: `PAIRS` (20), `MESSAGES` (10), `BOTH_SIDES=1`, `PRESSURE=1`, `QUIET_WAIT_MS=41000`, `TIMEOUT_MS`, `ADMIN_TOKEN` + `ADMIN_OVERVIEW=1`, `ADMIN_OVERVIEW_URL`. It prints throughput, p50/p95/p99/max latency, client event-loop lag, and optional server metrics, server lag, and memory. Keep `MESSAGES` below 290 so the frame cap does not close the client. Raise per-IP limits on the test server when one machine acts as many users. `ADMIN_TOKEN` is sent only with the separate `ADMIN_OVERVIEW=1` opt-in, and only over HTTPS or to a loopback address, so an inherited token is never sent to a target by accident.
- **Soak test** env: `DURATION_MS` (60000), `PAIRS` (5), `MESSAGES` (5), `PAUSE_MS` (200), `SAMPLE_MS` (5000), `TIMEOUT_MS`, `ADMIN_TOKEN` + `ADMIN_OVERVIEW=1`. It repeats full chats for the whole time and prints event-loop lag. With `ADMIN_TOKEN` and `ADMIN_OVERVIEW=1` it samples server memory from the admin overview, so flat memory is visible. The pause keeps clients under the frame-flood limit. Raise server limits as for the load test.

---

## Configuration

All settings come from environment variables; invalid values stop the server at startup with a clear error.

### Network & storage

| Variable | Default | Meaning |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Address the server binds to. Use `0.0.0.0` inside Docker. |
| `PORT` | `3000` | HTTP port. |
| `DB_PATH` | `./data/bal-chat.db` | SQLite file; its parent folder is created when needed. |
| `PUBLIC_DIR` | `./web/dist` | Built web client served by the server. |
| `TRUST_PROXY` | `false` | Read the client IP from `X-Forwarded-For`. Set `true` only behind your own proxy. |
| `BAL_CHAT_PORT` | `3000` | Compose only: host port mapped to the container. |
| `BAL_CHAT_BIND` | `127.0.0.1` | Compose only: host address for the published port. |

### Chat & retention

| Variable | Default | Meaning |
| --- | --- | --- |
| `RECONNECT_GRACE_MS` | `30000` | How long a partner waits for a disconnected person (100–600000). |
| `MESSAGE_MAX_LENGTH` | `500` | Max message length in Unicode code points (1–5000). |
| `RETENTION_HOURS` | `24` | Ended chats and messages are deleted after this many hours (1–2160). |
| `REPORT_COOLDOWN_MS` | `5000` | Wait after reporting before that seat can search again (0–600000). |
| `RECENT_PARTNER_WINDOW_MS` | `600000` | Avoid pairing the same two seats again inside this window while someone else waits (0 = off). |
| `MAX_QUEUE_SIZE` | `2000` | Waiting queue cap; extra searchers get `server_busy`. |
| `WRITE_QUEUE_LIMIT` | `500` | Messages held for one database batch before a forced flush (1–10000). |

### Rate limits & traffic

| Variable | Default | Meaning |
| --- | --- | --- |
| `RATE_LIMIT_WINDOW_MS` | `10000` | Window for the per-seat message limit (100–600000). |
| `RATE_LIMIT_MAX` | `20` | New messages per seat per window (1–10000). Tabs share it; retries are not counted. |
| `PER_IP_MAX_CONNECTIONS` | `20` | Max open WebSocket connections per IP. |
| `PER_IP_RATE_MAX` | `60` | WebSocket upgrade attempts per IP per window. |
| `PER_IP_RATE_WINDOW_MS` | `10000` | Window for upgrade attempts (100–600000). |
| `PER_IP_SESSION_LIMIT` | `30` | Max new sessions per IP per window; saved tokens do not count. |
| `PER_IP_SESSION_WINDOW_MS` | `60000` | Window for new-session limit (1000–3600000). |

### Safety & bot check

| Variable | Default | Meaning |
| --- | --- | --- |
| `MODERATION_ENABLED` | `true` | Turn the safety rules on or off. |
| `STRIKE_LIMIT` | `3` | Abuse strikes inside the window that pause a seat (1–20). |
| `STRIKE_WINDOW_HOURS` | `24` | Window for counting strikes (1–720). |
| `MODERATION_WORDS_FILE` | empty | Optional path to a text file with extra rules: one per line, `severe: phrase` or `abuse: phrase` (plain line = abuse; `#` starts a comment only on its own line, as the first character after trimming — an inline `#` is part of the rule). Read once at startup. With Compose, use a container path under `/app/moderation-words` (see Docker above). |
| `REPORT_SNAPSHOT_ENABLED` | `false` | Let a reporter tick a box to attach the last 10 chat messages to a report. Snapshot text is cleared after 7 days. |
| `AUTO_PAUSE_REPORTS` | `3` | Reports from different seats that pause a seat (0–20; 0 = off). |
| `AUTO_PAUSE_WINDOW_HOURS` | `24` | Window for the auto-pause rule (1–168). |
| `BOT_CHECK_DIFFICULTY` | `2` | Leading hex zeros in the memory-mixed answer (0–6; 0 = off). |

### Admin & logging

| Variable | Default | Meaning |
| --- | --- | --- |
| `ADMIN_TOKEN` | empty | Bearer secret for `/admin` and `/api/admin/*`. Empty turns both off (404). |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, or `silent`. |

---

## Data model

SQLite runs in WAL mode. Tokens and backup codes are stored as SHA-256 hashes; raw tokens never touch disk.

```mermaid
erDiagram
  SEATS ||--o{ SEAT_TOKENS : "device tokens"
  SEATS ||--o| BACKUP_CODES : "one active code"
  SEATS ||--o{ SESSIONS : "tabs"
  SESSIONS ||--o{ CHATS : "a / b session"
  CHATS ||--o{ MESSAGES : "ordered by seq"
  SESSIONS ||--o{ MESSAGES : "sender"
  SEATS ||--o{ STRIKES : "seat_id"
  SEATS ||--o{ BANS : "seat_id"
  BANS ||--o{ APPEALS : "ban_id"
  SEATS ||--o{ REPORTS : "reporter / reported"
  SEATS ||--o{ SEAT_BLOCKS : "blocker / blocked"
  SEATS ||--o{ FRIENDSHIPS : "a / b seat"
  SEATS ||--o{ FRIEND_REQUESTS : "from / to"
  SEATS ||--o{ FRIEND_INVITES : "from / to"

  SEATS {
    text id PK
    int created_at
    int last_seen_at
  }
  SESSIONS {
    text id PK
    text token_hash
    text seat_id
    text seat_token_hash
  }
  CHATS {
    text id PK
    text a_session
    text b_session
    text a_seat
    text b_seat
    int ended_at
    text end_reason
  }
  MESSAGES {
    text id PK
    text chat_id
    text sender_session
    text client_msg_id
    text body
    int seq
  }
  BANS {
    text id PK
    text seat_id
    text reason
    int expires_at
  }
```

- `chats.a_seat` / `b_seat` snapshot the seats at chat start, so blocks, reports, auto-pause, and recent-partner checks stay tied to who actually met.
- Old databases migrate in place on startup in one transaction: seats are assigned to legacy sessions first, then strikes, pauses, reports, chat seats, legacy blocks, and invite sessions are backfilled.
- **Retention:** ended chats age out after `RETENTION_HOURS` (startup + hourly); reports stay 30 days and report snapshot text is cleared after 7 days; expired pauses are kept 30 days to back the escalation window. Strike rows do not expire, and cleanup keeps sessions/seats referenced by a strike or a remaining chat, so a seat with a strike can outlive the chat window. Cleanup never deletes a session with a live socket. It deletes in small batches and yields between batches, so a large cleanup does not stall live sockets.

---

## Deploy & scale

- **Single machine:** one container, one SQLite volume. Put a TLS reverse proxy in front for public use and set `TRUST_PROXY=true` only when that proxy overwrites `X-Forwarded-For`.
- **Locking:** the server holds `<db>.server.lock` as a SQLite exclusive lock for its lifetime; the OS releases it if the process dies, so restarts never hit a stale PID lock, and restore refuses while the server is running.
- **Limits:** one process owns live chats, the queue, timers, and in-memory counters. Do not start two processes or replicas against one database file. See [docs/scaling.md](docs/scaling.md) for the full limit list and a step-by-step multi-node plan (shared state, Postgres, message bus, leader-only jobs).

---

## Reuse it

### Build your own client

The server is just JSON over `/ws`. A minimal Node client:

```js
import { solveBotCheck } from "./src/bot-check.js";

const ws = new WebSocket("ws://127.0.0.1:3000/ws");
ws.onopen = () => ws.send(JSON.stringify({ type: "hello" }));
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.type === "challenge") {
    const pow = solveBotCheck(msg.challenge, msg.difficulty);
    ws.send(JSON.stringify({ type: "hello", pow }));
  }
  if (msg.type === "ready") ws.send(JSON.stringify({ type: "find" }));
  if (msg.type === "matched") {
    ws.send(JSON.stringify({ type: "send", clientMsgId: "hello-0001", text: "Hi!" }));
  }
  console.log(msg);
};
```

For a trusted internal client you can set `BOT_CHECK_DIFFICULTY=0` and skip the challenge. Everything else — protocol tables, error codes, and close codes — is above.

### Customize the server

| To change | Edit |
| --- | --- |
| Safety rules, words, contact patterns | `src/moderation.ts` (keep them original), `MODERATION_WORDS_FILE`, and the custom lists on `/admin` |
| Matching policy or limits | `src/chat-service.ts`, `src/config.ts`, `.env.example` |
| Storage backend | `src/store.ts` (the SQLite store is the reference implementation) |
| Protocol messages | `src/protocol.ts` and the matching handlers in `src/chat-service.ts` |
| Brand / UI | `web/index.html`, `web/src/main.ts`, `web/src/styles.css`, `package.json` |

Keep the MIT notice in [LICENSE](LICENSE) for inherited code and add your own line for your changes.

---

## Tests & checks

```bash
npm run typecheck   # server, tests, and web type check
npm test            # 139 integration tests against a real HTTP + WebSocket server and temp SQLite
npm run build       # compiles the server and builds the reference page into web/dist
```

The tests use real sockets and a temporary database; they do not mock the chat service.

The seeded simulation uses a fixed seed set. To replay one seed, run `SIM_SEED=7 npx vitest run tests/simulation.test.ts`.

<details>
<summary>Test files (20 files, 139 tests)</summary>

| File | Covers |
| --- | --- |
| `tests/matching.test.ts` | Pairing, roles, no self-match, cancel, disconnect while waiting, leave and search again |
| `tests/protocol.test.ts` | Bad JSON, hello first, second hello, unknown type, ping/pong, text/id validation, rate limit |
| `tests/reconnect.test.ts` | Resume and replay, partner away/back, grace timeout, socket takeover |
| `tests/duplicate-retry.test.ts` | Retry before/after reconnect, retry while partner away, pipelined send + leave |
| `tests/moderation.test.ts` | Contact blocking, warnings and pauses, Bangla/Banglish rules, live settings, appeals, reports, blocks, stale chats, multi-tab pause |
| `tests/retention.test.ts` | Report retention, pause history retention, live sessions excluded from cleanup |
| `tests/app.test.ts` | Health, public config, security headers, safety pages, origin check, shutdown, session eviction |
| `tests/friends.test.ts` | Seats, backup codes, lockout, requests, online state, undo, blocked invites, private chat, seat logout |
| `tests/admin.test.ts` | Admin off without token, auth, live counts, reports, appeals, settings validation |
| `tests/limits.test.ts` | Per-IP connection cap and release, new-session limit, close code 4029, saved token resume |
| `tests/ops.test.ts` | Queue pause/resume, auto-pause, live speed controls, audit log, settings validation |
| `tests/hardening.test.ts` | Bot check and wrong answers, difficulty 0, metrics, backup, concurrent chats |
| `tests/reliability.test.ts` | Seat auto-pause, adaptive bucket, shared seat bucket, cooldown, queue cap, write queue, bot-check cost, lock across eviction |
| `tests/migrations.test.ts` | Legacy database gets seats before strikes, pauses, reports, chat seats, and blocks are backfilled |
| `tests/lock.test.ts` | Single-owner database lock, stable lock file across owners, non-database lock refusal |
| `tests/simulation.test.ts` | Seeded simulation on a fake clock (no self-match, no blocked-seat match, no session in two chats, no duplicate on retry, no sequence gaps, exact seed replay) plus a seeded run over real WebSockets: match, message, leave, drop and resume |
| `tests/log-redaction.test.ts` | Logs hold no admin token, session or seat token, backup code, message body, or report note |
| `tests/crash-safety.test.ts` | Hard-kill server, database integrity, open chats closed on restart, saved session and retry still work |
| `tests/operability.test.ts` | Slow-consumer close, admin event-loop lag and memory, bounded cleanup batches |
| `tests/safety-decisions.test.ts` | Report snapshot consent and default-off, 7-day snapshot cleanup, word list file, live admin word edits |

</details>

---

## Project layout

<details>
<summary>Repository tree</summary>

```text
bal-chat/
├─ src/
│  ├─ app.ts                 Fastify routes, static files, /ws upgrade, headers, admin API
│  ├─ chat-service.ts        Sessions, matching, chats, reconnect, retries, limits, write queue
│  ├─ config.ts              Environment parsing and validation
│  ├─ moderation.ts          Safety rules and text normalization
│  ├─ protocol.ts            Shared message types and parser
│  ├─ rate-limit.ts          Adaptive token bucket
│  ├─ loop-lag.ts            Event-loop delay monitor
│  ├─ bot-check.ts           Server side of the proof-of-work check
│  ├─ pow.ts                 Memory-mixed proof of work shared with the browser
│  ├─ safety-pages.ts        /safety and /safety/privacy pages
│  ├─ admin-pages.ts         /admin page HTML, CSS, script
│  ├─ store.ts               SQLite schema, migrations, queries
│  └─ server/
│     ├─ lock.ts             Exclusive SQLite server lock
│     └─ main.ts             Entry point, listen, cleanup timer, shutdown
├─ scripts/
│  ├─ backup.ts              Online SQLite backup
│  ├─ restore.ts             Checked, lock-protected restore
│  ├─ loadtest.ts            Paired-chat load test
│  └─ soak.ts                Repeated chats for a set time
├─ tests/                    Vitest integration tests and helpers
├─ web/                      Optional reference client (Vite, no framework)
├─ docs/
│  ├─ images/                README screenshots and mascot.svg (Balu)
│  └─ scaling.md             Single-node limits and multi-node plan
├─ Dockerfile, docker-compose.yml, .env.example
├─ CONTRIBUTING.md, CODE_OF_CONDUCT.md, SECURITY.md, LICENSE
└─ README.md
```

</details>

---

## Status & roadmap

Phases 0–5 are merged and covered by tests: foundations, core random chat, safety tools, comfort features (friends, invites, backup codes), operations (admin, audit, metrics, backup/restore), and hardening (bot check, adaptive rate limits, load test).

Known limits, by design: single-node only (one process, one SQLite file), text only, no accounts or profiles. The step-by-step path to multi-node — shared state, Postgres, message bus, leader-only jobs — is documented in [docs/scaling.md](docs/scaling.md) for when a deployment outgrows one box.


---

## Contributing & security

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and follow the [Code of Conduct](CODE_OF_CONDUCT.md). Pull requests run typecheck, tests, build, CodeQL, and review bots; answer every review comment and resolve its thread before merge.

Do not report security problems in a public issue — follow [SECURITY.md](SECURITY.md) and use GitHub's private vulnerability reporting.

## Credits

- UI direction was informed by [unslop](https://github.com/heydamir/unslop) (CC BY 4.0), [Impeccable](https://github.com/pbakaus/impeccable) (Apache-2.0), and [Superpowers](https://github.com/obra/superpowers) (MIT). No source code was copied from them.
- Fonts are self-hosted through `@fontsource-variable/fraunces` and `@fontsource-variable/instrument-sans` (SIL Open Font License).

## License

[MIT](LICENSE) © 2026 BAL-Chat contributors.
