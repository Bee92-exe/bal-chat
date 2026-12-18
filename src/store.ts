import Database from "better-sqlite3";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface SessionRecord {
  id: string;
  tokenHash: string;
  createdAt: number;
  lastSeenAt: number;
}

export interface ChatRecord {
  id: string;
  aSession: string;
  bSession: string;
  createdAt: number;
  endedAt: number | null;
  endReason: string | null;
}

export interface MessageRecord {
  id: string;
  chatId: string;
  senderSession: string;
  clientMsgId: string;
  body: string;
  seq: number;
  createdAt: number;
}

export interface BanRecord {
  id: string;
  sessionId: string;
  reason: string;
  createdAt: number;
  expiresAt: number;
}

export interface AppealRecord {
  id: string;
  banId: string;
  sessionId: string;
  text: string;
  status: string;
  createdAt: number;
}

export interface ReportRecord {
  id: string;
  chatId: string;
  reporterSession: string;
  reportedSession: string;
  category: string;
  note: string;
  createdAt: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  a_session TEXT NOT NULL REFERENCES sessions(id),
  b_session TEXT NOT NULL REFERENCES sessions(id),
  created_at INTEGER NOT NULL,
  ended_at INTEGER,
  end_reason TEXT
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  sender_session TEXT NOT NULL REFERENCES sessions(id),
  client_msg_id TEXT NOT NULL,
  body TEXT NOT NULL,
  seq INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(sender_session, client_msg_id),
  UNIQUE(chat_id, seq)
);

