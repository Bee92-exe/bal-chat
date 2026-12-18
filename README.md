# BAL-Chat

Anonymous one-to-one text chat for two strangers. No account, no profile, no photos. Open a seat, talk to one person, leave when you want.

This folder holds Phase 0 (foundations), Phase 1 (core random-chat MVP), Phase 2 (safety tools), Phase 3 (comfort features), Phase 4 (operations), and Phase 5 (hardening) of the BAL-Chat rebuild. Phase 6 (public launch) stays open. It is a clean TypeScript implementation. It does not copy code, text, logos, or images from any other chat site.

## What works now

- **Random matching.** The oldest waiting person is paired with the oldest compatible partner. A person never matches with themselves, a second tab on their own seat, or someone they blocked. A pair that shared a recent chat is skipped while another partner waits. The queue is capped by `MAX_QUEUE_SIZE`.
- **One-to-one text chat.** Messages have server sequence numbers. Typical text rules apply: trimmed text, 1 to 500 characters, basic per-session rate limit.
- **Typing signal and leave.** The other person sees "Stranger is typing…". Ending a chat frees both people to search again.
- **Reconnect in a short window.** If a socket drops, the partner sees "holding their seat". The chat stays open for `RECONNECT_GRACE_MS` (default 30 seconds). A return with the session token restores the same chat and replays missed messages. If time runs out, the chat ends for both.
- **Safe retry.** Each outgoing message has a `clientMsgId`. The sender can resend it after a lost ack or a reconnect. The server stores it once and returns the first ack.
- **Plain TypeScript chat page.** Idle, searching, chat, partner away, partner left, and reconnecting states. No frontend framework.
- **Single-machine storage.** SQLite keeps sessions, chats, and messages. Ended chats older than `RETENTION_HOURS` (default 24) are removed on startup and then once per hour.
- **Safety rules.** Messages pass original rules for English, Banglish, and Bangla before they are stored. Contact details, links, and social handles are blocked with a notice. Abuse gets a warning and a strike. Severe threats pause the seat at once. Three strikes in 24 hours pause the seat. Strikes, pauses, and blocks belong to the seat, so a new tab does not clear them.
- **Timed pauses and appeals.** A paused seat can still connect, read its status, and send one short appeal per pause. The pause steps up: 30 minutes, 24 hours, then 7 days.
- **Report and block.** Both buttons sit in the chat header. Report stores a category and optional note, ends the chat, and blocks the pair from matching again. Block ends the chat and does the same. The page shows a clear notice after each.
- **Live moderation settings.** Rows in the `settings` table (`moderation_enabled`, `strike_limit`, `strike_window_hours`) override the environment defaults without a restart.
- **Operations (Phase 4).** The admin page can pause and resume matching, set the auto-pause rule, and set live speed controls for messages. Every admin action and every auto-pause goes to a structured audit log. Metrics count sessions, messages, blocked messages, reports, appeals, and pauses per day.
- **Friends list.** During a chat, press **Add friend** to send a request. The other person accepts or declines in the Friends panel. The list shows who is online. A notice tells you when a new request arrives while the panel is closed. Remove a friend at any time; an **Undo** button stays for 8 seconds.
- **Private chat with a friend.** Press **Invite** next to an online friend. They see the invite on their idle screen and can join or decline. Joining opens a normal chat between the two of you.
- **Seat and backup code.** Each browser gets a seat in local storage. Friends and backup codes belong to the seat, so a new tab keeps them. A backup code (16 letters and digits in four groups) opens the same seat on another device. Only the newest code works. **Sign out other devices** removes every other seat token and disconnects other devices; they start on a fresh seat, while this device keeps its seat.
- **Local chat saving.** Turn on **Save chats on this device** in Settings. Sent and received messages of each chat are kept in this browser (last 20 chats) and can be read or cleared in Settings. Nothing is uploaded.
- **Sound and theme settings.** Choose Light paper, Dusk, or match this device. Turn on a soft sound for new messages.
- **Browser notifications.** Turn on notifications in Settings to get a browser notice for messages that arrive while the tab is in the background.
- **Shareable safety pages.** `/safety` and `/safety/privacy` are plain HTML pages with one shared stylesheet and the same bundled fonts as the chat page. They work without JavaScript or an account and are linked from the page footer.
- **Admin page.** `/admin` reads reports, appeals, live counts, 7-day metrics, and the audit log. It changes moderation, queue, auto-pause, and speed settings live. It needs the `ADMIN_TOKEN` environment variable. With no token set, `/admin` and the admin API return 404.
- **Auto rule.** A seat is paused on its own after reports from `AUTO_PAUSE_REPORTS` different seats inside `AUTO_PAUSE_WINDOW_HOURS` (default 3 seats in 24 hours). Repeat reports from tabs on one seat count once. Set the count to 0 to turn the rule off. The admin page can change both values live.
- **Bot check.** A new session must answer a memory-mixed proof-of-work challenge before the server creates it: find a nonce so the final answer starts with `BOT_CHECK_DIFFICULTY` hex zeros (default 2, 0 turns it off). Each try mixes a 1 KiB table from the seed hash before the final hash, so a wrong answer costs more than one hash. Wrong answers from one IP raise its difficulty for five minutes. The browser solves it in a few milliseconds and then sends `hello` again. A saved session token skips the challenge.
- **Backup, restore, and load test.** `npm run backup` copies the SQLite file while the server runs. `npm run restore -- <file>` puts a checked backup back while the server is stopped: it refuses while the server lock file (`<db>.server.lock`) is held, checkpoints the stopped database first, swaps the copy in through a staging file, and keeps the previous database as `<db>.before-restore`. `npm run loadtest -- ws://127.0.0.1:3000/ws` creates `PAIRS` pairs one at a time, then sends `MESSAGES` from every pair at the same time and prints throughput and latency. Set `BOTH_SIDES=1` to send from both people in each pair. Set `PRESSURE=1` to send all `MESSAGES` at once per sender and print rate-limit errors and retry wait seconds; keep `MESSAGES` below 290 so the socket frame limit does not close the client first. Set `QUIET_WAIT_MS=41000` to wait, then send a second burst from the same seats and report both phases. Set `ADMIN_TOKEN` to add server metrics from `/api/admin/overview` before and after the wait (only over HTTPS or to a loopback address). Raise the per-IP limits on the test server so one machine can act as many users.
- **Traffic and reliability.** Adaptive token buckets limit each seat's messages and each IP's WebSocket upgrades. A burst that hits the limit adds heat, which halves its bucket for a while. Each socket also has a raw frame bucket. One IP can open only so many HTTP API requests per window. Matching takes the oldest waiting people first, never pairs two tabs of one seat, and skips a recent partner while another person waits. A reporter waits `REPORT_COOLDOWN_MS` before searching again. Messages wait in a bounded write queue and are saved in one SQLite transaction per batch, with a forced flush when the queue is full.
- **Hardening basics.** Strict message parsing, frame size limit, per-seat message rate limit, per-IP connection cap, upgrade rate, and new-session limit, proof-of-work bot check, origin check on WebSocket upgrades, security headers, HTTP timeouts, WebSocket heartbeat, and graceful shutdown.
- **Tests, CI, Docker.** 94 tests cover matching, protocol, reconnect, duplicate retries, safety rules, pauses, appeals, reports, blocks, friends, invites, backup codes, safety pages, admin tools, operations, per-IP limits, bot check, metrics, backup, a small load run, retention, legacy database migration, the origin check, seat-based auto-pause, adaptive flood control, fair matching, report cooldown, the queue cap, and the write queue. GitHub Actions runs typecheck, tests, and build. A multi-stage Dockerfile and Compose file build one service.

