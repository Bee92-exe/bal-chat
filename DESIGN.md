# BAL-Chat design guide

This file has two jobs. It records the visual system of the bundled reference
client (`web/`), and it tells you how to design your own client from it. Copy it
into your fork, fill the worksheet, replace the tokens, and keep the rules that
keep people safe and able to use the page.

The server does not need this page or the bundled client. Any client that speaks
the protocol in the README can look however you like. If you do use this system
or this text, keep the MIT notice and say what you changed.

## How to use this file

1. Read "Brand brief worksheet" and write your answers before you pick colours.
2. Keep the "States and components" and "Protocol to UI" sections. They follow
   the server rules: every state the protocol can send needs a clear screen.
3. Replace the tokens and fonts in `web/src/styles.css`. Keep the role names if
   you can, so the rest of the stylesheet still makes sense.
4. Swap the words in `web/src/i18n.ts` and `web/index.html`. Keep short labels
   active and plain.
5. Run the checks in "Review checklist" before you open your site.

## Brand brief worksheet

Answer these in one or two short lines each.

- **Product:** who talks to whom, and why? ______________________________
- **Character:** three words for the mood: ______________________________
- **World:** one place or object that sets the palette and type: ____________
- **Moments:** the one headline and one visual mark people remember: ________
- **Signature:** the small motion or shape that shows live state: ____________
- **Never:** parts of generic chat sites you do not want: __________________
- **Type:** one display face and one text face, both self-hosted: ____________
- **Accent:** one strong colour for action, one calm colour for connection: ____

## Reference client direction

- **Product:** anonymous one-to-one text chat for two strangers.
- **Character:** warm, candid, unhurried.
- **World:** a tea-stall table at dusk: cream paper, deep green ink, one
  vermilion accent, warm amber for waiting.
- **Moments:** the oversized Fraunces headline with one accent word, and the
  hand-drawn **connection thread** between "You" and "Stranger" that changes with
  the chat. The chat panel is the only raised surface.
- **Signature:** the thread. It is dashed and short while searching, a complete
  deep-green line while connected, and dotted amber when someone steps away. The
  same two dots become the favicon and the install icons.

The page must not read like a generic chat template. The reference client avoids
purple gradients, glow, emoji icons, floating cards, bento grids, glass, and
stock illustrations.

## Type

- Display: **Fraunces Variable**, weight 560 for headlines, 500–560 for small
  display titles. It gives the warmth of a printed tea-stall sign.
- Text: **Instrument Sans Variable**, weights 400–600, for clean reading at small
  sizes.
- Both are bundled as local woff2 files in `web/public/fonts/` and declared in
  `web/src/styles.css`. Only the Latin files load (about 65 KB together). No
  remote font request.
- Bangla text uses the device's Bengali fonts through the fallback stack
  ("Noto Sans Bengali", "Nirmala UI", "Hind Siliguri"). No extra font download.
- Headline tracking is tight only at display size. Small text never uses negative
  tracking.
- Numbers (online count, character count, timestamps, note numbers) use tabular
  figures.

If you swap fonts, keep two things: self-host the files, and keep a fallback
stack that covers every language you ship.

## Colour roles

| Token | Value | Role |
| --- | --- | --- |
| `--paper` | `#f4eee2` | Page background |
| `--surface` | `#fbf8f1` | Chat panel, raised once |
| `--paper-light` | `#f9f4ea` | Incoming bubble, input fill |
| `--ink` | `#1e2a28` | Headlines, primary text |
| `--ink-soft` | `#46534f` | Body copy, secondary labels |
| `--ink-muted` | `#5f6a63` | Hints, metadata, timestamps |
| `--accent` | `#b83a22` | Primary button, title mark, thread while searching |
| `--accent-strong` | `#9f301b` | Primary button hover |
| `--accent-ink` | `#9c321d` | Accent text on paper |
| `--accent-wash` | `#f4e2d6` | Ended/reconnect banner, notice fill |
| `--teal` | `#1f4d43` | Outgoing bubble, connected thread, primary mark |
| `--amber-strong` | `#b36a2c` | Away state and non-online network states |

