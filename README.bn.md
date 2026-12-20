<div align="center">

<img src="docs/images/mascot.svg" alt="Balu, BAL-Chat-এর মাসকট — সানগ্লাস আর নকল গোঁফওয়ালা এক দুষ্টু স্পিচ বাবল" width="300">

# BAL-Chat

**দুইজন অপরিচিত। কোনো নাম নেই। একটা বেশ সন্দেহজনক গোঁফ।**

অজ্ঞাতনামা এক-টু-এক টেক্সট চ্যাটের জন্য একটি ছোট, পুনর্ব্যবহারযোগ্য, ওপেন-সোর্স সার্ভার —<br>
নিয়ে নিন, নিজের মতো কাস্টমাইজ করুন, আর নিজের চ্যাট চালান।

[![CI](https://github.com/Bee92-exe/bal-chat/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Bee92-exe/bal-chat/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node](https://img.shields.io/badge/node-%3E%3D22-5FA04E)
![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6)
![Tests](https://img.shields.io/badge/tests-111%20integration-brightgreen)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-orange.svg)](CONTRIBUTING.md)

[দ্রুত শুরু](#quick-start) ·
[স্ন্যাপশট](#snapshots) ·
[টেক স্ট্যাক](#tech-stack) ·
[আর্কিটেকচার](#architecture) ·
[প্রোটোকল](#websocket-protocol) ·
[সেফটি](#safety--moderation) ·
[কনফিগারেশন](#configuration) ·
[ডিপ্লয়](#deploy--scale) ·
[পুনর্ব্যবহার](#reuse-it) ·
[অবদান](#contributing--security)

🇬🇧 [Read in English](README.md)

</div>

---


**BAL-Chat** হলো TypeScript-এ লেখা একটি protocol-first WebSocket সার্ভার: random matching, reconnect grace, duplicate-safe retries, seat-based moderation, admin tools এবং edge hardening — সবকিছু একটি Node.js প্রসেস আর একটি SQLite ফাইলে। নিজের ক্লায়েন্ট নিয়ে আসুন; একটি সাধারণ TypeScript ওয়েব পেজ ঐচ্ছিক রেফারেন্স UI হিসেবে দেওয়া আছে।

### এটি কাদের জন্য?

- **বিশ্ববিদ্যালয় ও স্টুডেন্ট ক্লাব**, যারা নিজেদের ক্যাম্পাসের জন্য বারবার একই অজ্ঞাতনামা চ্যাট বানাচ্ছে — এর বদলে এটি ডিপ্লয় করুন, ব্র্যান্ড করুন, আর WebSocket-এর ঝামেলায় না গিয়ে সময় দিন আপনার কমিউনিটিকে।
- **ইন্ডি বিল্ডার**, যারা অ্যাকাউন্ট, Redis বা message broker ছাড়া একটি safe-by-default অজ্ঞাতনামা চ্যাট ব্যাকএন্ড চান।
- **যারা শিখছেন**, তাদের জন্য: রিয়েল-টাইম সিস্টেম শেখার মতো কোডবেস — ছোট, শুরু থেকে শেষ পর্যন্ত typed, এবং আসল socket-এর বিপরীতে integration test দিয়ে covered।

এটি ইচ্ছা করেই MIT লাইসেন্সে দেওয়া: fork করুন, নাম বদলান, স্টাইল পাল্টান, নিজের করে নিন। লাইসেন্স নোটিশটি রাখুন; গোঁফ ঐচ্ছিক।

<a id="snapshots"></a>
## স্ন্যাপশট

বান্ডেল করা রেফারেন্স ক্লায়েন্ট (ঐচ্ছিক — সার্ভার যেকোনো WebSocket ক্লায়েন্টের সাথে কাজ করে):

| চ্যাট পেজ — অলস (idle) | চ্যাট পেজ — সক্রিয় |
| :---: | :---: |
| ![চ্যাট পেজ idle](docs/images/landing.jpg) | ![চ্যাট পেজ সক্রিয়](docs/images/chat.jpg) |

| অ্যাডমিন পেজ | সেফটি পেজ |
| :---: | :---: |
| ![অ্যাডমিন পেজ](docs/images/admin.jpg) | ![সেফটি পেজ](docs/images/safety.jpg) |

রেফারেন্স ক্লায়েন্ট **ইংরেজি ও বাংলায়** চলে (হেডারে টগল, পছন্দ ব্রাউজারে থাকে), ব্রাউজার থেকে ইনস্টল করা যায় (web manifest ও আইকন), আর শুধু লোকাল ফন্ট লোড করে: দুটি Latin woff2 ফাইল আর ডিভাইসের বাংলা ফন্ট। এই সার্ভারে নিজের ক্লায়েন্ট ডিজাইন করার পুনর্ব্যবহারযোগ্য গাইড [DESIGN.md](DESIGN.md); UI-এর লেখা `web/src/i18n.ts`-এ।

---

## কেন এই সার্ভার

- **Protocol-first।** ক্লায়েন্টের যা দরকার তা একটি ছোট JSON WebSocket প্রোটোকল (`/ws`), নিচে বর্ণিত। UI বদলান, মোবাইল অ্যাপ বানান, বা বট কানেক্ট করুন।
- **ডিফল্টভাবেই নিরাপদ।** Moderation সার্ভারে চলে, মেসেজ সংরক্ষণের আগেই। স্ট্রাইক, পজ ও ব্লক সিটকে অনুসরণ করে, ট্যাবকে নয়।
- **কোনো অ্যাকাউন্ট নেই।** প্রতিটি ট্যাব একটি random session token পায়; প্রতিটি ব্রাউজার পায় একটি দীর্ঘস্থায়ী seat token। সার্ভার শুধু SHA-256 hash সংরক্ষণ করে।
- **অপব্যবহার ঠেকানোর জন্য তৈরি।** Adaptive token bucket, per-IP সীমা, frame সীমা, origin check, proof-of-work bot check, queue সীমা এবং bounded write queue।
- **যেখানে Node চলে সেখানেই চলে।** একটি প্রসেস, একটি SQLite ফাইল (WAL), একটি Dockerfile এবং একটি Compose ফাইল। Redis নেই, message broker নেই, বাইরের কোনো সার্ভিস নেই।

---

<a id="tech-stack"></a>
## টেক স্ট্যাক

| স্তর | পছন্দ | কেন |
| --- | --- | --- |
| Runtime | **Node.js ≥ 22** | একটি প্রসেস লাইভ চ্যাট, queue, timer ও counter নিজের কাছে রাখে |
| ভাষা | **TypeScript 7** (strict, ESM) | সার্ভার, ক্লায়েন্ট ও টেস্টের মধ্যে shared protocol type |
| HTTP সার্ভার | **Fastify 5** + `@fastify/static` | Static ক্লায়েন্ট, `/api`, `/admin`, security header, timeout |
| Real-time | **`ws` 8** (raw WebSocket) | `/ws`-এ ছোট JSON প্রোটোকল; ক্লায়েন্টের জন্য কোনো framework lock-in নেই |
| ডেটাবেস | **SQLite (WAL)** via `better-sqlite3` | একটি ফাইল, in-place migration, online backup; বাইরের সার্ভিস লাগে না |
| রেফারেন্স ক্লায়েন্ট | **Plain TypeScript + Vite 8**, কোনো framework নেই | ঐচ্ছিক UI যা মুছে ফেলা বা বদলানো যায়; self-hosted ফন্ট |
| টেস্ট | **Vitest 5** — ১০৭টি integration test | অস্থায়ী SQLite DB-র বিপরীতে আসল HTTP + WebSocket socket |
| Ops | **Docker / Compose**, backup · restore · load-test স্ক্রিপ্ট | একটি container, ডিফল্টে loopback bind, non-root |
| Tooling | dev/স্ক্রিপ্টের জন্য `tsx`, GitHub Actions CI, Dependabot, CodeQL | প্রতিটি PR-এ typecheck + test + build |

Redis নেই, message broker নেই, accounts সার্ভিস নেই, analytics নেই। যেখানে Node চলে, সেখানে BAL-Chat চলে।

---

<a id="architecture"></a>
## আর্কিটেকচার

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

- **একটি প্রসেসই সবকিছুর মালিক।** লাইভ চ্যাট, অপেক্ষমাণ queue, reconnect timer, rate-limit counter এবং bot challenge মেমোরিতে থাকে। SQLite স্থায়ী state ধরে রাখে।
- **ইচ্ছাকৃতভাবে single-node।** একই ডেটাবেস ফাইলের বিপরীতে দুটি সার্ভার প্রসেস চালাবেন না। সার্ভার `<db>.server.lock`-এ একটি exclusive SQLite lock ধরে রাখে এবং দ্বিতীয় মালিককে প্রত্যাখ্যান করে। সীমাবদ্ধতা ও ধাপে ধাপে scale-out পরিকল্পনার জন্য [docs/scaling.md](docs/scaling.md) দেখুন।

---

## সার্ভারে কী কী আছে

| ক্ষেত্র | যা পাবেন | প্রধান ফাইল |
| --- | --- | --- |
| Matching | সবচেয়ে পুরোনো আগে — ন্যায্য matcher; একই seat, blocked জুটি, এবং কেউ নতুন অপেক্ষায় থাকলে সাম্প্রতিক পার্টনার বাদ দেয়; scan ও queue সীমা; অ্যাডমিন queue pause | `src/chat-service.ts` |
| চ্যাটের জীবনচক্র | Typing signal, leave, সার্ভার sequence number, history replay সহ reconnect grace, socket takeover | `src/chat-service.ts` |
| ডেলিভারি | `clientMsgId` retry, idempotent ack, blocked-message replay, একটি SQLite transaction-এ batched write queue | `src/chat-service.ts`, `src/store.ts` |
| Seat ও পরিচয় | ব্রাউজার seat, backup code, অন্য ডিভাইস থেকে sign out, বন্ধু, অনুরোধ, প্রাইভেট invite, undo remove | `src/chat-service.ts`, `src/store.ts` |
| সেফটি | ৩-স্তরের moderation (ইংরেজি, Banglish, বাংলা), স্ট্রাইক, ধাপে ধাপে pause, appeal, report, seat block, auto-pause | `src/moderation.ts`, `src/chat-service.ts` |
| Edge ও অপব্যবহার নিয়ন্ত্রণ | প্রতি seat/IP/socket-এ adaptive token bucket, per-IP connection ও নতুন-session সীমা, HTTP bucket, ১৬ KiB frame সীমা, origin check, security header, timeout, heartbeat | `src/app.ts`, `src/rate-limit.ts` |
| Bot check | মেমোরি-মিশ্রিত proof of work, সার্ভার ও ব্রাউজার উভয়ে শেয়ার্ড; বারবার ভুল উত্তরে বাড়তি খরচ | `src/pow.ts`, `src/bot-check.ts` |
| অপারেশন | `/admin` পেজ + API, live settings, audit log, দৈনিক metrics, event-loop lag ও memory, backup/restore, load test, soak test, server lock | `src/app.ts`, `src/admin-pages.ts`, `scripts/` |
| স্টোরেজ | SQLite WAL schema, in-place migration, retention cleanup | `src/store.ts` |
| অতিরিক্ত | রেফারেন্স ওয়েব ক্লায়েন্ট (ইংরেজি + বাংলা, PWA manifest), `/safety` ও `/safety/privacy` পেজ, Docker | `web/`, `src/safety-pages.ts` |

---

<a id="quick-start"></a>
## দ্রুত শুরু

**Node.js 22 বা তার নতুন সংস্করণ** লাগবে।

### Docker (প্রস্তাবিত)

```bash
docker compose up --build -d
# open http://127.0.0.1:3000
```

Compose-এর পোর্ট শুধু loopback-এ bind হয় এবং ডেটা `bal-chat-data` volume-এ থাকে। ৩০০০ পোর্ট ব্যস্ত থাকলে `BAL_CHAT_PORT=3080` সেট করুন, হোস্ট ঠিকানা বদলাতে `BAL_CHAT_BIND`, আর `/admin` চালু করতে `ADMIN_TOKEN` সেট করুন।

Compose ছাড়া:

```bash
docker build -t bal-chat:local .
docker run -d --name bal-chat -p 127.0.0.1:3000:3000 -v bal-chat-data:/app/data bal-chat:local
```

### লোকালি

```bash
npm install
npm run build
npm start
```

[http://127.0.0.1:3000](http://127.0.0.1:3000) খুলুন। একই কম্পিউটারে চ্যাট চেষ্টা করতে দুটি ব্রাউজার প্রোফাইল, অথবা একটি সাধারণ ও একটি প্রাইভেট উইন্ডো ব্যবহার করুন — প্রতিটি ট্যাব নিজের session পায়।

### ডেভেলপমেন্ট

```bash
npm run dev # web page on :5173, server on :3000 with hot reload
```

সেটিংস বদলাতে `.env.example` কপি করে `.env` বানান; সার্ভার `dotenv` দিয়ে `.env` লোড করে।

---

## সার্ভার কীভাবে কাজ করে

### Message pipeline

কিছু সংরক্ষণ বা ফরওয়ার্ড হওয়ার আগে প্রতিটি WebSocket frame একই ধাপগুলো পার হয়:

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

একটি প্রার্থী জুটি বাদ পড়ে যখন দুটি session একই seat শেয়ার করে, যখন কোনো একটি seat অপরটিকে block করেছে, অথবা — শুধু Pass 0-তে — যখন দুটি seat `RECENT_PARTNER_WINDOW_MS`-এর মধ্যে একই চ্যাটে ছিল। Pass 1 সাম্প্রতিক পার্টনারকে অনুমতি দেয়, যাতে queue কখনও আটকে না যায়।

### Session, match ও message flow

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

- একটি live session-এর জন্য দ্বিতীয় socket এলে সেটি দায়িত্ব নিয়ে নেয়; পুরোনো socket `4001` কোডে বন্ধ হয়।
- পার্টনার দূরে থাকাকালীন পাঠানো মেসেজ সংরক্ষিত হয় এবং resume-এর সময় replay হয়; প্রেরক `delivered: false` সহ `ack` পায়।
- Reconnect একটি চলমান প্রসেসের ভেতরেই কাজ করে। রিস্টার্টের পর খোলা চ্যাটগুলো `server_restart` হিসেবে চিহ্নিত হয় এবং ক্লায়েন্টরা idle থেকে শুরু করে।

### Duplicate-safe retry

- প্রতিটি আউটগোয়িং মেসেজে একটি `clientMsgId` থাকে (৮–৬৪ অক্ষর, `A-Z a-z 0-9 _ -`)।
- সার্ভার চ্যাটের অবস্থা ও rate limit-এর **আগেই** `(sender session, clientMsgId)` পরীক্ষা করে।
- প্রথমবার: সংরক্ষণ করে, `duplicate: false` সহ `ack` ফেরত দেয়, একবারই ফরওয়ার্ড করে।
- Retry: মূল `messageId`, `seq` ও `createdAt` সহ `duplicate: true` ফেরত দেয়; নতুন কিছু সংরক্ষণ বা ফরওয়ার্ড হয় না।
- Block হওয়া মেসেজ তার `clientMsgId` ধরে রাখে; retry করলে নতুন স্ট্রাইক ছাড়াই একই নোটিশ আবার দেখানো হয়।
- `(sender_session, client_msg_id)`-এর ওপর একটি unique SQLite key দিয়ে এটি সমর্থিত।

### Durable write queue

- মেসেজগুলো একটি bounded array-তে (`WRITE_QUEUE_LIMIT`) অপেক্ষা করে। queue ভরে গেলে সাথে সাথে flush হয়; নইলে একটি `setImmediate` callback পুরো batch একটি SQLite transaction-এ commit করে, তারপর ack ও পার্টনারকে ডেলিভারি পাঠায়।
- batch ব্যর্থ হলে `server_busy` ফেরত যায়, যাতে প্রেরক একই `clientMsgId` দিয়ে আবার চেষ্টা করতে পারে।
- শাটডাউনের সময় `preClose` আগে socket বন্ধ করে, তারপর `service.shutdown()` queue-র মেসেজগুলো SQLite-এ লিখে দেয়; সেই মেসেজগুলো ack বা live ডেলিভারি পায় না।

### Adaptive rate limit

প্রতিটি seat, IP ও socket-এর একটি token bucket আছে। কোনো burst-এ bucket খালি পেলে **heat** বাড়ে; প্রতিটি heat ধাপে bucket-এর ধারণক্ষমতা ও refill গতি দুটোই অর্ধেক হয়, সর্বোচ্চ ছয় ধাপ পর্যন্ত। শান্ত key-গুলো `max(30 s, 4 × window)` পরে ঠান্ডা হয়।

```mermaid
xychart-beta
  title "Message bucket capacity by heat step"
  x-axis ["heat 0", "1", "2", "3", "4", "5", "6"]
  y-axis "Capacity (% of configured max)" 0 --> 100
  bar [100, 50, 25, 12.5, 6.25, 3.1, 1.6]
```

- Seat bucket: প্রতি `RATE_LIMIT_WINDOW_MS`-এ `RATE_LIMIT_MAX`; একই seat-এর ট্যাবগুলো এটি ভাগ করে। অ্যাডমিনের live `rate_limit_*` মান পরের মেসেজ থেকেই কার্যকর হয়।
- Socket bucket: JSON parse করার আগে raw frame সীমা (`300` burst, `0.15`/ms refill)।
- IP bucket: WebSocket upgrade, HTTP `/api/*` ও `/admin*` (প্রতি ১০ সেকেন্ডে `120`), এবং প্রতি window-তে নতুন session।

### Bot check

একটি নতুন session তৈরি হওয়ার আগে সার্ভার তাকে একটি মেমোরি-মিশ্রিত proof of work সমাধান করতে বলে:

```
seed   = sha256(challenge + ":" + pow)
table  = mixPowTable(seed)          # 256 words, xorshift32, two data-dependent mix passes
digest = sha256(table)              # hex must start with BOT_CHECK_DIFFICULTY zeros
```

- ডিফল্ট difficulty `2`; `0` দিলে check বন্ধ। `src/pow.ts` সার্ভার ও ব্রাউজার শেয়ার করে, আর `src/bot-check.ts` Node ক্লায়েন্টের জন্য `solveBotCheck` এক্সপোর্ট করে।
- একই IP থেকে ভুল উত্তর বেশি খরচ করায়: পাঁচ মিনিটের মধ্যে প্রতি দুটি ব্যর্থতায় সেই IP-র challenge difficulty এক করে বাড়ে, সর্বোচ্চ `+3` পর্যন্ত।
- একটি বৈধ saved session token challenge এড়িয়ে যায়।

---

<a id="websocket-protocol"></a>
## WebSocket প্রোটোকল

**Endpoint:** `ws://<host>/ws` (TLS-এর পেছনে `wss://`)। প্রতিটি frame একটি JSON অবজেক্ট, যার একটি `type` থাকে। Frame অবশ্যই বৈধ JSON, টেক্সট এবং **১৬ KiB-এর বেশি নয়**। `hello` অবশ্যই প্রথম frame হতে হবে।

### Client → server

| Type | ফিল্ড | প্রভাব |
| --- | --- | --- |
| `hello` | `token?`, `seatToken?`, `pow?` | Session শুরু বা পুনরায় চালু করে। অচেনা token নতুন session শুরু করে; অচেনা `seatToken` নতুন seat শুরু করে। নতুন session প্রথমে `challenge` পায়, তারপর `pow` সহ আবার `hello` পাঠাতে হয়। |
| `find` | — | অপেক্ষমাণ queue-তে যোগ দেয়। চ্যাটে থাকলে `already_in_chat` এরর দেয়। |
| `cancel_find` | — | অপেক্ষমাণ queue ছেড়ে দেয়। |
| `send` | `clientMsgId`, `text` | একটি মেসেজ সংরক্ষণ ও প্রেরণ করে। |
| `typing` | `on` | পার্টনারকে typing অবস্থা পাঠায়। |
| `leave` | — | বর্তমান চ্যাট দুজনের জন্যই শেষ করে। |
| `block` | `chatId` | চ্যাট শেষ করে এবং পার্টনারের সাথে matching বন্ধ করে। `chatId` অবশ্যই ক্লায়েন্ট যে চ্যাট দেখাচ্ছে তার সাথে মিলতে হবে। |
| `report` | `chatId`, `category`, `note?`, `includeSnapshot?` | রিপোর্ট সংরক্ষণ করে, চ্যাট শেষ করে এবং জুটিকে block করে। `category`: `harassment`, `sexual`, `threats`, `spam`, `other`। `note`: সর্বোচ্চ ৫০০ অক্ষর। শেষ ১০টি মেসেজ রিপোর্টে যুক্ত করতে `includeSnapshot: true` পাঠান; `REPORT_SNAPSHOT_ENABLED` চালু থাকলে তবেই সার্ভার সেগুলো যুক্ত করে। |
| `appeal` | `text` | বর্তমান pause-এর বিরুদ্ধে একটি appeal পাঠায় (১–৫০০ অক্ষর)। |
| `backup_code_create` | — | এই seat-এর জন্য নতুন backup code বানায়; পুরোনো code আর কাজ করে না। |
| `backup_redeem` | `code` | এই session-কে code-এর মালিক seat-এ সরিয়ে নেয়। পাঁচবার ভুল হলে এক মিনিটের জন্য চেষ্টা বন্ধ। |
| `friend_request` | `chatId` | পার্টনারকে বন্ধু হওয়ার অনুরোধ পাঠায়। পারস্পরিক অনুরোধ সাথে সাথে বন্ধুত্বে পরিণত হয়। |
| `friend_respond` | `seatId`, `accept` | সেই seat-এর অনুরোধ গ্রহণ বা প্রত্যাখ্যান করে। |
| `friend_remove` | `seatId` | বন্ধু সরায় বা অনুরোধ মুছে দেয়। ৬০ সেকেন্ড পর্যন্ত undo করা যায়। |
| `friend_restore` | `seatId` | সাম্প্রতিক সরানো undo করে। |
| `friend_invite` | `seatId` | অনলাইন বন্ধুকে প্রাইভেট চ্যাটে invite করে। |
| `friend_invite_respond` | `seatId`, `accept` | Invite গ্রহণ বা প্রত্যাখ্যান করে। গ্রহণ করলে দুজনের জন্য চ্যাট শুরু হয়। |
| `seat_logout_others` | — | এই seat-এর অন্য সব seat token সরায় এবং অন্য ডিভাইস ডিসকানেক্ট করে (close `4003`)। এই ডিভাইসের token থাকে। |
| `ping` | `t` | Liveness check; সার্ভার একই `t` সহ `pong` দেয়। |

### Server → client

| Type | ফিল্ড | অর্থ |
| --- | --- | --- |
| `challenge` | `challenge`, `difficulty` | নতুন session-এর জন্য proof of work সমাধান করুন, তারপর `pow` সহ আবার `hello` পাঠান। |
| `ready` | `protocol`, `token`, `sessionId`, `seatToken`, `activeChat`, `bannedUntil?` | `hello`-র উত্তর। reconnect-এর জন্য `token` এবং seat-এর জন্য `seatToken` রাখুন। |
| `online` | `count` | উপস্থিতি বদলের পর সংযুক্ত session সংখ্যা। |
| `resumed` | `chatId`, `partnerPresent`, `messages[]` | পুনরুদ্ধার হওয়া চ্যাট, সর্বোচ্চ ৫০০টি সংরক্ষিত মেসেজ সহ। |
| `searching` / `idle` | — | Queue অবস্থা বদলেছে। |
| `matched` | `chatId`, `role`, `partner` | চ্যাট শুরু হয়েছে; role হলো `a` ও `b`, পার্টনার লেবেল `Stranger`। |
| `message` | `message` | আসা মেসেজ: `id`, `seq`, `text`, `from: "them"`, `createdAt`। |
| `ack` | `clientMsgId`, `messageId`, `seq`, `createdAt`, `duplicate`, `delivered` | মেসেজ সংরক্ষিত হয়েছে। Retry করলে প্রথমবারের id সহ `duplicate: true` ফেরত আসে। |
| `typing` | `on` | পার্টনারের typing অবস্থা। |
| `partner_away` | `graceMs` | পার্টনারের সংযোগ বিচ্ছিন্ন; এই সময় পর্যন্ত seat ধরে রাখা হয়েছে। |
| `partner_back` | — | Grace সময়ের মধ্যে পার্টনার ফিরে এসেছে। |
| `partner_left` | `reason` | চ্যাট শেষ: `left` বা `timeout`। |
| `left` | `reason` | যে চলে গেছে তার প্রতি উত্তর: `you_left`, `blocked` বা `reported`। |
| `banned` | `until`, `reason`, `message` | Seat pause হয়েছে; চ্যাট শেষ হয় এবং ক্লায়েন্টের pause প্যানেল দেখানো উচিত। |
| `appeal_received` | — | Appeal সংরক্ষিত; বারবার পাঠালে একই উত্তর আসে। |
| `backup_code` | `code` | `backup_code_create`-এর উত্তর; একবারই দেখানো হয়, hash করে সংরক্ষিত থাকে। |
| `seat_restored` | `seatToken`, `bannedUntil?` | `backup_redeem`-এর উত্তর। নতুন token সংরক্ষণ করুন; pause চলাকালীন `bannedUntil` থাকে। |
| `friends` | `friends[]`, `incoming[]`, `outgoing[]`, `invites[]` | বর্তমান বন্ধু, অপেক্ষমাণ অনুরোধ ও আসা invite, অনলাইন অবস্থা সহ। |
| `invite_answered` | `seatId`, `label`, `accepted` | কোনো বন্ধু invite প্রত্যাখ্যান করেছে। গ্রহণ করলে বদলে `matched` যায়। |
| `seat_logout_done` | — | `seat_logout_others`-এর উত্তর। |
| `unbanned` | — | অ্যাডমিন এই seat-এর pause তুলে নিয়েছে। |
| `error` | `code`, `message`, `clientMsgId?` | অনুরোধ ব্যর্থ হয়েছে। |
| `pong` | `t` | `ping`-এর উত্তর। |

### Error code

`bad_json`, `bad_message`, `unknown_type`, `not_ready`, `already_hello`, `already_in_chat`, `not_in_chat`, `empty_message`, `message_too_long`, `rate_limited`, `blocked_content`, `banned`, `bad_appeal`, `not_banned`, `stale_chat`, `bad_code`, `friend_error`, `queue_paused`, `server_busy`।

### Close code

| কোড | অর্থ |
| --- | --- |
| `4001` | Session অন্য socket দখল করে নিয়েছে। পুরোনো ক্লায়েন্ট থেমে যাবে, auto-reconnect করবে না। |
| `4003` | অন্য ডিভাইস থেকে seat sign out করা হয়েছে। Reconnect করলে নতুন seat শুরু হবে। |
| `4029` | Rate limit (frame flood বা per-IP নতুন-session সীমা)। পরে আবার চেষ্টা করুন। |
| `1009` | Frame ১৬ KiB সীমা ছাড়িয়েছে। |
| `4008` | Slow consumer: socket-এর send buffer ১ MiB ছাড়িয়েছে, তাই সার্ভার সেটি বন্ধ করেছে। |

---

<a id="safety--moderation"></a>
## সেফটি ও Moderation

নিয়মগুলো সার্ভারে `src/moderation.ts`-এ চলে, মেসেজ সংরক্ষণের আগে। টেক্সট প্রথমে normalize করা হয়: full-width অক্ষর সাধারণ হয়, zero-width অক্ষর বাদ যায়, সাধারণ leet সংখ্যা অক্ষরে রূপান্তরিত হয়, এবং পুনরাবৃত্ত অক্ষর সংকুচিত হয়।

| স্তর | ধরন | ফলাফল |
| --- | --- | --- |
| 1 | যোগাযোগ ও স্প্যাম: ফোন নম্বর, ইমেইল, লিংক, সোশ্যাল হ্যান্ডেল | সংরক্ষিত হয় না। প্রেরক একটি নোটিশ দেখে। স্ট্রাইক নেই। |
| 2 | ইংরেজি, Banglish বা বাংলায় গালিগালাজ | সংরক্ষিত হয় না। একটি স্ট্রাইক ও সতর্কবার্তা। `STRIKE_LIMIT`-এ পৌঁছালে seat pause হয়। |
| 3 | হুমকি, যৌন সহিংসতা, আত্মহানিতে উৎসাহ | সংরক্ষিত হয় না। একটি স্ট্রাইক ও সাথে সাথে pause। |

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

- **Seat-ভিত্তিক।** স্ট্রাইক, pause ও block seat token-কে অনুসরণ করে, ট্যাবকে নয়। একটি pause সেই seat-এর সব live ট্যাবে প্রযোজ্য হয়, তাদের চ্যাট শেষ করে এবং queue থেকে সরিয়ে দেয়।
- **Auto-pause।** `AUTO_PAUSE_WINDOW_HOURS`-এর মধ্যে `AUTO_PAUSE_REPORTS` সংখ্যক ভিন্ন seat থেকে রিপোর্ট এলে seat pause হয় (ডিফল্ট ২৪ ঘণ্টায় ৩টি; `0` দিলে বন্ধ)। একই seat-এর ট্যাবগুলো একবারই গণনা হয়।
- **Appeal।** Pause হওয়া seat কানেক্ট করতে পারে এবং প্রতি pause-এ একটি `appeal` পাঠাতে পারে। অ্যাডমিন `/admin`-এ সেটি তুলে নেয় বা খারিজ করে; তুলে নিলে `unbanned` যায়।
- **Report।** `report` একটি transaction-এ চ্যাট id, session, seat id, category ও ছাঁটা নোট সংরক্ষণ করে, block যোগ করে এবং চ্যাট শেষ করে। রিপোর্ট ৩০ দিন থাকে।
- **Report snapshot।** ডিফল্টে বন্ধ। `REPORT_SNAPSHOT_ENABLED=true` হলে রিপোর্ট ফর্মে একটি চেকবক্স আসে। রিপোর্টার টিক দিলে সার্ভার শেষ ১০টি মেসেজ "reporter" ও "reported" লেবেলে রিপোর্টের সাথে রাখে। শুধু `/admin` সেগুলো পড়ে। রিপোর্ট ৩০ দিন থাকে; snapshot-এর লেখা ৭ দিন পর মুছে যায়।
- **কাস্টম শব্দ।** বিল্ট-ইন নিয়ম `src/moderation.ts`-এ থাকে। বাড়তি নিয়ম আসে স্টার্টআপে `MODERATION_WORDS_FILE` থেকে এবং admin পেজ থেকে (`moderation_words` setting হিসেবে সেভ হয়)। দুটোই বিল্ট-ইন নিয়মের সাথে যোগ হয় এবং পরের মেসেজ থেকেই কাজ করে। Admin পেজ শুধু সেভ করা তালিকা দেখায়; ফাইলের নিয়মও চালু থাকে।
- **Block।** `block` একটি session block ও একটি seat block লেখে। Matching ও প্রাইভেট invite দুটোই blocked জুটি প্রত্যাখ্যান করে; block/report জুটির মধ্যে অপেক্ষমাণ invite-ও মুছে দেয়।
- **সেফটি window।** চ্যাট শেষ হওয়ার পর পাঁচ মিনিট পর্যন্ত `report` ও `block` করা যায়। পুরোনো বা না-মেলা `chatId` `stale_chat` ফেরত দেয় এবং কিছুই বদলায় না।
- **Live settings।** `settings` সারি পরের মেসেজ বা অনুসন্ধানেই environment ডিফল্টকে ছাপিয়ে যায়, যেমন: `INSERT INTO settings (key, value) VALUES ('strike_limit', '2') ON CONFLICT(key) DO UPDATE SET value = excluded.value;`।

---

## Seat, বন্ধু ও Backup code

- **Session** — একটি ট্যাবের পরিচয়, যা `sessionStorage`-এ থাকে; এর token দিয়ে reconnect করা যায়।
- **Seat** — একটি দীর্ঘস্থায়ী ব্রাউজার পরিচয়, যা `localStorage`-এ থাকে; বন্ধু, অনুরোধ, backup code, স্ট্রাইক, pause ও block-এর মালিক। একই seat-এর ট্যাবগুলো এগুলো ভাগ করে।
- **Backup code** — চার গ্রুপে ১৬ অক্ষর (`XXXX-XXXX-XXXX-XXXX`), প্রতি seat-এ একটি সক্রিয় code, hash করে সংরক্ষিত। অন্য ডিভাইসে এটি ব্যবহার করলে সেই session ওই seat-এ সরে যায়। ট্যাব ইতিমধ্যে যে seat-এ আছে সেটি পুনরুদ্ধার করলে তার token অপরিবর্তিত থাকে।
- **অন্য ডিভাইস থেকে sign out** — অন্য seat token বাতিল করে, সেই session-গুলোর seat অ্যাক্সেস মুছে দেয় এবং তাদের live socket বন্ধ করে (`4003`); তারা নতুন seat-এ reconnect করে।
- **বন্ধু ও invite** — সক্রিয় চ্যাট থেকে বন্ধু যোগ করুন, অনুরোধ গ্রহণ বা প্রত্যাখ্যান করুন, অনলাইন অবস্থা দেখুন, undo সহ সরান, এবং অনলাইন বন্ধুকে প্রাইভেট চ্যাটে invite করুন। Invite যে ট্যাব পাঠিয়েছে তার সাথে বাঁধা এবং গ্রহণের সময় আবার block যাচাই করা হয়।

---

## Admin ও অপারেশন

`ADMIN_TOKEN` একটি লম্বা random মানে সেট করুন। মান খালি থাকলে `/admin`, তার assets এবং `/api/admin/*` `404` ফেরত দেয়। অ্যাডমিন পেজ token শুধু সেই ট্যাবের `sessionStorage`-এ রাখে।

| Endpoint | উদ্দেশ্য |
| --- | --- |
| `GET /api/admin/overview` | Live গণনা, event-loop lag, memory, সেভ করা কাস্টম শব্দতালিকা, বর্তমান settings, ৭ দিনের metrics, সর্বশেষ ৫০টি audit সারি |
| `GET /api/admin/reports` | সর্বশেষ রিপোর্ট (consent snapshot থাকলে তা সহ) |
| `GET /api/admin/appeals` | Pause-এর কারণ ও শেষ সময় সহ appeal |
| `POST /api/admin/appeals/:id` | `{"action":"lift"}` বা `{"action":"dismiss"}` |
| `POST /api/admin/settings` | নিচের যেকোনো live setting বদলান |

**Live settings:** `moderation_enabled`, `strike_limit` (1–20), `strike_window_hours` (1–720), `queue_paused`, `auto_pause_reports` (0–20), `auto_pause_window_hours` (1–168), `rate_limit_max` (1–1000), `rate_limit_window_ms` (1000–600000), `moderation_words` (JSON `{"severe":[],"abuse":[]}`)।

**শব্দতালিকা:** admin পেজ কাস্টম severe ও abuse তালিকা এডিট করে `moderation_words` হিসেবে `POST /api/admin/settings` দিয়ে লাইভ সেভ করে। `MODERATION_WORDS_FILE`-এর নিয়মও চালু থাকে।

**Audit ও metrics:** অ্যাডমিনের কাজ ও auto-pause `audit_log`-এ structured সারি লেখে। `daily_metrics`-এর দৈনিক counter-এর মধ্যে আছে `sessions`, `messages`, `blocked_messages`, `reports`, `appeals`, `bans`, `rate_limited`, `frame_floods`, `bot_check_failed` ও `write_batches`।

### Backup, restore ও load test

```bash
npm run backup # online SQLite backup to ./backups/bal-chat-<time>.db
npm run restore -- backups/<file>.db # stop the server first
npm run loadtest -- ws://127.0.0.1:3000/ws
npm run soak -- ws://127.0.0.1:3000/ws # নির্দিষ্ট সময় ধরে বারবার চ্যাট
```

- **Backup** SQLite online backup API ব্যবহার করে এবং সার্ভার চলাকালীনও নিরাপদ। দুটি স্ক্রিপ্টই `.env` লোড করে, আর স্পষ্ট environment মান অগ্রাধিকার পায়।
- **Restore** সার্ভার lock database ধরে রাখলে (`<db>.server.lock`) প্রত্যাখ্যান করে, বন্ধ হওয়া ডেটাবেসের checkpoint করে, পুরোনো `-wal`/`-shm` ফাইল থাকলে প্রত্যাখ্যান করে, কপিটি টার্গেটের পাশে stage করে, জায়গায় বসায় এবং আগের ডেটাবেস `<db>.before-restore` হিসেবে রেখে দেয়।
- **Load test** env: `PAIRS` (20), `MESSAGES` (10), `BOTH_SIDES=1`, `PRESSURE=1`, `QUIET_WAIT_MS=41000`, `TIMEOUT_MS`, `ADMIN_TOKEN`, `ADMIN_OVERVIEW_URL`। এটি throughput, p50/p95/p99/max latency, ক্লায়েন্ট event-loop lag এবং ঐচ্ছিক সার্ভার metrics, সার্ভার lag ও memory প্রিন্ট করে। `MESSAGES` ২৯০-এর নিচে রাখুন, যাতে frame সীমা ক্লায়েন্ট বন্ধ না করে। একটি মেশিন অনেক ব্যবহারকারী সেজে টেস্ট করলে টেস্ট সার্ভারে per-IP সীমা বাড়ান। `ADMIN_TOKEN` শুধু HTTPS-এ বা loopback ঠিকানায় পাঠানো হয়।
- **Soak test** env: `DURATION_MS` (60000), `PAIRS` (5), `MESSAGES` (5), `PAUSE_MS` (200), `SAMPLE_MS` (5000), `TIMEOUT_MS`, `ADMIN_TOKEN`। এটি পুরো সময় ধরে পূর্ণ চ্যাট বারবার চালায় এবং event-loop lag প্রিন্ট করে। `ADMIN_TOKEN` দিলে admin overview থেকে সার্ভারের memory নমুনা নেয়, তাই memory স্থির আছে কি না দেখা যায়। এই pause ক্লায়েন্টকে frame-flood সীমার নিচে রাখে। Load test-এর মতো সার্ভারের সীমা বাড়ান।

---

<a id="configuration"></a>
## কনফিগারেশন

সব সেটিংস environment variable থেকে আসে; অবৈধ মান থাকলে সার্ভার স্পষ্ট এরর দিয়ে স্টার্টআপেই থেমে যায়।

### নেটওয়ার্ক ও স্টোরেজ

| Variable | ডিফল্ট | অর্থ |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | সার্ভার যে ঠিকানায় bind হয়। Docker-এর ভেতরে `0.0.0.0` ব্যবহার করুন। |
| `PORT` | `3000` | HTTP পোর্ট। |
| `DB_PATH` | `./data/bal-chat.db` | SQLite ফাইল; দরকার হলে এর parent ফোল্ডার তৈরি হয়। |
| `PUBLIC_DIR` | `./web/dist` | সার্ভার যে build করা ওয়েব ক্লায়েন্ট serve করে। |
| `TRUST_PROXY` | `false` | `X-Forwarded-For` থেকে ক্লায়েন্ট IP পড়ে। শুধু নিজের proxy-র পেছনে `true` করুন। |
| `BAL_CHAT_PORT` | `3000` | শুধু Compose: container-এ map করা হোস্ট পোর্ট। |
| `BAL_CHAT_BIND` | `127.0.0.1` | শুধু Compose: প্রকাশিত পোর্টের হোস্ট ঠিকানা। |

### চ্যাট ও retention

| Variable | ডিফল্ট | অর্থ |
| --- | --- | --- |
| `RECONNECT_GRACE_MS` | `30000` | সংযোগ হারানো ব্যক্তির জন্য পার্টনার কতক্ষণ অপেক্ষা করবে (100–600000)। |
| `MESSAGE_MAX_LENGTH` | `500` | Unicode code point-এ মেসেজের সর্বোচ্চ দৈর্ঘ্য (1–5000)। |
| `RETENTION_HOURS` | `24` | শেষ হওয়া চ্যাট ও মেসেজ এত ঘণ্টা পরে মুছে যায় (1–2160)। |
| `REPORT_COOLDOWN_MS` | `5000` | রিপোর্টের পর সেই seat আবার খোঁজার আগে অপেক্ষার সময় (0–600000)। |
| `RECENT_PARTNER_WINDOW_MS` | `600000` | অন্য কেউ অপেক্ষায় থাকলে এই সময়ের মধ্যে একই দুটি seat আবার জুটি বাঁধা এড়ায় (0 = বন্ধ)। |
| `MAX_QUEUE_SIZE` | `2000` | অপেক্ষমাণ queue-র সীমা; অতিরিক্ত অনুসন্ধানকারী `server_busy` পায়। |
| `WRITE_QUEUE_LIMIT` | `500` | একটি ডেটাবেস batch-এর জন্য ধরে রাখা মেসেজ, এরপর জোর করে flush হয় (1–10000)। |

### Rate limit ও ট্রাফিক

| Variable | ডিফল্ট | অর্থ |
| --- | --- | --- |
| `RATE_LIMIT_WINDOW_MS` | `10000` | প্রতি seat-এর মেসেজ সীমার window (100–600000)। |
| `RATE_LIMIT_MAX` | `20` | প্রতি window-এ প্রতি seat-এর নতুন মেসেজ (1–10000)। ট্যাবগুলো এটি ভাগ করে; retry গণনা হয় না। |
| `PER_IP_MAX_CONNECTIONS` | `20` | প্রতি IP-তে সর্বোচ্চ খোলা WebSocket connection। |
| `PER_IP_RATE_MAX` | `60` | প্রতি window-এ প্রতি IP-র WebSocket upgrade চেষ্টা। |
| `PER_IP_RATE_WINDOW_MS` | `10000` | Upgrade চেষ্টার window (100–600000)। |
| `PER_IP_SESSION_LIMIT` | `30` | প্রতি window-এ প্রতি IP-র সর্বোচ্চ নতুন session; saved token গণনা হয় না। |
| `PER_IP_SESSION_WINDOW_MS` | `60000` | নতুন-session সীমার window (1000–3600000)। |

### সেফটি ও bot check

| Variable | ডিফল্ট | অর্থ |
| --- | --- | --- |
| `MODERATION_ENABLED` | `true` | সেফটি নিয়ম চালু বা বন্ধ করে। |
| `STRIKE_LIMIT` | `3` | Window-এর মধ্যে যত গালিগালাজ-স্ট্রাইকে seat pause হয় (1–20)। |
| `STRIKE_WINDOW_HOURS` | `24` | স্ট্রাইক গণনার window (1–720)। |
| `MODERATION_WORDS_FILE` | খালি | বাড়তি নিয়মের টেক্সট ফাইলের ঐচ্ছিক path: প্রতি লাইনে একটি, `severe: phrase` বা `abuse: phrase` (সাধারণ লাইন = abuse; `#` = মন্তব্য)। স্টার্টআপে একবার পড়া হয়। |
| `REPORT_SNAPSHOT_ENABLED` | `false` | রিপোর্টার চাইলে টিক দিয়ে শেষ ১০টি মেসেজ রিপোর্টে যুক্ত করতে পারে। Snapshot-এর লেখা ৭ দিন পর মুছে যায়। |
| `AUTO_PAUSE_REPORTS` | `3` | যত ভিন্ন seat-এর রিপোর্টে একটি seat pause হয় (0–20; 0 = বন্ধ)। |
| `AUTO_PAUSE_WINDOW_HOURS` | `24` | Auto-pause নিয়মের window (1–168)। |
| `BOT_CHECK_DIFFICULTY` | `2` | মেমোরি-মিশ্রিত উত্তরের শুরুর hex শূন্য সংখ্যা (0–6; 0 = বন্ধ)। |

### Admin ও logging

| Variable | ডিফল্ট | অর্থ |
| --- | --- | --- |
| `ADMIN_TOKEN` | খালি | `/admin` ও `/api/admin/*`-এর Bearer গোপন মান। খালি থাকলে দুটোই বন্ধ (404)। |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` বা `silent`। |

---

## ডেটা মডেল

SQLite WAL মোডে চলে। Token ও backup code SHA-256 hash হিসেবে সংরক্ষিত হয়; কাঁচা token কখনও ডিস্কে যায় না।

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

- `chats.a_seat` / `b_seat` চ্যাট শুরুর সময়ের seat-এর snapshot রাখে, ফলে block, report, auto-pause এবং recent-partner check আসলে যারা দেখা করেছিল তাদের সাথেই যুক্ত থাকে।
- পুরোনো ডেটাবেস স্টার্টআপে একটি transaction-এ in-place migrate হয়: আগে পুরোনো session-গুলোকে seat দেওয়া হয়, তারপর স্ট্রাইক, pause, report, চ্যাট seat, পুরোনো block ও invite session backfill হয়।
- **Retention:** শেষ হওয়া চ্যাট `RETENTION_HOURS` পরে মুছে যায় (স্টার্টআপে + প্রতি ঘণ্টায়); রিপোর্ট ৩০ দিন থাকে এবং report snapshot-এর লেখা ৭ দিন পর মুছে যায়; মেয়াদ শেষ হওয়া pause escalation window-কে সমর্থন করতে ৩০ দিন রাখা হয়। স্ট্রাইক সারির মেয়াদ শেষ হয় না, এবং cleanup এমন session/seat রেখে দেয় যেগুলো কোনো স্ট্রাইক বা অবশিষ্ট চ্যাটের সাথে যুক্ত, তাই স্ট্রাইকসহ seat চ্যাট window-র চেয়ে বেশি সময় টিকতে পারে। Cleanup কখনও live socket আছে এমন session মুছে না। এটি ছোট batch-এ মুছে প্রতিটি batch-এর মাঝে সুযোগ দেয়, তাই বড় cleanup live socket-গুলোকে আটকে রাখে না।

---

<a id="deploy--scale"></a>
## ডিপ্লয় ও Scale

কোনো hosted demo বা deploy button নেই। আপনি নিজে চালাবেন। ধাপে ধাপে নির্দেশনা [docs/deploying.md](docs/deploying.md)-এ আছে: Docker ও Node-এর ধাপ, TLS reverse proxy, deployer checklist, সস্তা হোস্টিং, CGNAT টিউনিং, আর সাইটকে নিজের মতো বানানোর উপায়।

- **একক মেশিন:** একটি container, একটি SQLite volume। পাবলিক ব্যবহারের জন্য সামনে TLS reverse proxy রাখুন, আর `TRUST_PROXY=true` শুধু তখনই দিন যখন সেই proxy `X-Forwarded-For` ওভাররাইট করে।
- **Startup warning:** লগ ছোট `ADMIN_TOKEN`, পাবলিক `HOST` bind, আর পাবলিক bind-এ `TRUST_PROXY=true` নিয়ে সতর্ক করে। সার্ভার তবু চালু হয়।
- **Locking:** সার্ভার তার পুরো জীবনকাল `<db>.server.lock`-কে একটি SQLite exclusive lock হিসেবে ধরে রাখে; প্রসেস মরে গেলে OS সেটি ছেড়ে দেয়, ফলে রিস্টার্টে কখনও পুরোনো PID lock-এর সমস্যা হয় না, আর সার্ভার চলাকালীন restore প্রত্যাখ্যান হয়।
- **সীমা:** একটি প্রসেস লাইভ চ্যাট, queue, timer ও in-memory counter-এর মালিক। একই ডেটাবেস ফাইলের বিপরীতে দুটি প্রসেস বা replica চালু করবেন না। পূর্ণ সীমা তালিকা ও multi-node পরিকল্পনার জন্য [docs/scaling.md](docs/scaling.md) দেখুন।

### ফিচার চালু ও বন্ধ

| ফিচার | সুইচ | ডিফল্ট |
| --- | --- | --- |
| Admin পেজ ও API | `ADMIN_TOKEN` | খালি (বন্ধ) |
| Moderation নিয়ম | `MODERATION_ENABLED` | `true` |
| রিপোর্ট থেকে auto-pause | `AUTO_PAUSE_REPORTS` | `3` (`0` = বন্ধ) |
| Bot check | `BOT_CHECK_DIFFICULTY` | `2` (`0` = বন্ধ) |
| Report snapshot | `REPORT_SNAPSHOT_ENABLED` | `false` |
| সাম্প্রতিক পার্টনার এড়ানো | `RECENT_PARTNER_WINDOW_MS` | `600000` (`0` = বন্ধ) |
| বাড়তি moderation শব্দ | `MODERATION_WORDS_FILE` | খালি (বন্ধ) |
| Reverse proxy বিশ্বাস | `TRUST_PROXY` | `false` |
| নিজের ক্লায়েন্ট | `PUBLIC_DIR` | `./web/dist` |

---

<a id="reuse-it"></a>
## নিজের কাজে লাগান

### নিজের ক্লায়েন্ট বানান

সার্ভার হলো `/ws`-এর ওপর শুধু JSON। একটি ন্যূনতম Node ক্লায়েন্ট:

```ts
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

বিশ্বস্ত অভ্যন্তরীণ ক্লায়েন্টের জন্য `BOT_CHECK_DIFFICULTY=0` দিয়ে challenge এড়িয়ে যেতে পারেন। বাকি সবকিছু — প্রোটোকল টেবিল, error code ও close code — উপরে আছে।

### নিজের ক্লায়েন্ট ডিজাইন করুন

বান্ডেল করা পেজ একটি বাস্তবায়ন। [DESIGN.md](DESIGN.md) একটি পুনর্ব্যবহারযোগ্য ডিজাইন গাইড: ব্র্যান্ড worksheet, রঙের ভূমিকা, টাইপের নিয়ম, প্রতিটি protocol state-এর স্ক্রিন, accessibility নিয়ম, লেখার নিয়ম আর রিভিউ checklist। সেফটি ও স্পষ্টতা না হারিয়ে আলাদা দেখতে এটি অনুসরণ করুন। ইংরেজি ও বাংলা লেখা `web/src/i18n.ts`-এ আছে; নতুন ভাষা যোগ করতে পারবেন।

### সার্ভার কাস্টমাইজ করুন

| যা বদলাতে চান | যা সম্পাদনা করবেন |
| --- | --- |
| সেফটি নিয়ম, শব্দ, যোগাযোগের pattern | `src/moderation.ts` (এগুলো নিজের লেখা রাখুন), `MODERATION_WORDS_FILE`, এবং `/admin`-এর কাস্টম তালিকা |
| Matching নীতি বা সীমা | `src/chat-service.ts`, `src/config.ts`, `.env.example` |
| স্টোরেজ ব্যাকএন্ড | `src/store.ts` (SQLite store হলো রেফারেন্স ইমপ্লিমেন্টেশন) |
| প্রোটোকল মেসেজ | `src/protocol.ts` এবং `src/chat-service.ts`-এর মিলিয়ে থাকা handler |
| ব্র্যান্ড / UI | `web/index.html`, `web/src/main.ts`, `web/src/styles.css`, `web/src/i18n.ts`, `package.json`, আর [DESIGN.md](DESIGN.md) |

উত্তরাধিকারসূত্রে পাওয়া কোডের জন্য [LICENSE](LICENSE)-এর MIT নোটিশ রাখুন এবং নিজের পরিবর্তনের জন্য নিজের একটি লাইন যোগ করুন।

---

<a id="tests--checks"></a>
## টেস্ট ও চেক

```bash
npm run typecheck # server, tests, and web type check
npm test # 111 tests against a real HTTP + WebSocket server and temp SQLite
npm run build # compiles the server and builds the reference page into web/dist
```

টেস্টগুলো আসল socket ও একটি অস্থায়ী ডেটাবেস ব্যবহার করে; chat service-কে mock করা হয় না।

Seeded simulation একটি নির্দিষ্ট seed সেট ব্যবহার করে। একটি seed আবার চালাতে `SIM_SEED=7 npx vitest run tests/simulation.test.ts` চালান।

<details>
<summary>টেস্ট ফাইল (২১টি ফাইল, ১১১টি টেস্ট)</summary>

| ফাইল | যা covered |
| --- | --- |
| `tests/matching.test.ts` | জুটি বাঁধা, role, নিজের সাথে match না হওয়া, cancel, অপেক্ষার সময় disconnect, leave করে আবার খোঁজা |
| `tests/protocol.test.ts` | ভুল JSON, প্রথমে hello, দ্বিতীয় hello, অচেনা type, ping/pong, টেক্সট/id যাচাই, rate limit |
| `tests/reconnect.test.ts` | Resume ও replay, partner away/back, grace timeout, socket takeover |
| `tests/duplicate-retry.test.ts` | Reconnect-এর আগে/পরে retry, পার্টনার দূরে থাকাকালীন retry, pipelined send + leave |
| `tests/moderation.test.ts` | যোগাযোগ block, সতর্কতা ও pause, বাংলা/Banglish নিয়ম, live settings, appeal, report, block, stale chat, multi-tab pause |
| `tests/retention.test.ts` | রিপোর্ট retention, pause ইতিহাস retention, live session cleanup থেকে বাদ |
| `tests/app.test.ts` | Health, public config, security header, সেফটি পেজ, origin check, shutdown, session eviction |
| `tests/friends.test.ts` | Seat, backup code, lockout, অনুরোধ, অনলাইন অবস্থা, undo, blocked invite, প্রাইভেট চ্যাট, seat logout |
| `tests/admin.test.ts` | টোকেন ছাড়া অ্যাডমিন বন্ধ, auth, live গণনা, report, appeal, settings যাচাই |
| `tests/limits.test.ts` | Per-IP connection সীমা ও মুক্তি, নতুন-session সীমা, close code 4029, saved token resume |
| `tests/ops.test.ts` | Queue pause/resume, auto-pause, live গতি নিয়ন্ত্রণ, audit log, settings যাচাই |
| `tests/hardening.test.ts` | Bot check ও ভুল উত্তর, difficulty 0, metrics, backup, একযোগে চ্যাট |
| `tests/reliability.test.ts` | Seat auto-pause, adaptive bucket, shared seat bucket, cooldown, queue সীমা, write queue, bot-check খরচ, eviction জুড়ে lock |
| `tests/migrations.test.ts` | পুরোনো ডেটাবেসে স্ট্রাইক, pause, report, চ্যাট seat ও block backfill-এর আগে seat বসে |
| `tests/lock.test.ts` | একক-মালিক ডেটাবেস lock, মালিক বদলেও স্থির lock ফাইল, ডেটাবেস নয় এমন lock প্রত্যাখ্যান |
| `tests/simulation.test.ts` | Fake clock-এ seeded simulation: নিজের সাথে match নয়, blocked seat-এর সাথে match নয়, এক session দুই chat-এ নয়, retry-তে duplicate নয়, sequence gap নয়, একই seed হুবহু replay |
| `tests/log-redaction.test.ts` | লগে admin token, session বা seat token, backup code, message body বা report note থাকে না |
| `tests/crash-safety.test.ts` | Server hard-kill, ডেটাবেস integrity, restart-এ খোলা chat বন্ধ হয়, saved session ও retry কাজ করে |
| `tests/operability.test.ts` | Slow-consumer close, অ্যাডমিনে event-loop lag ও memory, সীমিত batch-এ cleanup |
| `tests/safety-decisions.test.ts` | Report snapshot consent ও ডিফল্ট-বন্ধ, ৭ দিনে snapshot cleanup, শব্দতালিকা ফাইল, admin-এ লাইভ শব্দ এডিট |
| `tests/startup-warnings.test.ts` | ছোট admin token, public bind, public `TRUST_PROXY`-এ startup warning, আর warning লেখায় কোনো secret নেই |

</details>

---

## প্রজেক্টের কাঠামো

<details>
<summary>রিপোজিটরির কাঠামো</summary>

```text
bal-chat/
├─ src/
│  ├─ app.ts                 Fastify route, static ফাইল, /ws upgrade, header, admin API
│  ├─ chat-service.ts        Session, matching, চ্যাট, reconnect, retry, সীমা, write queue
│  ├─ config.ts              Environment parse ও যাচাই
│  ├─ moderation.ts          সেফটি নিয়ম ও টেক্সট normalization
│  ├─ protocol.ts            Shared message type ও parser
│  ├─ rate-limit.ts          Adaptive token bucket
│  ├─ loop-lag.ts            Event-loop delay monitor
│  ├─ bot-check.ts           Proof-of-work check-এর সার্ভার অংশ
│  ├─ pow.ts                 ব্রাউজারের সাথে শেয়ার্ড মেমোরি-মিশ্রিত proof of work
│  ├─ safety-pages.ts        /safety ও /safety/privacy পেজ
│  ├─ admin-pages.ts         /admin পেজের HTML, CSS, script
│  ├─ store.ts               SQLite schema, migration, query
│  └─ server/
│     ├─ lock.ts             Exclusive SQLite server lock
│     └─ main.ts             Entry point, listen, cleanup timer, shutdown
├─ scripts/
│  ├─ backup.ts              Online SQLite backup
│  ├─ restore.ts             যাচাই করা, lock-সুরক্ষিত restore
│  ├─ loadtest.ts            জোড়া চ্যাটের load test
│  └─ soak.ts                নির্দিষ্ট সময়ের বারবার চ্যাট
├─ tests/                    Vitest integration test ও helper
├─ web/                      ঐচ্ছিক রেফারেন্স ক্লায়েন্ট (Vite, ইংরেজি + বাংলা, ইনস্টলযোগ্য)
├─ docs/
│  ├─ images/                README স্ক্রিনশট ও mascot.svg (Balu)
│  ├─ deploying.md           Self-hosting, CGNAT টিউনিং, checklist, ফিচার সুইচ
│  └─ scaling.md             Single-node সীমা ও multi-node পরিকল্পনা
├─ Dockerfile, docker-compose.yml, .env.example
├─ CHANGELOG.md, DESIGN.md, CONTRIBUTING.md, CODE_OF_CONDUCT.md, SECURITY.md, LICENSE
└─ README.md
```

</details>

---

## অবস্থা ও রোডম্যাপ

ফেজ ০–৫ merge হয়েছে এবং টেস্ট দ্বারা covered: ভিত্তি, মূল random চ্যাট, সেফটি টুল, আরামদায়ক ফিচার (বন্ধু, invite, backup code), অপারেশন (admin, audit, metrics, backup/restore), এবং hardening (bot check, adaptive rate limit, load test)। সংস্করণ 0.2.0-এ যোগ হয়েছে টেস্ট harness ও simulation, operability hardening, সেফটি সিদ্ধান্ত (consent snapshot ও কাস্টম শব্দতালিকা), hosted demo ছাড়া adoption pack, আর বাংলা-সহ রেফারেন্স ক্লায়েন্ট ও পুনর্ব্যবহারযোগ্য ডিজাইন গাইড। দেখুন [CHANGELOG.md](CHANGELOG.md)।

ডিজাইন অনুযায়ী জানা সীমাবদ্ধতা: শুধু single-node (একটি প্রসেস, একটি SQLite ফাইল), শুধু টেক্সট, কোনো অ্যাকাউন্ট বা প্রোফাইল নেই। কোনো ডিপ্লয়মেন্ট এক বাক্সে না কুলালে multi-node-এর ধাপে ধাপে পথ — shared state, Postgres, message bus, leader-only job — [docs/scaling.md](docs/scaling.md)-এ লেখা আছে।

---

<a id="contributing--security"></a>
## অবদান ও নিরাপত্তা

Issue ও pull request স্বাগত। [CONTRIBUTING.md](CONTRIBUTING.md) পড়ুন এবং [Code of Conduct](CODE_OF_CONDUCT.md) মেনে চলুন। PR-এ typecheck, test, build, CodeQL ও review bot চলে; merge-এর আগে প্রতিটি review মন্তব্যের উত্তর দিন এবং thread resolve করুন।

নিরাপত্তা সমস্যা পাবলিক issue-তে জানাবেন না — [SECURITY.md](SECURITY.md) অনুসরণ করুন এবং GitHub-এর private vulnerability reporting ব্যবহার করুন।

## কৃতজ্ঞতা

- UI-র দিকনির্দেশনা প্রভাবিত হয়েছে [unslop](https://github.com/heydamir/unslop) (CC BY 4.0), [Impeccable](https://github.com/pbakaus/impeccable) (Apache-2.0) এবং [Superpowers](https://github.com/obra/superpowers) (MIT) দ্বারা। এগুলো থেকে কোনো সোর্স কোড কপি করা হয়নি।
- ফন্টগুলো Fraunces Variable ও Instrument Sans Variable-এর লোকাল woff2 ফাইল হিসেবে self-hosted (SIL Open Font License)। বাংলা লেখা ডিভাইসের বাংলা ফন্ট ব্যবহার করে।

## লাইসেন্স

[MIT](LICENSE) © 2026 BAL-Chat contributors।