## Not in this build

These stay out for now: CAPTCHA, image sharing, multi-node sync, email or password sign-in, and public launch work (Phase 6). See [docs/scaling.md](docs/scaling.md) for the single-node limit and the plan for more than one server.

BAL-Chat has no user accounts by design. A session is a random token kept in the browser tab's `sessionStorage`. A seat is a long-lived browser identity kept in `localStorage`; it holds friends and backup codes, not chat messages.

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
| `RATE_LIMIT_WINDOW_MS` | `10000` | Window for the per-seat message limit. |
| `RATE_LIMIT_MAX` | `20` | Max new messages per seat in one window. Tabs on one seat share the bucket. Retries are not counted. |
| `MODERATION_ENABLED` | `true` | Turn the safety rules on or off. |
| `STRIKE_LIMIT` | `3` | Abuse strikes inside the window that pause a seat. Min 1, max 20. |
| `STRIKE_WINDOW_HOURS` | `24` | Window for counting strikes. Min 1, max 720. |
| `BOT_CHECK_DIFFICULTY` | `2` | Hex zeros a new session must find in the memory-mixed answer. Min 0, max 6. Set 0 to turn the bot check off. |
| `AUTO_PAUSE_REPORTS` | `3` | Reports from different seats inside the window that pause a seat. Min 0, max 20. Set 0 to turn the rule off. |
| `AUTO_PAUSE_WINDOW_HOURS` | `24` | Window for the auto-pause rule. Min 1, max 168. |
| `PER_IP_RATE_MAX` | `60` | WebSocket upgrade attempts from one IP per window. Min 1, max 100000. |
| `PER_IP_RATE_WINDOW_MS` | `10000` | Window for the per-IP upgrade limit. Min 100, max 600000. |
| `REPORT_COOLDOWN_MS` | `5000` | Wait after a report before that seat can search again. Min 0, max 600000. |
| `WRITE_QUEUE_LIMIT` | `500` | Max messages held for one database batch before a forced flush. Min 1, max 10000. |
| `RECENT_PARTNER_WINDOW_MS` | `600000` | Try not to pair two seats again inside this window when someone else waits. Min 0, max 86400000. Set 0 to turn it off. |
| `MAX_QUEUE_SIZE` | `2000` | Max waiting people in the matching queue. A new search gets `server_busy` when the queue is full. Min 1, max 100000. |
| `ADMIN_TOKEN` | empty | Secret for `/admin` and `/api/admin/*`. Empty turns the admin page and API off (404). |
| `TRUST_PROXY` | `false` | Read the client IP from `X-Forwarded-For`. Set `true` only behind your own reverse proxy. |
| `PER_IP_MAX_CONNECTIONS` | `20` | Max open WebSocket connections from one IP address. Min 1, max 10000. |
| `PER_IP_SESSION_LIMIT` | `30` | Max new sessions from one IP inside the window. Min 1, max 10000. |
| `PER_IP_SESSION_WINDOW_MS` | `60000` | Window for the per-IP new-session limit. Min 1000, max 3600000. |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, or `silent`. |