CREATE TABLE IF NOT EXISTS strikes (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  tier INTEGER NOT NULL,
  category TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bans (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS appeals (
  id TEXT PRIMARY KEY,
  ban_id TEXT NOT NULL UNIQUE REFERENCES bans(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS blocks (
  blocker_session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  blocked_session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_session, blocked_session)
);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  reporter_session TEXT NOT NULL,
  reported_session TEXT NOT NULL,
  category TEXT NOT NULL,
  note TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS blocked_messages (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  client_msg_id TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, client_msg_id)
);

CREATE INDEX IF NOT EXISTS idx_chats_a ON chats(a_session, ended_at);
CREATE INDEX IF NOT EXISTS idx_chats_b ON chats(b_session, ended_at);
CREATE INDEX IF NOT EXISTS idx_chats_ended ON chats(ended_at);
CREATE INDEX IF NOT EXISTS idx_messages_chat_seq ON messages(chat_id, seq);
CREATE INDEX IF NOT EXISTS idx_strikes_session ON strikes(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_bans_session ON bans(session_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_blocks_blocked ON blocks(blocked_session);
CREATE INDEX IF NOT EXISTS idx_reports_created ON reports(created_at);
`;

const REPORT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const BAN_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function toSession(row: Record<string, unknown>): SessionRecord {
  return {
    id: row.id as string,
    tokenHash: row.token_hash as string,
    createdAt: row.created_at as number,
    lastSeenAt: row.last_seen_at as number
  };
}

function toBan(row: Record<string, unknown>): BanRecord {
  return {
    id: row.id as string,
    sessionId: row.session_id as string,
    reason: row.reason as string,
    createdAt: row.created_at as number,
    expiresAt: row.expires_at as number
  };
}

export class Store {
  readonly db: Database.Database;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }

    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.exec(SCHEMA);
  }

  createSession(now = Date.now()): { session: SessionRecord; token: string } {
    const id = randomUUID();
    const token = randomBytes(32).toString("base64url");
    const tokenHash = hashToken(token);

    this.db
      .prepare("INSERT INTO sessions (id, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?)")
      .run(id, tokenHash, now, now);

    return { session: { id, tokenHash, createdAt: now, lastSeenAt: now }, token };
  }

  findSessionByToken(token: string, now = Date.now()): SessionRecord | undefined {
    const row = this.db
      .prepare("SELECT id, token_hash, created_at, last_seen_at FROM sessions WHERE token_hash = ?")
      .get(hashToken(token)) as Record<string, unknown> | undefined;

    if (!row) return undefined;

    this.touchSession(row.id as string, now);
    return { ...toSession(row), lastSeenAt: now };
  }

  touchSession(sessionId: string, now = Date.now()): void {
    this.db.prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?").run(now, sessionId);
  }

  createChat(aSession: string, bSession: string, now = Date.now()): ChatRecord {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO chats (id, a_session, b_session, created_at) VALUES (?, ?, ?, ?)")
      .run(id, aSession, bSession, now);

    return { id, aSession, bSession, createdAt: now, endedAt: null, endReason: null };
  }

  endChat(chatId: string, reason: string, now = Date.now()): void {
    this.db
      .prepare("UPDATE chats SET ended_at = ?, end_reason = ? WHERE id = ? AND ended_at IS NULL")
      .run(now, reason, chatId);
  }

  endAllActiveChats(reason: string, now = Date.now()): number {
    const result = this.db
      .prepare("UPDATE chats SET ended_at = ?, end_reason = ? WHERE ended_at IS NULL")
      .run(now, reason);
    return result.changes;
  }

  findMessageByClientId(senderSession: string, clientMsgId: string): MessageRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT id, chat_id, sender_session, client_msg_id, body, seq, created_at
         FROM messages WHERE sender_session = ? AND client_msg_id = ?`
      )
      .get(senderSession, clientMsgId) as Record<string, unknown> | undefined;

    if (!row) return undefined;
    return {
      id: row.id as string,
      chatId: row.chat_id as string,
      senderSession: row.sender_session as string,
      clientMsgId: row.client_msg_id as string,
      body: row.body as string,
      seq: row.seq as number,
      createdAt: row.created_at as number
    };
  }

  /**
   * Store a message once per (sender, clientMsgId).
   * A retry returns the original row with duplicate=true. This is the core of safe resend.
   */
  insertMessage(
    chatId: string,
    senderSession: string,
    clientMsgId: string,
    body: string,
    now = Date.now()
  ): { message: MessageRecord; duplicate: boolean } {
    const run = this.db.transaction(() => {
      const existing = this.findMessageByClientId(senderSession, clientMsgId);
      if (existing) return { message: existing, duplicate: true };

      const nextRow = this.db
        .prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS nextSeq FROM messages WHERE chat_id = ?")
        .get(chatId) as { nextSeq: number };

      const message: MessageRecord = {
        id: randomUUID(),
        chatId,
        senderSession,
        clientMsgId,
        body,
        seq: nextRow.nextSeq,
        createdAt: now
      };

      this.db
        .prepare(
          `INSERT INTO messages (id, chat_id, sender_session, client_msg_id, body, seq, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          message.id,
          message.chatId,
          message.senderSession,
          message.clientMsgId,
          message.body,
          message.seq,
          message.createdAt
        );

      return { message, duplicate: false };
    });

    return run();
  }

  getMessages(chatId: string, limit = 500): MessageRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, chat_id, sender_session, client_msg_id, body, seq, created_at
         FROM (
           SELECT id, chat_id, sender_session, client_msg_id, body, seq, created_at
           FROM messages WHERE chat_id = ? ORDER BY seq DESC LIMIT ?
         ) ORDER BY seq ASC`
      )
      .all(chatId, limit) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      id: row.id as string,
      chatId: row.chat_id as string,
      senderSession: row.sender_session as string,
      clientMsgId: row.client_msg_id as string,
      body: row.body as string,
      seq: row.seq as number,
      createdAt: row.created_at as number
    }));
  }

  // --- Safety: strikes, bans, appeals, blocks, reports, settings ------------

  addStrike(sessionId: string, tier: number, category: string, now = Date.now()): string {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO strikes (id, session_id, tier, category, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, sessionId, tier, category, now);
    return id;
  }

  countStrikesSince(sessionId: string, since: number): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM strikes WHERE session_id = ? AND created_at >= ?")
      .get(sessionId, since) as { count: number };
    return row.count;
  }

  createBan(sessionId: string, reason: string, expiresAt: number, now = Date.now()): BanRecord {
    const ban: BanRecord = { id: randomUUID(), sessionId, reason, createdAt: now, expiresAt };
    this.db
      .prepare("INSERT INTO bans (id, session_id, reason, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
      .run(ban.id, ban.sessionId, ban.reason, ban.createdAt, ban.expiresAt);
    return ban;
  }

  getActiveBan(sessionId: string, now = Date.now()): BanRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT id, session_id, reason, created_at, expires_at
         FROM bans WHERE session_id = ? AND expires_at > ?
         ORDER BY expires_at DESC LIMIT 1`
      )
      .get(sessionId, now) as Record<string, unknown> | undefined;
    return row ? toBan(row) : undefined;
  }

  countBansSince(sessionId: string, since: number): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM bans WHERE session_id = ? AND created_at >= ?")
      .get(sessionId, since) as { count: number };
    return row.count;
  }

  getOpenAppeal(banId: string): AppealRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT id, ban_id, session_id, text, status, created_at
         FROM appeals WHERE ban_id = ? LIMIT 1`
      )
      .get(banId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      id: row.id as string,
      banId: row.ban_id as string,
      sessionId: row.session_id as string,
      text: row.text as string,
      status: row.status as string,
      createdAt: row.created_at as number
    };
  }

  createAppeal(banId: string, sessionId: string, text: string, now = Date.now()): AppealRecord {
    const appeal: AppealRecord = {
      id: randomUUID(),
      banId,
      sessionId,
      text,
      status: "open",
      createdAt: now
    };
    this.db
      .prepare("INSERT INTO appeals (id, ban_id, session_id, text, status, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(appeal.id, appeal.banId, appeal.sessionId, appeal.text, appeal.status, appeal.createdAt);
    return appeal;
  }

  /**
   * Remember a moderation rejection per (session, clientMsgId) so a retried
   * blocked message replays the same reply instead of adding another strike.
   */
  insertBlockedMessage(sessionId: string, clientMsgId: string, message: string, now = Date.now()): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO blocked_messages (session_id, client_msg_id, message, created_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(sessionId, clientMsgId, message, now);
  }

  findBlockedMessage(sessionId: string, clientMsgId: string): { message: string } | undefined {
    const row = this.db
      .prepare("SELECT message FROM blocked_messages WHERE session_id = ? AND client_msg_id = ?")
      .get(sessionId, clientMsgId) as { message: string } | undefined;
    return row ? { message: row.message } : undefined;
  }

  addBlock(blockerSession: string, blockedSession: string, now = Date.now()): void {
    if (blockerSession === blockedSession) return;
    this.db
      .prepare("INSERT OR IGNORE INTO blocks (blocker_session, blocked_session, created_at) VALUES (?, ?, ?)")
      .run(blockerSession, blockedSession, now);
  }

  isBlockedEither(aSession: string, bSession: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS hit FROM blocks
         WHERE (blocker_session = ? AND blocked_session = ?)
            OR (blocker_session = ? AND blocked_session = ?)
         LIMIT 1`
      )
      .get(aSession, bSession, bSession, aSession);
    return row !== undefined;
  }

  addReport(
    report: Omit<ReportRecord, "id" | "createdAt">,
    now = Date.now()
  ): ReportRecord {
    const record: ReportRecord = { id: randomUUID(), ...report, createdAt: now };
    this.db
      .prepare(
        `INSERT INTO reports (id, chat_id, reporter_session, reported_session, category, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        record.chatId,
        record.reporterSession,
        record.reportedSession,
        record.category,
        record.note,
        record.createdAt
      );
    return record;
  }

  /**
   * Store the report and the block in one transaction, so a report can never
   * exist without the no-rematch rule that goes with it.
   */
  addReportWithBlock(
    report: Omit<ReportRecord, "id" | "createdAt">,
    blockerSession: string,
    blockedSession: string,
    now = Date.now()
  ): ReportRecord {
    const run = this.db.transaction(() => {
      const record = this.addReport(report, now);
      this.addBlock(blockerSession, blockedSession, now);
      return record;
    });
    return run();
  }

  getSettings(): Record<string, string> {
    const rows = this.db.prepare("SELECT key, value FROM settings").all() as Array<{
      key: string;
      value: string;
    }>;
    return Object.fromEntries(rows.map((row) => [row.key, row.value]));
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      )
      .run(key, value);
  }

  /**
   * Delete ended chats older than the cutoff, then stale sessions and their safety rows.
   * Reports and pause history use their own retention windows (30 days), and sessions
   * with a live connection are never deleted. Returns chats removed.
   */
  cleanup(cutoff: number, liveSessionIds: readonly string[] = []): number {
    const now = Date.now();
    const run = this.db.transaction(() => {
      const removed = this.db.prepare("DELETE FROM chats WHERE ended_at IS NOT NULL AND ended_at < ?").run(cutoff);
      // Pause history backs the 30-day escalation window, so keep expired pauses for that long.
      this.db.prepare("DELETE FROM bans WHERE expires_at < ?").run(now - BAN_KEEP_MS);
      this.db.prepare("DELETE FROM reports WHERE created_at < ?").run(now - REPORT_KEEP_MS);

      const live = [...new Set(liveSessionIds)];
      const liveClause = live.length > 0 ? `AND id NOT IN (${live.map(() => "?").join(", ")})` : "";
      this.db
        .prepare(
          `DELETE FROM sessions
           WHERE last_seen_at < ?
             AND id NOT IN (SELECT a_session FROM chats UNION SELECT b_session FROM chats)
             AND id NOT IN (SELECT session_id FROM bans)
             ${liveClause}`
        )
        .run(cutoff, ...live);
      return removed.changes;
    });

    return run();
  }

  close(): void {
    this.db.close();
  }
}
