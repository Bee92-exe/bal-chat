/**
 * Small admin page for reading reports and reviewing appeals (Phase 4).
 * HTML, CSS, and JS are separate routes so the page CSP stays strict.
 */

export const ADMIN_STYLES = `@font-face {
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
  --paper-light: #f9f4ea;
  --ink: #1e2a28;
  --ink-soft: #46534f;
  --ink-muted: #5f6a63;
  --line: rgba(30, 42, 40, 0.13);
  --line-strong: rgba(30, 42, 40, 0.26);
  --accent: #b83a22;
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
  line-height: 1.5;
}
main { max-width: 960px; margin: 0 auto; padding: 28px 24px 48px; }
h1 { margin: 0 0 6px; font-family: var(--font-display); font-size: 2rem; font-weight: 560; }
h2 { margin: 0 0 10px; font-family: var(--font-display); font-size: 1.25rem; font-weight: 560; }
.lede { margin: 0 0 20px; color: var(--ink-soft); font-size: 0.9375rem; }
.card {
  margin-top: 18px;
  padding: 18px 20px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 14px;
}
.row { display: flex; flex-wrap: wrap; gap: 10px; align-items: end; }
.field { display: flex; flex-direction: column; gap: 4px; font-size: 0.8125rem; color: var(--ink-soft); }
input[type="password"], input[type="text"], input[type="number"] {
  padding: 8px 10px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--paper-light);
  color: var(--ink);
  font: inherit;
  font-size: 0.9375rem;
}
textarea {
  padding: 8px 10px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--paper-light);
  color: var(--ink);
  font: inherit;
  font-size: 0.9375rem;
  resize: vertical;
}
button {
  padding: 8px 14px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: transparent;
  color: var(--ink);
  font: inherit;
  font-size: 0.875rem;
  font-weight: 600;
  cursor: pointer;
}
button.primary { background: var(--accent); border-color: var(--accent); color: #fff8ee; }
button:disabled { opacity: 0.5; cursor: not-allowed; }
.stats { display: flex; flex-wrap: wrap; gap: 18px; }
.stat { min-width: 110px; }
.stat span { display: block; font-size: 0.75rem; color: var(--ink-muted); }
.stat strong { font-size: 1.5rem; font-variant-numeric: tabular-nums; }
.list { display: flex; flex-direction: column; gap: 10px; }
.item {
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--paper-light);
  font-size: 0.9rem;
}
.item-head { display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; font-size: 0.8125rem; color: var(--ink-muted); }
.item-body { margin: 6px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.snapshot { margin-top: 6px; display: flex; flex-direction: column; gap: 6px; }
.snapshot-entry {
  border-left: 3px solid var(--line-strong);
  border-radius: 0 8px 8px 0;
  padding: 4px 10px;
  background: var(--surface);
}
.snapshot-from {
  font-size: 0.75rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--ink-muted);
}
.snapshot-text { margin: 2px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.item-actions { display: flex; gap: 8px; margin-top: 10px; }
.item-actions:empty { display: none; }
.empty { color: var(--ink-muted); font-size: 0.875rem; }
.status { margin: 10px 0 0; font-size: 0.8125rem; color: var(--ink-soft); }
`;

