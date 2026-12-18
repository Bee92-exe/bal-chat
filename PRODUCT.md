# BAL-Chat — Product

## One line

BAL-Chat is a quiet table for two strangers: open a seat, talk to one person by text, and leave when you want.

## Who it is for

People who want a short, honest conversation with someone new and do not want to make an account, share a photo, or keep a profile. It should feel easy on a phone and calm on a laptop. The first release is English-first, with later phases planned for Bangla and Banglish safety rules and copy.

## What the MVP must do

- Pair two waiting people at random, one to one.
- Send plain text messages in real time with a typing signal.
- End a chat for both people when one leaves.
- Survive a short connection drop on either side without losing the chat.
- Never store or show a retried message twice when the sender resends it.
- Show clearly what is happening: idle, looking, connected, they stepped away, they left, reconnecting.
- Keep the page usable with a keyboard and screen reader.
- Filter harmful text in English, Banglish, and Bangla, pause repeat rule breakers, and give both people a way to report or block.

## Constraints

- No user accounts. A random session token lives in the tab's `sessionStorage`.
- No copied code, text, logo, or images from any other product.
- Single machine, single server process, SQLite, Docker. Node.js 22 or newer.
- Plain TypeScript page built by Vite. No frontend framework and no runtime UI library.
- MIT license for the project code.
- Default retention: ended chats are deleted after 24 hours.
- Moderation rules, reports, blocking, timed pauses, and appeals are in Phase 2. Admin screens to read reports and review appeals are Phase 4. Keep the app behind TLS and add operations tools before a wide public launch.
- No claim that messages are end-to-end encrypted. Traffic is plain JSON over WebSocket and needs TLS at the proxy for public use.

## Product principles

1. **Calm over loud.** One clear next action on every screen. No badges, streaks, or pressure.
2. **Say what is true.** If the partner is away, say so. If a message is not sent, show it and offer retry. Do not fake progress.
3. **Two people only.** Nothing on the page should suggest an audience, feed, or follower count.
4. **Easy exit.** Ending a chat takes one deliberate action and frees both people.
5. **Safety by default.** No profile fields, no contact sharing prompts, no image upload.
