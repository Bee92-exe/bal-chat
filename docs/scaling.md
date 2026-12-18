# Single-node limit and scale plan

BAL-Chat runs as one Node.js process with one SQLite file. This is deliberate for a small,
self-hosted site: one process keeps matching, chat state, rate limits, and reconnect timers in
memory, and SQLite keeps the data in one file that is easy to back up.

## Current limit

- Do not start two server processes on the same database file or run two replicas of the container
  at the same time.
- A live chat lives in the memory of the process that created it. A second process would not know
  about that chat, the waiting queue, reconnect timers, per-IP counters, or bot challenges.
- On startup, old open chats are marked `server_restart` and end. Users start again from idle.
- All writes go through one synchronous SQLite connection. This is fast for short chats on one
  machine, but one process cannot use more than one CPU core for chat work.
- Per-IP limits and speed controls live in process memory. A restart clears the per-IP counters.
  `rate_limit_*` and the other live settings are stored in SQLite and survive restarts.
- One write queue batches messages from all live sockets into one SQLite transaction. This cuts
  disk syncs under load, but one process still owns every write.

## Algorithms in this build

- **Adaptive token bucket** (`src/rate-limit.ts`): each seat and IP has a token bucket. The bucket
  refills at `max / window`. When a burst finds it empty, the key gets one heat point; heat halves
  the bucket size and refill speed, up to six steps. Quiet keys cool down after
  `max(30s, 4 * window)`. Live admin `rate_limit_*` changes update the bucket at once.
- **Fair safe matching** (`src/chat-service.ts`): the queue stays in arrival order. The matcher
  takes the oldest waiting person and scans for the oldest compatible partner. It skips blocked
  pairs, two tabs on the same seat, and pairs that shared a chat inside
  `RECENT_PARTNER_WINDOW_MS`. If no fresh partner waits, the second pass allows a recent partner so
  the queue never stalls. Each pass scans at most 100 oldest entries and 1000 pair checks. The
  queue is capped by `MAX_QUEUE_SIZE`; extra searchers get `server_busy`.
- **Durable write queue**: messages wait in a bounded array (`WRITE_QUEUE_LIMIT`). A full queue
  flushes at once; otherwise one `setImmediate` callback writes the whole batch in one transaction,
  then sends acks and deliveries. On shutdown, `preClose` terminates the sockets first and then
  `service.shutdown()` still writes queued messages to SQLite; those messages get no acks or live
  delivery. A failed batch returns `server_busy` so the sender can retry with the same `clientMsgId`.
- **Memory-mixed bot check** (`src/pow.ts`, `src/bot-check.ts`): a nonce must hash to a seed, expand
  the seed into a 256-word table with xorshift32, mix the table twice with data-dependent indexes,
  and fold it to a final hash with the needed leading zeros. A wrong answer adds IP cost: every two
  failures in five minutes raise the challenge difficulty by one, up to +3.
- **Edge limits**: a raw frame bucket per socket stops floods before JSON parsing. WebSocket
  upgrades have a per-IP bucket, HTTP `/api/*` and `/admin*` have a per-IP bucket, and HTTP
  request, header, and keep-alive timeouts are bounded.
- **Metrics**: daily counters now include `rate_limited`, `frame_floods`, `bot_check_failed`, and
  `write_batches` beside the existing totals.

For one machine, raise `PER_IP_MAX_CONNECTIONS`, `PER_IP_SESSION_LIMIT` (see the README table),
and the message speed limits only as far as the machine can hold. Use `npm run loadtest` on the
target machine to measure latency before opening the site.

## When one node is not enough

The plan keeps the same WebSocket protocol and moves shared state out of process memory in steps.
Each step is useful on its own.

1. **Split HTTP and chat.** Put static files and `/api/*` behind a CDN or reverse proxy. Keep `/ws`
   on the chat node. This frees the chat process from asset traffic.
2. **Move chat state to a shared store.** Replace the in-memory `sessions`, `chats`, queue, and
   reconnect timers with Redis (or another low-latency store): hashes for chat state, a list for
   the waiting queue, keys with TTL for grace and idle timers, and counters for per-IP and speed
   limits. Use short Lua scripts or transactions for match, leave, and report so two nodes cannot
   pair the same person twice.
3. **Move SQLite to Postgres.** SQLite is single-writer. Postgres lets several nodes store messages,
   seats, friends, reports, and settings. Keep the store interface in `src/store.ts`; add a second
   implementation behind the same methods.
4. **Make sockets stateless between nodes.** A socket can connect to any node, and nodes exchange
   server-to-client messages through Redis pub/sub (or a message bus): `matched`, `message`,
   `partner_away`, `banned`, `friends`, and `unbanned`.
5. **Stable routing.** Use sticky sessions by IP or a small session cookie only for `/ws`, so a
   reconnect lands on a node that can find the same state quickly. With step 2 this is an
   optimization, not a requirement.
6. **Move cleanup and metrics.** Run retention cleanup, backup, and metrics rollups as one leader
   job (a Redis lock or a single scheduled container) so two nodes do not race.
7. **Bot check and limits behind a proxy.** With `TRUST_PROXY=true`, make sure the proxy overwrites
   `X-Forwarded-For` and does not let clients set it.

## What does not change

- No accounts. Sessions stay random tokens; the server keeps hashes.
- Messages live in the database only for the retention window.
- The page, safety pages, admin page, and protocol stay the same. The admin API is safe to put
  behind the same proxy because it only needs the bearer token.
