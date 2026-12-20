# Run, deploy, and adapt BAL-Chat

BAL-Chat is open source. There is no hosted service and no deploy button. You run it
yourself, and you can rename it, restyle it, and change its rules. Keep the MIT notice
in [LICENSE](../LICENSE) and add your own line for your changes.

## What you need

- One small machine: a VPS, a home server, or a computer on your desk.
- **Node.js 22 or newer**, or **Docker**.
- One SQLite file for data. No Redis, no message broker, no third-party service.
- An admin token only if you want the `/admin` page.

## Run it

### Docker Compose

```bash
docker compose up --build -d
# open http://127.0.0.1:3000
```

The Compose file binds the port to `127.0.0.1` and keeps data in the
`bal-chat-data` volume. Set `BAL_CHAT_PORT`, `BAL_CHAT_BIND`, `ADMIN_TOKEN`, and other
variables in `.env` or in your shell.

### Docker without Compose

```bash
docker build -t bal-chat:local .
docker run -d --name bal-chat -p 127.0.0.1:3000:3000 \
  -v bal-chat-data:/app/data bal-chat:local
```

To build images for more than one CPU type, use Buildx:

```bash
docker buildx build --platform linux/amd64,linux/arm64 -t your-registry/bal-chat:0.2.0 .
```

### Node directly

```bash
npm ci
npm run build
npm start
```

Copy `.env.example` to `.env` to change settings. To use your own client, build it
into `web/dist` or point `PUBLIC_DIR` at the folder that holds its files.

## Put it online

1. Keep the app on `127.0.0.1:3000` and put a TLS reverse proxy in front (Caddy,
   nginx, or similar). Open only ports 80 and 443 to the internet.
2. Set `TRUST_PROXY=true` only when that proxy overwrites `X-Forwarded-For`. If the
   app port is reachable directly, leave `TRUST_PROXY=false`.
3. Set a long random `ADMIN_TOKEN` (24 characters or more). Empty turns `/admin` off.
4. Check the proxy forwards WebSocket upgrades on `/ws`.
5. Start the server and read the log. Startup prints a warning for a short
   `ADMIN_TOKEN`, a public bind, or `TRUST_PROXY=true` on a public bind.

Nginx needs this inside the server block:

```nginx
location /ws {
  proxy_pass http://127.0.0.1:3000;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header X-Forwarded-For $remote_addr;
  proxy_read_timeout 120s;
}
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_set_header X-Forwarded-For $remote_addr;
}
```

`proxy_set_header X-Forwarded-For $remote_addr;` replaces any value the client sent.
Use that form, not `$proxy_add_x_forwarded_for`, when `TRUST_PROXY=true`.

## Choice of host

- **A small VPS** (512 MB to 1 GB RAM) is enough for a club, campus, or small
  community. One process and one database file fit well.
- **A home server** works through a tunnel or port forward. Use a TLS proxy and keep
  your network safe.
- **Do not use serverless platforms or several replicas** for the same database.
  Live chats, the queue, and rate limits live in one process. Two processes on one
  database file refuse to start because of the server lock.
- **Backups:** run `npm run backup` on a schedule and copy the file off the machine.
  Test `npm run restore -- backups/<file>.db` with the server stopped.

## Deployer checklist

- [ ] `ADMIN_TOKEN` is long, random, and kept out of git.
- [ ] TLS is on, port 3000 is not open to the internet.
- [ ] `TRUST_PROXY` matches the proxy setup.
- [ ] The proxy forwards `/ws` upgrades.
- [ ] `/api/health` answers and `/admin` is off or token-protected.
- [ ] A backup runs on a schedule and a restore was tested.
- [ ] `REPORT_SNAPSHOT_ENABLED`, `MODERATION_WORDS_FILE`, and other feature
      switches match your policy.
- [ ] Per-IP limits fit your users (see the next section).
- [ ] `npm run loadtest` and `npm run soak` ran on the target machine.

## CGNAT and shared IPs

Many ISPs, campuses, offices, and mobile networks put many users behind one public IP
address (CGNAT). BAL-Chat keys per-IP limits to the client IP, so those users share
one budget.

| Limit | Default | What a shared IP sees |
| --- | --- | --- |
| `PER_IP_MAX_CONNECTIONS` | `20` | More than 20 open tabs at once get refused |
| `PER_IP_SESSION_LIMIT` | `30` | More than 30 new tabs per minute get close code `4029` |
| `PER_IP_RATE_MAX` | `60` | More than 60 WebSocket upgrades per 10 s are refused |
| `HTTP` bucket | `120` per 10 s | Shared by `/api/*` and `/admin*` calls |

Tune in steps:

1. Start with the defaults. Watch `rate_limited` and `frame_floods` in the admin
   metrics and in user reports.
2. If a campus or ISP reports `Wait` on idle, raise `PER_IP_SESSION_LIMIT` and
   `PER_IP_MAX_CONNECTIONS` first (for example ×4). Keep `RATE_LIMIT_MAX` and the
   frame bucket as they are; those are per seat/socket and do not hit neighbors.
3. For large events, run `npm run loadtest` on the target machine and watch
   event-loop lag and memory while you raise the numbers.
4. Keep `BOT_CHECK_DIFFICULTY` at `2` or higher for public sites. It limits new
   sessions without blocking neighbors.
5. If one IP is abused, block it at the proxy or firewall; do not cut the limits for
   everyone.

## Feature switches

Turn parts on or off with environment variables (see `.env.example`):

| To turn off or change | Set |
| --- | --- |
| Admin page and API | Leave `ADMIN_TOKEN` empty |
| All moderation | `MODERATION_ENABLED=false` |
| Auto-pause from reports | `AUTO_PAUSE_REPORTS=0` |
| Bot check | `BOT_CHECK_DIFFICULTY=0` |
| Report snapshots | `REPORT_SNAPSHOT_ENABLED=false` (default) |
| Avoid recent partners | `RECENT_PARTNER_WINDOW_MS=0` |
| Custom word rules | `MODERATION_WORDS_FILE=path/to/words.txt` |
| Trust a reverse proxy | `TRUST_PROXY=true` only behind your own proxy |
| Use your own web client | Build it and set `PUBLIC_DIR` |
| Forwarded client IPs | Set `TRUST_PROXY=true` (see above) |

## Make it yours

- **Name and look:** `web/index.html`, `web/src/styles.css`, `web/src/main.ts`,
  `web/public/favicon.svg`, and the manifest. [DESIGN.md](../DESIGN.md) explains the
  visual system and how to design your own.
- **Words:** the English and Bangla UI strings live in `web/src/i18n.ts`.
- **Rules:** edit built-in rules in `src/moderation.ts` (keep them original), add a
  `MODERATION_WORDS_FILE`, or use the custom lists on `/admin`.
- **Client:** keep the bundled page, restyle it, or delete it and serve your own from
  `PUBLIC_DIR`. The server speaks JSON over `/ws`.
- **Limits and policy:** `src/config.ts`, `.env.example`, and `src/chat-service.ts`.