## How matching works

1. A client opens a WebSocket to `/ws` and sends `hello`, with an optional saved `token`.
2. A new session (no saved token) first gets a `challenge`. The client solves the proof of work and sends `hello` again with `pow`. A valid saved token skips the challenge.
3. `find` puts the session at the end of the waiting queue and sends `searching`. While the queue is paused by an admin, `find` returns `queue_paused`; while it is full, `find` returns `server_busy`.
4. The matcher takes the oldest waiting person and scans for the oldest compatible partner. It skips two tabs of one seat, skips pairs with a block between them, and skips pairs that shared a chat inside `RECENT_PARTNER_WINDOW_MS`. A second pass allows a recent partner so the queue never stalls. Each pass scans at most 100 oldest entries and 1000 pair checks.
5. When two valid sessions are found, the server creates a chat in SQLite and sends `matched` with the same `chatId` and opposite roles (`a` and `b`).
6. Waiting sessions leave the queue when they send `cancel_find`, disconnect, or get matched.
7. Chat state lives in one server process. After a server restart, chats that were open are marked `server_restart` and clients start from the idle screen.

## Server flow and algorithms

The server is plain TypeScript with one SQLite file. Each file has one job, so a fork can change one part without touching the rest. [docs/scaling.md](docs/scaling.md) explains the single-node limit and the steps to run more than one server.

```text
client frame
  -> per-socket frame bucket (src/chat-service.ts)
  -> JSON parse and validation (src/protocol.ts)
  -> session lookup, bot check, rate limit, moderation (src/chat-service.ts)
  -> state change in memory (sessions, queue, chats, timers)
  -> SQLite write through the write queue or direct query (src/store.ts)
  -> server reply or partner delivery (src/protocol.ts)
```

