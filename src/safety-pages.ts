/**
 * Shareable safety pages. Each page is plain HTML with one shared stylesheet,
 * so it renders without JavaScript and stays inside the page CSP.
 */

export type SafetyPageSlug = "safety" | "privacy";

const STYLES = `@font-face {
  font-family: "Fraunces Variable";
  font-style: normal;
  font-weight: 100 900;
  font-display: swap;
  src: url("/fonts/fraunces-latin-wght-normal.woff2") format("woff2");
}
@font-face {
  font-family: "Instrument Sans Variable";
  font-style: normal;
  font-weight: 400 700;
  font-display: swap;
  src: url("/fonts/instrument-sans-latin-wght-normal.woff2") format("woff2");
}
:root {
  --paper: #f4eee2;
  --surface: #fbf8f1;
  --ink: #1e2a28;
  --ink-soft: #46534f;
  --ink-muted: #5f6a63;
  --line: rgba(30, 42, 40, 0.13);
  --accent: #b83a22;
  --accent-ink: #9c321d;
  --teal: #1f4d43;
  --font-display: "Fraunces Variable", "Iowan Old Style", "Palatino Linotype", Georgia, serif;
  --font-body: "Instrument Sans Variable", "Segoe UI", system-ui, -apple-system, sans-serif;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--paper);
  color: var(--ink);
  font-family: var(--font-body);
  font-size: 1rem;
  line-height: 1.6;
}
.site-header, main, .site-footer {
  width: 100%;
  max-width: 760px;
  margin: 0 auto;
  padding: 0 24px;
}
.site-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding-top: 24px;
  padding-bottom: 24px;
}
.brand {
  font-family: var(--font-display);
  font-size: 1.5rem;
  font-weight: 600;
  color: var(--ink);
  text-decoration: none;
}
.brand span { color: var(--accent); }
.site-nav { display: flex; gap: 16px; font-size: 0.875rem; }
.site-nav a { color: var(--ink-soft); }
.site-nav a[aria-current="page"] { color: var(--accent-ink); font-weight: 600; }
main {
  padding-top: 16px;
  padding-bottom: 32px;
}
.kicker {
  margin: 0 0 12px;
  font-size: 0.8125rem;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--accent-ink);
}
h1 {
  margin: 0;
  font-family: var(--font-display);
  font-size: clamp(2.25rem, 6vw, 3.25rem);
  font-weight: 560;
  line-height: 1.05;
  letter-spacing: -0.015em;
}
.lede {
  margin: 18px 0 0;
  max-width: 56ch;
  font-size: 1.0625rem;
  color: var(--ink-soft);
}
section {
  margin-top: 28px;
  padding: 20px 22px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 16px;
}
h2 {
  margin: 0 0 10px;
  font-family: var(--font-display);
  font-size: 1.375rem;
  font-weight: 560;
  line-height: 1.2;
}
p { margin: 0 0 10px; }
p:last-child, ul:last-child { margin-bottom: 0; }
ul { margin: 0; padding-left: 20px; }
li { margin-bottom: 6px; }
a { color: var(--teal); }
a:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.share-box {
  margin-top: 28px;
  padding: 16px 20px;
  border-radius: 14px;
  background: var(--paper);
  border: 1px solid var(--line);
  font-size: 0.9375rem;
  color: var(--ink-soft);
}
.site-footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px 16px;
  padding-bottom: 28px;
  font-size: 0.8125rem;
  color: var(--ink-muted);
}
@media (max-width: 520px) {
  .site-header { flex-direction: column; align-items: flex-start; }
}
`;

const SHARED_HEAD = `  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="theme-color" content="#f4eee2" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <link rel="stylesheet" href="/safety/style.css" />`;

function nav(current: SafetyPageSlug): string {
  const mark = (slug: SafetyPageSlug) => (slug === current ? ' aria-current="page"' : "");
  return `<nav class="site-nav" aria-label="Safety pages">
        <a href="/safety"${mark("safety")}>Safety guide</a>
        <a href="/safety/privacy"${mark("privacy")}>Privacy</a>
        <a href="/">Open chat</a>
      </nav>`;
}

function layout(options: {
  slug: SafetyPageSlug;
  title: string;
  description: string;
  body: string;
}): string {
  return `<!doctype html>
<html lang="en">
  <head>
${SHARED_HEAD}
    <meta name="description" content="${options.description}" />
    <title>${options.title} — BAL-Chat</title>
  </head>
  <body>
    <header class="site-header">
      <a class="brand" href="/" aria-label="BAL-Chat home">BAL<span>-</span>Chat</a>
      ${nav(options.slug)}
    </header>
    <main>
${options.body}
    </main>
    <footer class="site-footer">
      <span>BAL-Chat — a table for two strangers</span>
      <span><a href="/safety">Safety guide</a> · <a href="/safety/privacy">Privacy</a></span>
    </footer>
  </body>
</html>
`;
}

