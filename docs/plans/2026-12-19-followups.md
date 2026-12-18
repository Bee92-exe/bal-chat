# Follow-ups after Phase 3 (2026-12-19)

This note records the follow-up list from the Phase 3 review and what was done.

## 1. Pauses, strikes, and blocks follow the seat

- `strikes` and `bans` got a `seat_id` column. Old databases add the column on startup and fill it from the session's seat.
- Strike count, active pause, and pause history now query by `seat_id`. A new tab on the same seat keeps the pause and adds to the same strike count.
- New table `seat_blocks` holds seat-to-seat blocks. `blocks` stays for old rows. Matching checks both.
- A reconnect with a saved session token and no seat token keeps the session's seat.
- Cleanup keeps seats and sessions that still hold safety rows.

## 2. Private chat from the friends list

- Client: `friend_invite` and `friend_invite_respond`.
- Server: `friends` now carries `invites[]`; `invite_answered` tells the inviter that a friend declined. Accepting starts a chat with `matched` for both.
- Limits: only friends can invite, the friend must be online, and neither side may be in a chat or paused.
- Page: online friends get an **Invite** button. The idle screen shows an invite panel with **Join chat** and **Decline**.

## 3. Sign out other devices

- Client: `seat_logout_others`. Server: `seat_logout_done`.
- The server deletes every seat token for the seat except the hash of the token this socket used. Other devices lose the seat on their next connect. Their open sockets stay until they close or reload.
- Page: **Sign out other devices** in Settings.

## 4. Undo remove friend and new-request notice

- `friend_remove` records the removal for 60 seconds. `friend_restore` re-adds the friendship inside that window and fails with `friend_error` otherwise. Blocks still stop a restore.
- Page: removing a friend shows an **Undo** bar for 8 seconds.
- Page: a new incoming friend request shows a notice when the Friends panel is closed.

## 5. Admin page (Phase 4, part)

- `/admin` page with `/admin/admin.js` and `/admin/style.css`, no inline script or style.
- API: `GET /api/admin/overview`, `GET /api/admin/reports`, `GET /api/admin/appeals`, `POST /api/admin/appeals/:id`, `POST /api/admin/settings`.
- Auth: `Authorization: Bearer <ADMIN_TOKEN>`, compared in constant time. Empty `ADMIN_TOKEN` turns the API off with 404.
- Lifting an appeal ends the pause in SQLite and sends `unbanned` to the paused tab. The live socket also re-checks SQLite before refusing an action.
- Still open for Phase 4: queue pause, auto rules, speed controls, audit logs.

## 6. Per-IP limits (Phase 5, part)

- `PER_IP_MAX_CONNECTIONS`: cap on open WebSocket connections per IP. Extra upgrades get HTTP 429.
- `PER_IP_SESSION_LIMIT` and `PER_IP_SESSION_WINDOW_MS`: cap on new sessions per IP. Extra hellos get `rate_limited` and close code `4029`. A saved session token does not count as a new session.
- `TRUST_PROXY=true` reads the first `X-Forwarded-For` address. Off by default.
- Page: close code 4029 stops auto reconnect and shows a wait banner with **Try again**.
- Still open for Phase 5: bot checks, abuse metrics, load tests, backup and restore, multi-instance plan.

## 7. Fonts on safety and admin pages

- The two woff2 files from the font packages are copied to `web/public/fonts/` with stable names.
- `/safety/style.css` and `/admin/style.css` declare `@font-face` rules for `/fonts/fraunces-latin-wght-normal.woff2` and `/fonts/instrument-sans-latin-wght-normal.woff2`.

## 8. Docker on port 3080

- Rebuilt with `BAL_CHAT_PORT=3080 docker compose up -d --build` and checked `/api/health`.

## Tests

`tests/friends.test.ts` gained invite, decline, offline invite, undo, and seat logout tests.
`tests/moderation.test.ts` gained seat-wide pause, strike, and block tests.
New files: `tests/admin.test.ts`, `tests/limits.test.ts`.
