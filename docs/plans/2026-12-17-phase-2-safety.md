# Phase 2 — Safety plan (2026-12-17)

Goal: add original safety tools before any public exposure. No copied rules or text.

## Scope

- Server-side text rules in three tiers for English, Banglish, and Bangla:
  - Tier 1, contact: phone numbers, email, links, social handles. Blocked, no strike.
  - Tier 2, abuse: insults and profanity. Blocked, one strike.
  - Tier 3, severe: threats, sexual violence, encouraging self-harm. Blocked, one strike, immediate pause.
- Strikes and timed pauses: `STRIKE_LIMIT` strikes inside `STRIKE_WINDOW_HOURS` pauses the seat.
  Pause length steps up: 30 minutes, 24 hours, then 7 days.
- Appeals: a paused seat can send one short appeal per pause. A second send returns the same confirmation.
- Block: ends the chat and keeps the two sessions from matching again.
- Report: stores category and optional note, ends the chat, and blocks the reported session.
- Live settings: `settings` table keys `moderation_enabled`, `strike_limit`, `strike_window_hours` override the environment defaults without a restart.
- Page: Report dialog, two-step Block button, pause panel with time and appeal form, idle notice for report/block confirmation.
- WebSocket: reject browser upgrades whose `Origin` host does not match `Host`.

## TDD steps

- [x] Write `tests/moderation.test.ts` first and see it fail against the Phase 1 server.
- [x] Add `src/moderation.ts` and protocol messages `block`, `report`, `appeal`, `banned`, `appeal_received`.
- [x] Add store tables `strikes`, `bans`, `appeals`, `blocks`, `reports`, `settings`.
- [x] Add matching filter for blocked pairs and ban checks on `find` and `send`.
- [x] Add page controls and states.
- [x] Add origin check test in `tests/app.test.ts`.
- [x] Run typecheck, tests, build.

## Limits kept for later phases

- A new tab makes a new session, so a pause tied to a session can be left behind. Per-IP limits arrive in Phase 5.
- Admin screens to read reports and review appeals arrive in Phase 4. Until then, rows stay in SQLite and are handled by hand.
- Rules are simple word and pattern lists. They will miss some cases and can catch some harmless text. Reports cover the gap.