Semantic states: green for "here", amber for "away/reconnecting", neutral ink for
"left". Colour is never the only signal: each state also has text.

No hue gradients, coloured shadows, glow, or gradients on text. Keep text and
muted text at 4.5:1 on paper and surface, and check any new pair the same way.

## Layout

- Desktop: two-column grid. Left holds the headline, lede, thread figure, and
  house notes. Right holds the chat panel, capped at 700px tall and centred. The
  grid is capped at 1240px and sits in the viewport.
- Tablet and phone: single column in reading order: intro, chat panel, house
  notes. The panel keeps a useful minimum height and the page scrolls when needed.
- Spacing uses a 4px rhythm with larger section steps. Panel radius is 20px,
  controls 10px, bubbles 16px with a 6px tail corner. Nested radii step down
  rather than repeat.
- Surfaces stay calm. The rich moments are the headline and the thread.

## States and components

- **Idle:** empty-seat kicker, large serif "Ready when you are.", one primary
  button, live online count. A friend invite adds a paper-light invite panel above
  the button with **Join chat** / **Decline**.
- **Searching:** the thread animates as short dashes reaching toward the other
  node, "Looking for someone.", one secondary cancel button. No fake progress bar.
- **Chat:** header with partner state dot, "Stranger", state text, and a quiet
  two-step End chat button. Incoming bubbles are paper with a hairline border.
  Outgoing bubbles are deep green with cream text. Each own message shows
  Sending…, Sent, or Not sent + Retry.
- **Partner away / reconnect:** one tinted banner explains the state. The
  composer is disabled with a reason in its placeholder. When the grace period
  ends, the banner offers "Find someone new".
- **End confirmation:** the first click arms the button for 3 seconds, then asks
  for a second click. No native confirm dialog.
- **Network:** a compact status pill in the header. "Paused" if another tab took
  the session, with a "Use this tab" banner action. "Wait" if a per-IP limit was
  hit, with a wait notice and "Try again".
- **Safety controls:** quiet Report and Block buttons sit beside End chat and use
  the same two-step confirm for Block. Report opens a native `<dialog>` with a
  category select, an optional short note, an optional consent checkbox when the
  server allows snapshots, and Cancel / Send report. Blocked or filtered messages
  leave the thread and show the server's reason in the composer notice.
- **Paused seat:** the idle screen shows a paper-light panel with the pause end
  time, one short appeal field, and a "Send appeal" button. After sending it shows
  "Appeal sent. We will look at it." No new colour is added.
- **Header tools:** a language button (বাংলা / English), Friends with a count when
  not empty, and Settings.
- **Friends dialog:** same surface as Report. Incoming requests show Accept and
  Decline. Friends show Online now or Offline; online friends get Invite, and
  every friend gets Remove. Removing a friend shows an Undo bar for 8 seconds.
  Outgoing requests show Waiting for a reply.
- **Settings dialog:** theme select (Light paper, Dusk, Match this device), sound
  and notification checkboxes, local chat saving, backup code create and restore,
  Sign out other devices, and saved chats with Clear saved chats.
- **Dusk theme:** the same palette roles flip to a deep green-black paper with
  cream ink and the same vermilion accent, set with `data-theme="dusk"` on the
  root element.
- **Safety pages:** `/safety` and `/safety/privacy` share one narrow paper page:
  brand header, simple nav, serif headline, bordered cards. They work without
  JavaScript.
- **Admin page:** `/admin` reuses the paper palette, serif headings, bordered
  cards, and local fonts. It is a plain tool page: token field, live counts,
  moderation settings, custom word lists, appeals, and reports.

Quiet defaults: sound, notifications, and local chat saving are off until turned
on. Dusk follows the device only if chosen. The UI starts in English and keeps a
language choice in local storage.

## Motion

- One easing curve: `cubic-bezier(0.22, 0.7, 0.2, 1)`.
- The panel enters once with a short fade and 10px rise. Message rows enter with
  a 4px rise.
