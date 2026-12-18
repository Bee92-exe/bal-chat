# Phase 3 — Comfort features plan (2026-12-18)

Goal: make BAL-Chat comfortable to come back to, without adding accounts. Friends and a backup
code give a light identity; the rest stays on the user's device.

## Scope

- Seat: a long-lived browser identity stored in `localStorage`. Sessions stay per tab in
  `sessionStorage`. A seat holds friends and backup codes only.
- Backup code: 16 characters from an alphabet without I, O, 0, or 1, shown as `XXXX-XXXX-XXXX-XXXX`.
  Only one code is active per seat; a new code replaces the old one. The server keeps only a hash.
  Redeeming a code adds a new seat token for that seat, so both devices stay signed in to the seat.
  Five wrong tries lock tries for one minute.
- Friends: `Add friend` in the chat header sends a request to the partner's seat. If both people
  ask, they become friends at once. Friends see online state and can be removed. Requests and
  friendships live on the seat, so a new tab keeps them and a backup code carries them.
- Local chat saving: off by default. When on, sent and received messages of each chat are stored in
  `localStorage` (last 20 chats) and listed in Settings with a clear action. Nothing is uploaded.
- Sound and theme: Dusk theme plus system-follow, and an optional soft two-tone sound for new
  messages using the Web Audio API (no audio files).
- Browser notifications: opt-in toggle in Settings. Messages that arrive while the tab is hidden
  show a browser notification when permission is granted.
- Shareable safety pages: `/safety` and `/safety/privacy` served by the server from
  `src/safety-pages.ts` with one shared stylesheet at `/safety/style.css`. No inline styles or
  scripts, so the page CSP holds. Linked from the page footer.
- Schema: `seats`, `seat_tokens`, `backup_codes`, `friend_requests`, `friendships`; `sessions`
  gets a `seat_id` column, with an `ALTER TABLE` for older databases.
- Cleanup: seats idle past the retention window and unused by a session are deleted with their
  friends and codes.

## TDD steps

- [x] Add protocol messages for backup codes and friends.
- [x] Add store tables and queries, then chat service handlers.
- [x] Add `tests/friends.test.ts` for seats, codes, requests, online state, and remove.
- [x] Add safety page tests in `tests/app.test.ts`.
- [x] Add page dialogs, settings, local saving, sound, theme, notifications, and friend controls.
- [x] Check the paused seat UI, appeal form, settings dialog, backup code, dusk theme, and safety
      page in a browser against a local server.
- [x] Run typecheck, tests, build.

## Limits kept for later phases

- Pauses and blocks still follow the tab session, not the seat. Per-IP limits arrive in Phase 5.
- Backup code restore does not move the current chat, only the seat's friends and identity.
- Friends cannot start a private chat yet; they only show online state.
- Admin pages to read reports and review appeals arrive in Phase 4.