const safetyBody = `      <p class="kicker">Safety guide</p>
      <h1>Staying safe with a stranger.</h1>
      <p class="lede">
        BAL-Chat connects you to a random person for a text chat. That is fun when both people are
        kind. These simple steps keep it safe. Share this page with anyone who asks how the site works.
      </p>

      <section>
        <h2>Before you type</h2>
        <ul>
          <li>Do not share your full name, home address, workplace, school, or phone number.</li>
          <li>Do not share passwords, bank details, card numbers, or one-time codes. No real support
            person will ask for them.</li>
          <li>Do not move to another app with someone you just met. Scammers ask for that first.</li>
          <li>Never send money, gifts, or account access to a stranger, even after a long friendly chat.</li>
        </ul>
      </section>

      <section>
        <h2>What the site does for you</h2>
        <ul>
          <li>Messages pass automatic rules first. Phone numbers, email addresses, links, and social
            handles are blocked. Abuse and threats are blocked and can pause the sender's seat.</li>
          <li><strong>Report</strong> in the chat header sends the chat to a moderator and ends the
            chat for both people.</li>
          <li><strong>Block</strong> ends the chat and stops the two of you from matching again.</li>
          <li><strong>End chat</strong> closes the table for both people right away.</li>
          <li>A chat that nobody returns to closes after the reconnect window. Its messages are
            deleted after the retention window.</li>
        </ul>
      </section>

      <section>
        <h2>If something goes wrong</h2>
        <ul>
          <li>Use <strong>Report</strong> or <strong>Block</strong> before you close the tab. Both stay
            available for a short time after the chat ends.</li>
          <li>Close the tab. A new tab starts a clean session.</li>
          <li>If you see a threat to someone's life, contact your local emergency services. Do not try
            to handle it alone.</li>
          <li>If you are under 18, tell a trusted adult.</li>
          <li>To report a problem with the site itself, use the project's issue tracker or security
            contact.</li>
        </ul>
      </section>

      <section>
        <h2>For parents and teachers</h2>
        <p>
          BAL-Chat needs no account and asks for no personal details. It is still an open chat with
          strangers, so talk with young people about what is safe to share and how to leave a chat.
        </p>
      </section>

      <p class="share-box">
        Share this page: <a href="/safety">/safety</a>. It works without an account or JavaScript.
      </p>`;

const privacyBody = `      <p class="kicker">Privacy</p>
      <h1>What we keep. What stays with you.</h1>
      <p class="lede">
        BAL-Chat has no accounts and no profile. You get a random session for each tab and an optional
        seat that holds your friends. Here is the full list of what is stored.
      </p>

      <section>
        <h2>On the server</h2>
        <ul>
          <li>A session for each open tab, with a hashed token. The raw token stays in your tab.</li>
          <li>Your messages and chats, kept only to deliver them and allow a short reconnect.
            Ended chats are deleted after the retention window, by default 24 hours.</li>
          <li>Safety rows: strikes, timed pauses, appeals, reports, and blocks. Reports and pause
            history are kept for 30 days. Reports and appeals are read by hand through the admin
            page, which needs the server's admin token. If the server turns on report snapshots, a
            reporter can choose to attach the last 10 messages; a moderator can read them, and the
            message text is deleted after 7 days.</li>
          <li>If you make a backup code, only a hash of the code is stored. If you add friends, the
            server keeps the seat link and the request, not your name or email.</li>
        </ul>
      </section>

      <section>
        <h2>On your device</h2>
        <ul>
          <li>Your tab session token. It clears when you close the tab.</li>
          <li>Your seat token, friends list, and settings (theme, sound, notifications, local saving)
            in this browser's storage.</li>
          <li>Saved chats, only if you turn local saving on. They stay in this browser and are never
            uploaded. You can clear them in Settings at any time.</li>
        </ul>
      </section>

      <section>
        <h2>What we do not do</h2>
        <ul>
          <li>No account, email, phone number, or photo is requested.</li>
          <li>No third-party analytics, ads, or remote fonts. Fonts are served by this site.</li>
          <li>No sale of data. There is no data to sell.</li>
          <li>Messages are sent as plain text over WebSocket. Put the site behind HTTPS so the
            connection is encrypted in transit. They are not end-to-end encrypted.</li>
        </ul>
      </section>

      <section>
        <h2>Your choices</h2>
        <ul>
          <li>Close the tab to drop the session. That ends any chat in it.</li>
          <li>Generate a new backup code to replace the old one.</li>
          <li>Remove friends, or restore a seat from a backup code on another device.</li>
          <li>Clear saved chats in the Settings panel.</li>
        </ul>
      </section>

      <p class="share-box">
        Share this page: <a href="/safety/privacy">/safety/privacy</a>. It works without an account or
        JavaScript.
      </p>`;

export const SAFETY_STYLES = STYLES;

export const SAFETY_PAGES: Record<SafetyPageSlug, string> = {
  safety: layout({
    slug: "safety",
    title: "Staying safe with a stranger",
    description: "Simple safety steps for BAL-Chat, a random one-to-one text chat for two strangers.",
    body: safetyBody
  }),
  privacy: layout({
    slug: "privacy",
    title: "Privacy",
    description: "What BAL-Chat stores on the server and what stays on your device.",
    body: privacyBody
  })
};