- The searching thread and non-online status dot loop only because they show live
  state. Nothing else loops.
- Hover changes are colour only. Press moves a button by 1px. No card scaling.
- `prefers-reduced-motion: reduce` removes animations and transitions.

## Accessibility

- Semantic landmarks, one `h1`, section headings, labelled form controls, skip
  link.
- The `lang` attribute follows the selected language. Bangla pages use `lang="bn"`.
- Status text updates use polite live regions for connection and partner state.
  Messages are a labelled log.
- Visible 2px focus outlines on buttons, brand, and the message region. The
  textarea uses a clear border and halo on focus.
- Contrast: primary and muted text pass 4.5:1 on paper and surface; white on the
  accent button and cream on deep green pass 4.5:1. Disabled controls stay
  readable.
- Touch targets: main buttons are at least 44px tall, the send button 46px.
- Inputs are at least 16px effective size on mobile to avoid zoom on focus.
- Dialogs use native `<dialog>` and keep their heading as the label. Test both
  themes and both languages with a keyboard only.

## Copy and languages

- Plain words, no hype, no exclamation marks, no greeting headlines.
- Short labels have no trailing period; multi-sentence helper copy does.
- Show real numbers (online count, character count). Do not invent activity or
  testimonials.
- Every visible string lives in `web/src/i18n.ts` for the main page. Static
  markup carries `data-i18n`, `data-i18n-html`, `data-i18n-placeholder`, or
  `data-i18n-aria`; dynamic text calls `t()`. Server messages pass through
  `serverText()` so error text can be translated by exact string or pattern.
- `data-i18n-html` is only for fixed strings from `i18n.ts`. Never put user text
  or server text in it; use `t()` or `serverText()` with `textContent` instead.
- To add a language: add a third object with every key, extend `Lang`, and add
  the label to the header button. Keep the same keys and short length.
- In Bangla, keep English button names that people know (Enter, Shift, BAL-Chat)
  and use natural sentence order, not word-for-word translation.

## Protocol to UI

| Server event or client action | Screen state | Notes |
| --- | --- | --- |
| `ready` (no active chat) | Idle | Reset chat state, show online count |
| `searching` | Searching | Cancel sends `cancel_find` |
| `matched` | Chat | Header shows Stranger and "Here with you" |
| `message`, `ack` | Chat rows | Own rows show Sending…, Sent, or Not sent |
| `typing` | Chat | Partner state text and typing line |
| `partner_away` | Chat banner | Composer disabled; keep the seat open |
| `partner_back` | Chat | Clear banner, focus the composer |
| `partner_left` | Chat ended | Banner offers Find someone new |
| `banned` | Idle pause panel | Show pause end time and appeal field |
| `error` | Notice or field note | Use the code and server message |
| Close `4001` | Paused banner | Another tab took the session |
| Close `4029` | Wait banner | Back off, then Try again |
| Close `4008` | Reconnect | Server closed a slow socket |
| Language button | Same screen | Re-render dynamic text; keep chat state |

## Review checklist

- Look at the page at about 1440×900, 768×1024, and 390×844.
- Check idle, searching, matched, partner away, partner back, partner left,
  reconnect, and rate-limit states.
- Check both languages, both themes, and the header language button. Reload to
  confirm the choice stays.
- Check keyboard-only use: language button, Find someone, cancel, type, send, End
  chat twice, banner action, dialogs.
- Check that the online count and thread status match what the server sends.
- Check the install prompt in a browser that supports installable pages, and open
  the app from the home screen.
- Check text at 200% zoom and with long Bangla labels. No clipped buttons.
- Check that no remote font, script, or image is requested.

## Credits

The visual direction of this guide was informed by
[unslop](https://github.com/heydamir/unslop) (CC BY 4.0),
[Impeccable](https://github.com/pbakaus/impeccable) (Apache-2.0), and
[Superpowers](https://github.com/obra/superpowers) (MIT). No source code was
copied from them. Fonts are Fraunces and Instrument Sans (SIL Open Font
License).