- **Edge limits (`src/app.ts`, `src/rate-limit.ts`).** WebSocket upgrades pass a per-IP token bucket and an open-connection cap before the upgrade. HTTP `/api/*` and `/admin*` pass a per-IP bucket. Every request gets security headers and timeouts.
- **Adaptive token bucket (`src/rate-limit.ts`).** Each seat, IP, and socket has a token bucket. A burst that finds the bucket empty adds heat; each heat step halves the bucket size and refill speed, up to six steps. Quiet keys cool down after `max(30s, 4 * window)`. Live admin `rate_limit_*` values are read on every call, so changes apply at once.
- **Bot check (`src/bot-check.ts`, `src/pow.ts`).** A new session must find a nonce whose memory-mixed answer starts with `BOT_CHECK_DIFFICULTY` hex zeros. Wrong answers from one IP raise that IP's difficulty for five minutes. The browser and the server import the same mix.
- **Fair matching (`src/chat-service.ts`).** Oldest-first queue, no self or same-seat pairs, block check, recent-partner skip with a fallback pass, scan caps, and a queue cap.
- **Moderation (`src/moderation.ts`).** Text is normalized first, then checked by three tiers: contact and spam, abuse, and severe threats. Strikes, pauses, and blocks belong to the seat.
- **Durable write queue (`src/chat-service.ts`).** Messages wait in a bounded array (`WRITE_QUEUE_LIMIT`). A full queue flushes at once; otherwise one `setImmediate` callback saves the whole batch in one SQLite transaction, then sends acks and deliveries. On shutdown, `preClose` terminates the WebSockets first and then calls `service.shutdown()`, which still writes queued messages to SQLite; those messages get no acks or live delivery. A failed batch returns `server_busy` so the sender can retry with the same `clientMsgId`.
- **Operations (`src/app.ts`, `src/admin-pages.ts`).** `/admin` and `/api/admin/*` need `ADMIN_TOKEN`. Admin changes to moderation, queue pause, auto-pause, and speed limits are stored in `settings` and read live. Every admin action and auto-pause writes an `audit_log` row. Daily counters live in `daily_metrics`.
- **Background jobs (`src/server/main.ts`).** Retention cleanup runs at startup and once per hour. Paused seats get `banned` on the socket, and an admin lift sends `unbanned`.

## WebSocket protocol

Endpoint: `/ws`. Every frame is a JSON object with a `type`. A frame must be valid JSON, text, and no larger than 16 KiB. `hello` must be the first frame. Unknown types and bad fields return an `error` frame.

### Client to server

| Type | Fields | Effect |
| --- | --- | --- |
| `hello` | `token?`, `seatToken?`, `pow?` | Starts or resumes a session. An unknown token starts a new session. `seatToken` restores the browser's seat; an unknown value starts a new seat. For a new session the server first replies `challenge`; send `hello` again with `pow` that solves it. |
| `find` | — | Joins the waiting queue. Errors with `already_in_chat` when the session is in a chat. |
| `cancel_find` | — | Leaves the waiting queue. |
| `send` | `clientMsgId`, `text` | Stores and sends one message. `clientMsgId` is 8–64 chars of `A-Z a-z 0-9 _ -`. |
| `typing` | `on` | Sends typing state to the partner. |
| `leave` | — | Ends the current chat for both people. |
| `block` | `chatId` | Ends the chat and stops this session from matching with the partner again. `chatId` must match the chat the page is showing. |
| `report` | `chatId`, `category`, `note?` | Stores a report, ends the chat, and blocks the pair. `chatId` must match the chat the page is showing. `category` is `harassment`, `sexual`, `threats`, `spam`, or `other`. `note` is up to 500 characters. |
| `appeal` | `text` | Sends one appeal for the current pause. `text` is 1 to 500 characters. |
| `backup_code_create` | — | Makes a new backup code for this seat. The old code stops working. |
| `backup_redeem` | `code` | Moves this session to the seat that owns the code. Five bad tries lock tries for one minute. |
| `friend_request` | `chatId` | Asks the partner of this chat to be a friend. If they already asked you, both become friends at once. |
| `friend_respond` | `seatId`, `accept` | Accepts or declines a request from that seat. |
| `friend_remove` | `seatId` | Removes a friend or clears a request between the two seats. The server remembers the removal for 60 seconds. |
| `friend_restore` | `seatId` | Undoes a recent removal between the two seats. |
| `friend_invite` | `seatId` | Invites an online friend to a private chat. |
| `friend_invite_respond` | `seatId`, `accept` | Accepts or declines an invite from that friend. Accepting starts a chat for both. |
| `seat_logout_others` | — | Removes every other seat token for this seat and disconnects other devices' sockets (close code `4003`). This device keeps its token; other devices reconnect on a fresh seat. |
| `ping` | `t` | Liveness check. Server answers with `pong` and the same `t`. |