export const ADMIN_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>BAL-Chat Admin</title>
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link rel="stylesheet" href="/admin/style.css" />
  </head>
  <body>
    <main>
      <h1>BAL-Chat Admin</h1>
      <p class="lede">
        Read reports, review appeals, and change live moderation settings. Needs the admin token
        from the server environment.
      </p>

      <section class="card" aria-labelledby="tokenTitle">
        <h2 id="tokenTitle">Admin token</h2>
        <div class="row">
          <label class="field">
            Token
            <input id="tokenInput" type="password" autocomplete="off" spellcheck="false" />
          </label>
          <button class="primary" id="saveTokenBtn" type="button">Load</button>
          <button id="refreshBtn" type="button">Refresh</button>
        </div>
        <p class="status" id="status" role="status"></p>
      </section>

      <section class="card" aria-labelledby="statsTitle">
        <h2 id="statsTitle">Live counts</h2>
        <div class="stats">
          <div class="stat"><span>Online now</span><strong id="statOnline">–</strong></div>
          <div class="stat"><span>Waiting</span><strong id="statWaiting">–</strong></div>
          <div class="stat"><span>Active chats</span><strong id="statChats">–</strong></div>
          <div class="stat"><span>Paused seats</span><strong id="statBans">–</strong></div>
        </div>
      </section>

      <section class="card" aria-labelledby="settingsTitle">
        <h2 id="settingsTitle">Moderation settings</h2>
        <div class="row">
          <label class="field">
            <span><input id="modEnabled" type="checkbox" /> Rules on</span>
          </label>
          <label class="field">
            Strike limit
            <input id="strikeLimit" type="number" min="1" max="20" />
          </label>
          <label class="field">
            Window (hours)
            <input id="strikeWindow" type="number" min="1" max="720" />
          </label>
          <label class="field">
            <span><input id="queuePaused" type="checkbox" /> Pause matching</span>
          </label>
        </div>
        <div class="row">
          <label class="field">
            Auto-pause after reports (0 = off)
            <input id="autoPauseReports" type="number" min="0" max="20" />
          </label>
          <label class="field">
            Auto-pause window (hours)
            <input id="autoPauseWindow" type="number" min="1" max="168" />
          </label>
          <label class="field">
            Messages per window
            <input id="rateLimitMax" type="number" min="1" max="1000" />
          </label>
          <label class="field">
            Speed window (seconds)
            <input id="rateLimitWindowSec" type="number" min="1" max="600" step="any" />
          </label>
          <button class="primary" id="saveSettingsBtn" type="button">Save settings</button>
        </div>
      </section>

      <section class="card" aria-labelledby="wordsTitle">
        <h2 id="wordsTitle">Custom moderation word lists</h2>
        <p class="lede">
          Words saved here block new messages right away. Built-in rules and words from the server file
          stay active too. One rule per line.
        </p>
        <label class="field" for="severeWords">
          Severe words (one strike and a pause)
          <textarea id="severeWords" rows="3"></textarea>
        </label>
        <label class="field" for="abuseWords">
          Abuse words (one strike and a warning)
          <textarea id="abuseWords" rows="4"></textarea>
        </label>
        <div class="row">
          <button class="primary" id="saveWordsBtn" type="button">Save word lists</button>
        </div>
      </section>

      <section class="card" aria-labelledby="metricsTitle">
        <h2 id="metricsTitle">Abuse metrics (last 7 days)</h2>
        <div class="stats" id="metricsList"></div>
      </section>

      <section class="card" aria-labelledby="appealsTitle">
        <h2 id="appealsTitle">Appeals</h2>
        <div class="list" id="appealsList"></div>
      </section>

      <section class="card" aria-labelledby="reportsTitle">
        <h2 id="reportsTitle">Reports</h2>
        <div class="list" id="reportsList"></div>
      </section>

      <section class="card" aria-labelledby="auditTitle">
        <h2 id="auditTitle">Audit log</h2>
        <div class="list" id="auditList"></div>
      </section>
    </main>
    <script src="/admin/admin.js"></script>
  </body>
