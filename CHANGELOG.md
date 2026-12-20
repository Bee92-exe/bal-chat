# Changelog

All notable changes to BAL-Chat are listed here. The project follows
[Semantic Versioning](https://semver.org/).

## 0.2.0 — 2026-12-20

### Added

- Test harness: seeded fake-clock simulation, log redaction checks, crash-safety test,
  and small seams for the clock and random source.
- Operability: event-loop lag and memory in `/api/admin/overview` and the load test,
  chunked retention cleanup that yields between batches, slow-consumer close code
  `4008`, bounded in-memory maps, and a soak script (`npm run soak`).
- Safety choices: optional reporter-consent report snapshot (off by default, last 10
  messages, text cleared after 7 days), custom moderation word lists from
  `MODERATION_WORDS_FILE` and live edits on `/admin`.
- Adoption: startup warnings for a short `ADMIN_TOKEN`, a public bind, and
  `TRUST_PROXY=true` on a public bind; self-hosting guide in `docs/deploying.md`.
- Client: English and Bangla interface with a header language toggle, lighter font
  loading, installable web manifest, accessibility pass, and a reusable design guide
  in `DESIGN.md`.

### Changed

- The reference client loads only the Latin font files and uses system fonts for
  Bangla text.
- README and README.bn.md cover feature switches, self-hosting, and the new client.

## 0.1.0 — 2026-12-18

### Added

- Anonymous one-to-one random chat over a small JSON WebSocket protocol.
- Seats, friends, private invites, backup codes, and local chat saving.
- Server-side moderation in English, Banglish, and Bangla; strikes, stepped pauses,
  appeals, reports, and blocks.
- Admin page and API with live settings, audit log, daily metrics, and backup,
  restore, load-test, and soak scripts.
- Memory-mixed proof-of-work bot check, adaptive rate limits, edge limits, Docker and
  Compose files, and the plain TypeScript reference client.
