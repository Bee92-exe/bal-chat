# Security policy

BAL-Chat is an anonymous chat service. People trust it with conversations they would not post in public, and there are no accounts, emails, or passwords to fall back on. Security reports are taken seriously and handled privately.

## Supported versions

| Version | Supported |
| --- | --- |
| `main` (0.1.x) | Yes |
| Older commits and forks | No |

Only the latest commit on `main` receives fixes. If you run an older fork, rebase or merge `main` to pick up a fix.

## Reporting a vulnerability

**Do not open a public issue, pull request, or discussion for a security problem.**

Use GitHub's private vulnerability reporting:

1. Open <https://github.com/Bee92-exe/bal-chat/security/advisories/new>
2. Describe the problem and how to reproduce it.
3. Submit. Only the maintainer can see the report until an advisory is published.

Please include:

- A short summary of the issue and why it matters.
- Steps to reproduce, or a small proof of concept (a script, a WebSocket frame sequence, a URL).
- The affected commit or version and how you ran it (local, dev server, Docker).
- What you think the impact is.
- A suggested fix, if you have one.

## In scope

The server and the web page in this repository. Examples of issues that matter here:

- Message parsing or WebSocket frame handling: crashes, bypasses, or resource exhaustion from a single connection.
- Rate-limit or frame-size-limit bypass.
- Moderation bypass: getting blocked contact details, abuse, or severe content stored or delivered.
- Session token problems: leakage, guessing, takeover, or replaying another person's session.
- XSS or HTML injection in the chat page.
- WebSocket origin check bypass, or other cross-site WebSocket hijacking.
- SQL injection or unsafe handling of SQLite data.
- Block, report, or pause bypass (for example, matching again with a session you blocked).
- Retention or data exposure: messages, reports, or appeals readable by someone who should not see them.
- Container or deployment defaults that expose the app beyond loopback or run it with unnecessary privileges.

## Out of scope

- Missing features the README already lists as deliberate non-goals or future work: end-to-end encryption, accounts and profiles, voice or video, group chat, multi-node sync.
- Reports about the app not being encrypted in transit when you deploy it without a TLS reverse proxy. The README says to put one in front.
- Traffic-volume denial of service against your own deployment beyond the built-in per-IP and per-seat limits. Put a reverse proxy or CDN in front for network-level floods.
- Self-XSS, social engineering, or physical access to a device.
- Vulnerabilities in dependencies that Dependabot already reports. Report those upstream; Dependabot opens a PR here.
- Automated scanner output with no explanation or reproduction.

## What to expect

- An acknowledgement within 3 working days.
- A first assessment within 7 working days, including whether the report is accepted and a rough fix plan.
- A fix or mitigation for accepted reports as soon as practical, depending on severity. You are credited in the advisory unless you ask not to be.
- Please give a reasonable window to ship a fix before publishing details.
- If a report is out of scope, you will get a short note explaining why.

## Safe harbor

Good-faith research is welcome. Do not access, modify, or share other people's chats or data, do not run destructive tests against a deployment you do not own, and stop as soon as you confirm a problem. The maintainer will not pursue action against researchers who follow this policy.