### Server to client

| Type | Fields | Meaning |
| --- | --- | --- |
| `challenge` | `challenge`, `difficulty` | Reply to a `hello` that needs a new session. Find a `pow` so the final answer starts with `difficulty` hex zeros, then send `hello` again with `pow`. The answer is `sha256(mixPowTable(sha256(challenge + ":" + pow)))`; `src/pow.ts` and the page share the same mix. |
| `ready` | `protocol`, `token`, `sessionId`, `seatToken`, `activeChat`, `bannedUntil?` | Reply to `hello`. Keep `token` for reconnects and `seatToken` for friends. `bannedUntil` is present while the seat is paused. |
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
| `backup_code` | `code` | Reply to `backup_code_create`. Shown once; the server keeps only a hash. |
| `seat_restored` | `seatToken`, `bannedUntil?` | Reply to `backup_redeem`. Store the new seat token in local storage. `bannedUntil` is present while the restored seat is paused. |
| `friends` | `friends[]`, `incoming[]`, `outgoing[]`, `invites[]` | The current friends, pending requests, and incoming chat invites for this seat, with online state. Sent after `ready`, on changes, and when a friend comes online or goes offline. |
| `invite_answered` | `seatId`, `label`, `accepted` | A friend declined your chat invite. An accepted invite sends `matched` instead. |
| `seat_logout_done` | — | Reply to `seat_logout_others`. Other devices lose the seat and reconnect on a fresh seat. |
| `unbanned` | — | An admin lifted this seat's pause. The page clears the pause panel. |
| `error` | `code`, `message`, `clientMsgId?` | Request failed. `clientMsgId` is present for send errors. |
| `pong` | `t` | Reply to `ping`. |

### Error codes

`bad_json`, `bad_message`, `unknown_type`, `not_ready`, `already_hello`, `already_in_chat`, `not_in_chat`, `empty_message`, `message_too_long`, `rate_limited`, `blocked_content`, `banned`, `bad_appeal`, `not_banned`, `stale_chat`, `bad_code`, `friend_error`, `queue_paused`, `server_busy`.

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

- Strikes, pauses, and blocks are tied to the seat. A new tab with the same seat token still sees the pause, adds to the same strike count, and cannot match a blocked person. A device with no seat token gets a new seat.
- A paused seat cannot search or send. The chat ends and the partner gets `partner_left` with reason `left`.
- Pause length uses the number of pauses in the last 30 days: first 30 minutes, second 24 hours, third and later 7 days.
- A paused seat sends an `appeal` with 1 to 500 characters. One open appeal is kept per pause. A moderator reviews it on the admin page.
- `report` stores `chat_id`, reporter and reported session, their seat ids, category, and trimmed note. It then adds a block and ends the chat. The report and block are written in one transaction. Reports are kept for 30 days. Auto-pause counts different reporter seats, so two tabs on one seat count as one report.
- `block` adds a row in `blocks` and a seat-to-seat row in `seat_blocks`. Matching never pairs two sessions when either one blocked the other or when their seats have a block.
- `report` and `block` stay available for five minutes after a chat ends, so the person still at the table can act on the chat that just closed. Each action carries the `chatId` the page is showing; an old dialog aimed at a different or expired chat gets `stale_chat` and changes nothing.
- Live settings live in the `settings` table. Example: `INSERT INTO settings (key, value) VALUES ('strike_limit', '2') ON CONFLICT(key) DO UPDATE SET value = excluded.value;` takes effect on the next message. Use `moderation_enabled` (`true` or `false`), `strike_limit` (1 to 20), and `strike_window_hours` (1 to 720).
- Limits to know: per-IP caps stop one address from opening many sockets or creating many new sessions. A new tab is still a new session, but it stays on the same seat. The rules are simple lists and can miss cases or catch harmless text; reports cover the gap.

## Admin page

Set `ADMIN_TOKEN` to a long random value. With an empty value, `/admin`, its asset files, and `/api/admin/*` return 404.

Open `/admin` and enter the token. The page keeps the token only in `sessionStorage` for that tab. It shows:

- **Live counts:** online sessions, waiting people, active chats, paused seats.
- **Moderation settings:** rules on or off, strike limit, strike window, pause matching, auto-pause report count and window, messages per speed window, and speed window seconds. Changes apply to the next message or search.
- **Abuse metrics:** 7-day totals for sessions, messages, blocked messages, reports, appeals, and pauses.
- **Appeals:** every appeal with its pause reason and end time. **Lift pause** ends the pause now and tells the paused tab with `unbanned`. **Dismiss** closes the appeal and leaves the pause as it is.
- **Reports:** newest first, with category, note, chat id, and reporter and reported session ids (short forms).
- **Audit log:** newest first, with time, actor (`admin` or `system`), action, and structured detail. Admin settings changes, appeal actions, and auto-pauses are recorded.

API routes (all need `Authorization: Bearer <ADMIN_TOKEN>`): `GET /api/admin/overview` (counts, settings, 7-day metrics, recent audit rows), `GET /api/admin/reports`, `GET /api/admin/appeals`, `POST /api/admin/appeals/:id` with `{"action":"lift"|"dismiss"}`, and `POST /api/admin/settings` with any of `moderation_enabled`, `strike_limit`, `strike_window_hours`, `queue_paused`, `auto_pause_reports`, `auto_pause_window_hours`, `rate_limit_max`, `rate_limit_window_ms`.

## Per-IP limits

- One IP address can hold at most `PER_IP_MAX_CONNECTIONS` open WebSocket connections. Extra upgrades get HTTP 429 and are closed.
- One IP address can try at most `PER_IP_RATE_MAX` WebSocket upgrades in `PER_IP_RATE_WINDOW_MS`. Extra tries get HTTP 429. HTTP requests to `/api/*` and `/admin*` also have a per-IP token bucket (120 per 10 seconds, with the same heat penalty).
- One IP address can create at most `PER_IP_SESSION_LIMIT` new sessions in `PER_IP_SESSION_WINDOW_MS`. Extra tries get `error` with code `rate_limited` and close code `4029`. The page stops reconnecting and shows a wait notice. A saved session token still resumes without counting as new.
- Behind a TLS reverse proxy, set `TRUST_PROXY=true` so the server reads the client address from `X-Forwarded-For`. Leave it `false` when clients connect directly, or a client can fake that header.

## Storage and privacy

- Session tokens and seat tokens are random 256-bit values. The database stores only their SHA-256 hash. Backup codes are stored as a SHA-256 hash too and are replaced when a new one is made.
- A seat keeps friend links and requests. Its rows go when the seat has been idle past the retention window and no session points to it.
- Settings, saved chats, and the seat token live in the browser's local storage. The server never receives saved chats.
- Message rows live in the SQLite file until the chat ends and the retention window passes. Delete or protect `data/bal-chat.db` as private data.
- Ended chats are removed on startup and once per hour after that. Active chats from a crash are marked ended at startup and then age out normally. Reports stay for 30 days, and expired pauses are kept for 30 days to back the pause escalation window. Strike rows do not expire, and cleanup keeps any session or seat referenced by a strike, so that seat's tokens, friends, and backup codes can stay past the retention window. Cleanup never removes a session that still has a live socket.
- Messages are sent over the WebSocket in plain JSON. Put the app behind HTTPS (a reverse proxy with TLS) before you open it to the internet, so browsers use `wss://`.
- Moderation is a first guard, not a full review team. Read reports and review appeals by hand on the admin page.

## Safety rules in detail