</html>
`;

export const ADMIN_SCRIPT = `(function () {
  var TOKEN_KEY = "bal_admin_token";
  var tokenInput = document.getElementById("tokenInput");
  var statusEl = document.getElementById("status");
  var appealsList = document.getElementById("appealsList");
  var reportsList = document.getElementById("reportsList");
  var metricsList = document.getElementById("metricsList");
  var auditList = document.getElementById("auditList");
  var loadedSettings = null;

  try {
    var saved = sessionStorage.getItem(TOKEN_KEY);
    if (saved) tokenInput.value = saved;
  } catch (e) {}

  function token() {
    return tokenInput.value.trim();
  }

  async function api(path, options) {
    var opts = options || {};
    var headers = { Accept: "application/json" };
    if (token()) headers.Authorization = "Bearer " + token();
    if (opts.body) {
      headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(opts.body);
    }
    var response = await fetch(path, { method: opts.method || "GET", headers: headers, body: opts.body });
    var body = null;
    try { body = await response.json(); } catch (e) {}
    if (!response.ok) {
      var message = body && body.error ? body.error : "Request failed (" + response.status + ")";
      throw new Error(message);
    }
    return body;
  }

  function formatTime(ms) {
    try { return new Date(ms).toLocaleString(); } catch (e) { return String(ms); }
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function renderAppeals(appeals) {
    appealsList.replaceChildren();
    if (appeals.length === 0) {
      appealsList.append(el("p", "empty", "No appeals yet."));
      return;
    }
    appeals.forEach(function (appeal) {
      var item = el("div", "item");
      var head = el("div", "item-head");
      head.append(
        el("span", "", "Appeal · " + appeal.status + " · pause reason: " + appeal.reason),
        el("span", "", "Sent " + formatTime(appeal.createdAt) + " · pause ends " + formatTime(appeal.until))
      );
      item.append(head);
      item.append(el("p", "item-body", appeal.text));
      var actions = el("div", "item-actions");
      if (appeal.status === "open") {
        var lift = el("button", "primary", "Lift pause");
        lift.type = "button";
        lift.addEventListener("click", function () { resolveAppeal(appeal.id, "lift"); });
        var dismiss = el("button", "", "Dismiss");
        dismiss.type = "button";
        dismiss.addEventListener("click", function () { resolveAppeal(appeal.id, "dismiss"); });
        actions.append(lift, dismiss);
      }
      item.append(actions);
      appealsList.append(item);
    });
  }

  function renderMetrics(metrics) {
    metricsList.replaceChildren();
    var totals = (metrics && metrics.totals) || {};
    var keys = Object.keys(totals);
    if (keys.length === 0) {
      metricsList.append(el("p", "empty", "No activity recorded yet."));
      return;
    }
    keys.forEach(function (key) {
      var stat = el("div", "stat");
      stat.append(el("span", "", key.replace(/_/g, " ")), el("strong", "", String(totals[key])));
      metricsList.append(stat);
    });
  }

  function renderAudit(entries) {
    auditList.replaceChildren();
    if (!entries || entries.length === 0) {
      auditList.append(el("p", "empty", "No admin actions logged yet."));
      return;
    }
    entries.forEach(function (entry) {
      var item = el("div", "item");
      var head = el("div", "item-head");
      head.append(
        el("span", "", entry.action + " · " + entry.actor),
        el("span", "", formatTime(entry.at))
      );
      item.append(head);
      var detail = typeof entry.detail === "string" ? entry.detail : JSON.stringify(entry.detail);
      item.append(el("p", "item-body", detail));
      auditList.append(item);
    });
  }

  function renderReports(reports) {
    reportsList.replaceChildren();
    if (reports.length === 0) {
      reportsList.append(el("p", "empty", "No reports yet."));
      return;
    }
    reports.forEach(function (report) {
      var item = el("div", "item");
      var head = el("div", "item-head");
      head.append(
        el("span", "", "Report · " + report.category + " · chat " + report.chatId.slice(0, 8)),
        el("span", "", formatTime(report.createdAt))
      );
      item.append(head);
      item.append(el("p", "item-body", report.note ? report.note : "(no note)"));
      if (report.snapshot && report.snapshot.length > 0) {
        // Each entry gets its own delimited box, with the sender label
        // in a separate element outside the message text. A newline
        // plus "Reported:" typed inside a message therefore stays
        // visibly inside that entry's box and cannot imitate a label.
        var snapshot = el("div", "snapshot");
        snapshot.append(el("p", "item-body", "Attached messages:"));
        report.snapshot.forEach(function (entry) {
          var box = el("div", "snapshot-entry");
          box.append(
            el("div", "snapshot-from", entry.from === "reporter" ? "Reporter" : "Reported"),
            el("p", "snapshot-text", entry.text)
          );
          snapshot.append(box);
        });
        item.append(snapshot);
      }
      item.append(el("div", "item-head", "reporter " + report.reporterSession.slice(0, 8) + " · reported " + report.reportedSession.slice(0, 8)));
      reportsList.append(item);
    });
  }

  async function resolveAppeal(id, action) {
    try {
      await api("/api/admin/appeals/" + encodeURIComponent(id), { method: "POST", body: { action: action } });
      statusEl.textContent = action === "lift" ? "Pause lifted." : "Appeal dismissed.";
      await load();
    } catch (error) {
      statusEl.textContent = error.message;
    }
  }

  async function load() {
    if (!token()) {
      statusEl.textContent = "Enter the admin token first.";
      return;
    }
    statusEl.textContent = "Loading…";
    try {
      var results = await Promise.all([
        api("/api/admin/overview"),
        api("/api/admin/appeals"),
        api("/api/admin/reports")
      ]);
      var overview = results[0];
      var appeals = results[1];
      var reports = results[2];

      document.getElementById("statOnline").textContent = String(overview.online);
      document.getElementById("statWaiting").textContent = String(overview.waiting);
      document.getElementById("statChats").textContent = String(overview.activeChats);
      document.getElementById("statBans").textContent = String(overview.pausedSeats);

      document.getElementById("modEnabled").checked = Boolean(overview.settings.moderationEnabled);
      document.getElementById("strikeLimit").value = String(overview.settings.strikeLimit);
      document.getElementById("strikeWindow").value = String(overview.settings.strikeWindowHours);
      document.getElementById("queuePaused").checked = Boolean(overview.settings.queuePaused);
      document.getElementById("autoPauseReports").value = String(overview.settings.autoPauseReports);
      document.getElementById("autoPauseWindow").value = String(overview.settings.autoPauseWindowHours);
      document.getElementById("rateLimitMax").value = String(overview.settings.rateLimitMax);
      document.getElementById("rateLimitWindowSec").value = String(overview.settings.rateLimitWindowMs / 1000);
      loadedSettings = overview.settings;
      var words = overview.moderationWords || { severe: [], abuse: [] };
      document.getElementById("severeWords").value = (words.severe || []).join("\\n");
      document.getElementById("abuseWords").value = (words.abuse || []).join("\\n");

      renderAppeals(appeals.appeals);
      renderReports(reports.reports);
      renderMetrics(overview.metrics);
      renderAudit(overview.audit);
      statusEl.textContent = "Loaded.";
      try { sessionStorage.setItem(TOKEN_KEY, token()); } catch (e) {}
    } catch (error) {
      statusEl.textContent = error.message;
    }
  }

  async function saveSettings() {
    var loaded = loadedSettings || {};
    var body = {};
    var modEnabled = document.getElementById("modEnabled").checked;
    if (modEnabled !== Boolean(loaded.moderationEnabled)) body.moderation_enabled = modEnabled;
    var strikeLimit = Number(document.getElementById("strikeLimit").value);
    if (strikeLimit !== loaded.strikeLimit) body.strike_limit = strikeLimit;
    var strikeWindow = Number(document.getElementById("strikeWindow").value);
    if (strikeWindow !== loaded.strikeWindowHours) body.strike_window_hours = strikeWindow;
    var queuePaused = document.getElementById("queuePaused").checked;
    if (queuePaused !== Boolean(loaded.queuePaused)) body.queue_paused = queuePaused;
    var autoPauseReports = Number(document.getElementById("autoPauseReports").value);
    if (autoPauseReports !== loaded.autoPauseReports) body.auto_pause_reports = autoPauseReports;
    var autoPauseWindow = Number(document.getElementById("autoPauseWindow").value);
    if (autoPauseWindow !== loaded.autoPauseWindowHours) body.auto_pause_window_hours = autoPauseWindow;
    var rateLimitMax = Number(document.getElementById("rateLimitMax").value);
    if (rateLimitMax !== loaded.rateLimitMax) body.rate_limit_max = rateLimitMax;
    var rateLimitWindowMs = Math.round(Number(document.getElementById("rateLimitWindowSec").value) * 1000);
    if (rateLimitWindowMs !== loaded.rateLimitWindowMs) body.rate_limit_window_ms = rateLimitWindowMs;
    if (Object.keys(body).length === 0) {
      statusEl.textContent = "Nothing changed.";
      return;
    }
    try {
      await api("/api/admin/settings", { method: "POST", body: body });
      await load();
      statusEl.textContent = "Settings saved. They apply to the next message.";
    } catch (error) {
      statusEl.textContent = error.message;
    }
  }

  async function saveWords() {
    var readLines = function (id) {
      return document.getElementById(id).value.split(/\\r?\\n/).map(function (line) {
        return line.trim();
      }).filter(function (line) {
        return line.length > 0;
      });
    };
    try {
      await api("/api/admin/settings", {
        method: "POST",
        body: { moderation_words: { severe: readLines("severeWords"), abuse: readLines("abuseWords") } }
      });
      await load();
      statusEl.textContent = "Word lists saved. They apply to the next message.";
    } catch (error) {
      statusEl.textContent = error.message;
    }
  }

  document.getElementById("saveTokenBtn").addEventListener("click", load);
  document.getElementById("saveWordsBtn").addEventListener("click", saveWords);
  document.getElementById("refreshBtn").addEventListener("click", load);
  document.getElementById("saveSettingsBtn").addEventListener("click", saveSettings);
  tokenInput.addEventListener("keydown", function (event) {
    if (event.key === "Enter") { event.preventDefault(); load(); }
  });

  if (token()) load();
})();
`;
