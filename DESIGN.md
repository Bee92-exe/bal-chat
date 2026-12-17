# BAL-Chat — Design

This file records the visual direction used for the Phase 1 page. It follows the context-file habit from Impeccable and the audit-then-direction habit from unslop.

## Direction

- **Product:** Anonymous one-to-one text chat for two strangers.
- **Character:** Warm, candid, unhurried.
- **World:** A tea-stall table at dusk: cream paper, deep green ink, one vermilion accent, warm amber for waiting.
- **Moments:** The oversized Fraunces headline with one accent word; the hand-drawn **connection thread** that runs between "You" and "Stranger" and changes state with the chat. The chat panel is the only raised surface.
- **Signature:** The thread. It is dashed and short while searching, a complete deep-green line while connected, and dotted amber when someone steps away. The same two dots become the favicon.

The page should not read like a generic chat template. It has no purple gradients, no glow, no emoji icons, no floating cards, no bento grid, no glass, and no stock illustrations.

## Type

- Display: **Fraunces Variable**, weight 560 for headlines, 500–560 for small display titles. It gives the page the warmth of a printed tea-stall sign.
- Text: **Instrument Sans Variable**, weights 400–600, for clean reading at small sizes.
- Both are bundled locally. No remote font request.
- Headline tracking is tight only at display size. Small text never uses negative tracking.
- Numbers (online count, character count, timestamps, note numbers) use tabular figures.

## Color roles

| Token | Value | Role |
| --- | --- | --- |
| `--paper` | `#f4eee2` | Page background |
| `--surface` | `#fbf8f1` | Chat panel, raised once |
| `--paper-light` | `#f9f4ea` | Incoming bubble, input fill |
| `--ink` | `#1e2a28` | Headlines, primary text |
| `--ink-soft` | `#46534f` | Body copy, secondary labels |
| `--ink-muted` | `#5f6a63` | Hints, metadata, timestamps |
| `--accent` | `#b83a22` | Primary button, title period, thread while searching |
| `--accent-strong` | `#9f301b` | Primary button hover |
| `--accent-ink` | `#9c321d` | Accent-colored text on paper |
| `--accent-wash` | `#f4e2d6` | Ended/reconnect banner, notice fill |
| `--teal` | `#1f4d43` | Outgoing bubble, connected thread, primary mark |
| `--amber-strong` | `#b36a2c` | Away state and non-online network states |

Semantic states: green for "here", amber for "away/reconnecting", neutral ink for "left". Color is never the only signal: each state also has text.

No hue gradients, colored shadows, glow, or gradients on text.

## Layout

- Desktop: two-column grid. Left holds the headline, lede, thread figure, and house notes. Right holds the chat panel, capped at 700px tall and centered. The grid is capped at 1240px and sits in the viewport.
- Tablet and phone: single column in reading order: intro, chat panel, house notes. The panel keeps a useful minimum height and the page scrolls when needed.
- Spacing uses a 4px rhythm with larger section steps. Panel radius is 20px, controls 10px, bubbles 16px with a 6px tail corner. Nested radii step down rather than repeat.
- Surfaces stay calm; the rich moments are the headline and the thread.

## States and components

- **Idle:** empty-seat kicker, large serif "Ready when you are.", one primary button, live online count.
- **Searching:** the thread animates as short dashes reaching toward the other node; "Looking for someone."; one secondary cancel button. No fake progress bar because wait time is unknown.
- **Chat:** header with partner state dot, "Stranger", state text, and a quiet two-step End chat button. Incoming bubbles are paper with a hairline border. Outgoing bubbles are deep green with cream text. Each own message shows Sending…, Sent, or Not sent + Retry.
- **Partner away / reconnect:** a single tinted banner explains the state. The composer is disabled with a reason in its placeholder. When the grace period ends, the banner offers "Find someone new".
- **End confirmation:** the first click arms the button ("Click again to end") for 3 seconds. No native confirm dialog.
- **Network:** a compact status pill in the header; "Paused" if another tab took over the session, with a "Use this tab" banner action.
- **Safety controls:** quiet Report and Block buttons sit beside End chat in the chat header and use the same two-step confirm for Block. Report opens a native `<dialog>` with a category select, an optional short note, and Cancel / Send report. Blocked or filtered messages leave the thread and show the server's reason in the composer notice.
- **Paused seat:** the idle screen swaps its headline for a paper-light panel with the pause end time, one short appeal field, and a "Send appeal" button. A sent appeal shows "Appeal sent. We will look at it." The panel uses the same wordmark and type scale as the idle screen; no new color is added.
- **Notice on idle:** report and block confirmations use the same accent-wash notice box above the action area so the user sees why the table is empty again.

## Motion

- One easing curve: `cubic-bezier(0.22, 0.7, 0.2, 1)`.
- Panel enters once with a short fade and 10px rise. Message rows enter with a 4px rise.
- The searching thread and non-online status dot loop only because they indicate live state. Nothing else loops.
- Hover changes are color only. Press moves a button by 1px. No card scaling.
- `prefers-reduced-motion: reduce` removes animations and transitions.

## Accessibility

- Semantic landmarks, one `h1`, section headings, labelled form controls, skip link.
- Status text updates use polite live regions for connection and partner state. Messages are a labelled log.
- Visible 2px focus outlines on buttons, brand, and message region. The textarea uses a clear border and halo on focus.
- Contrast: primary text and muted text pass 4.5:1 on paper and surface; white text on the accent button and cream text on deep green both pass 4.5:1. Disabled controls are exempt but still readable.
- Touch targets: main buttons are at least 44px tall, the send button 46px.
- Inputs are at least 16px effective size on mobile to avoid zoom on focus.

## Copy rules

- Plain words, no hype, no exclamation marks, no greeting headlines.
- Short labels have no trailing period; multi-sentence helper copy does.
- Show real numbers (online count, character count). Do not invent activity or testimonials.

## What to check before release

- Look at the page at about 1440×900, 768×1024, and 390×844.
- Check idle, searching, matched, partner away, partner back, partner left, reconnect, and rate-limit states.
- Check keyboard-only use: Find someone, cancel, type, send, End chat twice, banner action.
- Check that the online count and thread status match what the server sends.