See [Safety and moderation](#safety-and-moderation). The plan for this phase is in `docs/plans/2026-12-17-phase-2-safety.md`.

## Tests and checks

```bash
npm run typecheck   # server, tests, and web type check
npm test            # 94 integration tests against a real HTTP + WebSocket server and temp SQLite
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
| `tests/app.test.ts` | Health route, public config, security headers, safety and privacy pages, WebSocket origin check, prompt shutdown with open sockets, session state eviction |
| `tests/friends.test.ts` | Seat tokens, backup code create and restore, code replacement and bad codes, friend requests, auto-accept, online state, remove and undo, blocked pair refusal, private chat invites, seat logout of other devices |
| `tests/admin.test.ts` | Admin off without a token, token check, live counts, report list, appeal list and lift, settings update and validation |
| `tests/limits.test.ts` | Per-IP connection cap and release, per-IP new-session limit and close code 4029, saved token still resumes |
| `tests/ops.test.ts` | Queue pause and resume, auto-pause after reports, live speed controls, audit log, settings validation |
| `tests/hardening.test.ts` | Bot-check challenge and wrong answer, check off at difficulty 0, metrics, database backup, several chats at once |
| `tests/reliability.test.ts` | Seat-based auto-pause, adaptive message bucket, shared seat bucket, report cooldown, same-seat refusal, write queue burst, queue cap, bot-check cost after wrong answers |
| `tests/migrations.test.ts` | Opening a legacy database assigns seats before backfilling strikes, pauses, reports, chat seats, and blocks |
| `tests/lock.test.ts` | Only one server holds the database lock, the lock file stays in place across owners, and a non-database lock file is refused |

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
│  ├─ app.ts                      Fastify routes, static files, /ws upgrade, headers, admin API
│  ├─ chat-service.ts             Sessions, matching, chat state, reconnect, retry, rate limits, write queue
│  ├─ config.ts                   Environment parsing and validation
│  ├─ moderation.ts               Original safety rules and text normalization
│  ├─ protocol.ts                 Shared message types and parser
│  ├─ rate-limit.ts               Adaptive token bucket for seats, IPs, and sockets
│  ├─ bot-check.ts                Server side of the proof-of-work bot check
│  ├─ pow.ts                      Memory-mixed proof of work shared by server and browser
│  ├─ safety-pages.ts             Shareable /safety and /safety/privacy pages
│  ├─ admin-pages.ts              /admin page HTML, CSS, and script
│  ├─ store.ts                    SQLite schema, migrations, and queries
│  ├─ server/lock.ts              SQLite exclusive lock held while the server owns the database
│  └─ server/main.ts              Process entry, listen, cleanup timer, shutdown
├─ scripts/
│  ├─ backup.ts                  Online SQLite backup
│  ├─ restore.ts                 Restore a checked backup (server stopped)
│  └─ loadtest.ts                Paired-chat load test against a running server
├─ tests/                         Vitest integration tests and helpers
├─ web/
│  ├─ index.html                  Chat page markup
│  ├─ public/favicon.svg
│  ├─ public/fonts/               Bundled Fraunces and Instrument Sans files for the chat, safety, and admin pages
│  ├─ src/main.ts                 Socket, reconnect, retry, UI state, DOM rendering
│  ├─ src/styles.css              Visual system and responsive layout
│  └─ vite.config.ts              Dev server proxy and production build
├─ docs/plans/                    Implementation plans (Phase 1 to Phase 5)
├─ docs/scaling.md                Single-node limit and plan for more servers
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
- **Phase 3 — Comfort features (done):** friends list, seat and backup code, local chat saving, sound and theme settings, browser notifications, shareable safety pages `/safety` and `/safety/privacy`.
- **Phase 4 — Operations (done):** admin page with live counts, report list, appeal review, live moderation settings, queue pause, auto-pause rule, live speed controls, and structured audit log.
- **Phase 5 — Hardening (done):** per-IP connection cap and new-session limit, proof-of-work bot check, abuse metrics, load test script and load test, backup and restore scripts, and a documented single-node limit with a scale plan in `docs/scaling.md`.
- **Phase 6 — Launch (open):** legal pages, privacy review, domain and TLS, monitoring, rollout plan, public repository release.

## Credits and references

UI direction was informed by these works. No source code was copied from them.

- [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky, CC BY 4.0 — audit for generic AI-looking UI, one clear direction, quiet chrome, one signature detail.
- [Impeccable](https://github.com/pbakaus/impeccable) by Paul Bakaus, Apache-2.0 — design vocabulary, `PRODUCT.md` / `DESIGN.md` context files, and checks for slop patterns.
- [Superpowers](https://github.com/obra/superpowers) by Jesse Vincent and contributors, MIT — plan-first work, tests before code, and verification before completion.

Fonts are self-hosted through `@fontsource-variable/fraunces` and `@fontsource-variable/instrument-sans` (SIL Open Font License). The serif warmth of Fraunces and the compact Instrument Sans are bundled into the page; no font requests leave the user's browser.

## License

[MIT](LICENSE) © 2026 BAL-Chat contributors.
