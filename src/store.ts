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
  aSeat: string | null;
  bSeat: string | null;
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

export interface SeatRecord {
  id: string;
  createdAt: number;
  lastSeenAt: number;
}

export interface SessionRecordWithSeat extends SessionRecord {
  seatId: string | null;
  seatTokenHash: string | null;
}

export interface ReportSnapshotEntry {
  seq: number;
  from: "reporter" | "reported";
  text: string;
}

export interface ReportRecord {
  id: string;
  chatId: string;
  reporterSession: string;
  reportedSession: string;
  reporterSeat?: string;
  reportedSeat?: string;
  category: string;
  note: string;
  snapshot?: ReportSnapshotEntry[] | null;
  createdAt: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS seats (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS seat_tokens (
  token_hash TEXT PRIMARY KEY,
  seat_id TEXT NOT NULL REFERENCES seats(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS backup_codes (
  seat_id TEXT PRIMARY KEY REFERENCES seats(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS friend_requests (
  from_seat TEXT NOT NULL REFERENCES seats(id) ON DELETE CASCADE,
  to_seat TEXT NOT NULL REFERENCES seats(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (from_seat, to_seat)
);

CREATE TABLE IF NOT EXISTS friendships (
  a_seat TEXT NOT NULL REFERENCES seats(id) ON DELETE CASCADE,
  b_seat TEXT NOT NULL REFERENCES seats(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (a_seat, b_seat)
);

CREATE TABLE IF NOT EXISTS friend_invites (
  from_seat TEXT NOT NULL REFERENCES seats(id) ON DELETE CASCADE,
  to_seat TEXT NOT NULL REFERENCES seats(id) ON DELETE CASCADE,
  from_session TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (from_seat, to_seat)
);

CREATE TABLE IF NOT EXISTS friend_removals (
  seat_id TEXT NOT NULL REFERENCES seats(id) ON DELETE CASCADE,
  friend_seat TEXT NOT NULL REFERENCES seats(id) ON DELETE CASCADE,
  removed_at INTEGER NOT NULL,
  PRIMARY KEY (seat_id, friend_seat)
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  seat_id TEXT REFERENCES seats(id),
  seat_token_hash TEXT,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  a_session TEXT NOT NULL REFERENCES sessions(id),
  b_session TEXT NOT NULL REFERENCES sessions(id),
  a_seat TEXT,
  b_seat TEXT,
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
  seat_id TEXT,
  tier INTEGER NOT NULL,
  category TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bans (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seat_id TEXT,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS seat_blocks (
  blocker_seat TEXT NOT NULL REFERENCES seats(id) ON DELETE CASCADE,
  blocked_seat TEXT NOT NULL REFERENCES seats(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_seat, blocked_seat)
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
  reporter_seat TEXT,
  reported_seat TEXT,
  category TEXT NOT NULL,
  note TEXT NOT NULL,
  snapshot TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  name TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_metrics (
  day TEXT NOT NULL,
  name TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (day, name)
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
CREATE INDEX IF NOT EXISTS idx_chats_ended_id ON chats(ended_at, id);
CREATE INDEX IF NOT EXISTS idx_messages_chat_seq ON messages(chat_id, seq);
CREATE INDEX IF NOT EXISTS idx_strikes_session ON strikes(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_bans_session ON bans(session_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_bans_expires ON bans(expires_at, id);
CREATE INDEX IF NOT EXISTS idx_blocks_blocker_seat ON seat_blocks(blocker_seat);
CREATE INDEX IF NOT EXISTS idx_blocks_blocked ON blocks(blocked_session);
CREATE INDEX IF NOT EXISTS idx_reports_created ON reports(created_at);
CREATE INDEX IF NOT EXISTS idx_reports_created_id ON reports(created_at, id);
CREATE INDEX IF NOT EXISTS idx_seat_tokens_seat ON seat_tokens(seat_id);
CREATE INDEX IF NOT EXISTS idx_friend_requests_to ON friend_requests(to_seat);
CREATE INDEX IF NOT EXISTS idx_friendships_b ON friendships(b_seat);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);
CREATE INDEX IF NOT EXISTS idx_reports_reported ON reports(reported_session, created_at);
CREATE INDEX IF NOT EXISTS idx_sessions_last_seen ON sessions(last_seen_at);
CREATE INDEX IF NOT EXISTS idx_seats_last_seen ON seats(last_seen_at);
`;

const REPORT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
export const REPORT_SNAPSHOT_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const BAN_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** Rows deleted per table in one cleanup step. Keeps each transaction short. */
export const CLEANUP_BATCH_SIZE = 500;
/**
 * Verification restarts allowed for seat rebinds alone. Ordinary rebinds
 * during every pass must not keep one cutoff alive for ever (the caller
 * skips later runs while this one is unfinished, so newer expiries would
 * never enter a cutoff): after this many restarts the run finishes and
 * any seat released too late for its cursor is caught by the next run's
 * fresh cutoff instead.
 */
const MAX_CLEANUP_VERSION_RESTARTS = 3;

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

function toSeat(row: Record<string, unknown>): SeatRecord {
  return {
    id: row.id as string,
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

interface CleanupPass {
  cutoff: number;
  sessionCursor: { lastSeenAt: number; rowid: number } | null;
  sessionComplete: boolean;
  seatCursor: { lastSeenAt: number; rowid: number } | null;
  seatComplete: boolean;
  changed: boolean;
  // A verification pass re-walks both scans in bounded steps after a
  // pass that deleted rows or saw a reference change. It only counts
  // when the reference version stayed put for the whole pass.
  verification: boolean;
  versionAtStart: number;
  // Restarts caused only by a reference-version change during a
  // deletion-free verification pass; bounded so continual rebinds
  // cannot restart verification without limit.
  versionRestarts: number;
}

export class Store {
  readonly db: Database.Database;
  // State for one cleanupStep pass. Keyset cursors resume after the last
  // candidate examined, so retained (protected) sessions and seats are
  // visited once per pass instead of being rescanned for every batch.
  // Each scan keeps its own completed flag until both finish: resetting a
  // finished scan would restart it while the other still runs. `changed`
  // records any deletion during the pass; deletions can release references
  // to candidates already examined, so a pass that changed anything is
  // followed by one more pass before cleanup reports done.
  private cleanupPass: CleanupPass | null = null;
  // Bumped when a session rebinds to a different seat, which can release
  // the old seat after a cleanup cursor has already passed it. Cleanup
  // compares it across a pass instead of rescanning retained rows in
  // one unbounded final check.
  private referenceVersion = 0;

  /**
   * Point persisted timestamps at the same time source the service uses for
   * decisions about them (report windows, friend-removal undo). ChatService
   * calls this when a clock is injected, so the two can never disagree.
   */
  useClock(nowFn: () => number): void {
    this.nowFn = nowFn;
  }

  constructor(dbPath: string, private nowFn: () => number = () => Date.now()) {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }

    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.exec(SCHEMA);

    // Migrations run in one transaction so identity mapping and safety history stay in step.
    const migrate = this.db.transaction(() => {
      const hasColumn = (columns: Array<{ name: string }>, name: string): boolean =>
        columns.some((column) => column.name === name);

      // Databases made before Phase 3 have a sessions table without seat_id.
      const sessionColumns = this.db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>;
      if (!hasColumn(sessionColumns, "seat_id")) {
        this.db.exec("ALTER TABLE sessions ADD COLUMN seat_id TEXT REFERENCES seats(id)");
      }
      if (!hasColumn(sessionColumns, "seat_token_hash")) {
        this.db.exec("ALTER TABLE sessions ADD COLUMN seat_token_hash TEXT");
      }

      // Give every session without a seat its own seat before safety rows are backfilled,
      // so old strikes, pauses, and reports follow the session token when it reconnects.
      const seatless = this.db
        .prepare("SELECT id, created_at, last_seen_at FROM sessions WHERE seat_id IS NULL")
        .all() as Array<{ id: string; created_at: number; last_seen_at: number }>;
      for (const row of seatless) {
        const seatId = randomUUID();
        this.db
          .prepare("INSERT INTO seats (id, created_at, last_seen_at) VALUES (?, ?, ?)")
          .run(seatId, row.created_at, row.last_seen_at);
        this.db.prepare("UPDATE sessions SET seat_id = ? WHERE id = ?").run(seatId, row.id);
      }

      // Safety rows follow the seat now, so pauses and blocks carry across tabs.
      for (const table of ["strikes", "bans"]) {
        const tableColumns = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
        if (!hasColumn(tableColumns, "seat_id")) {
          this.db.exec(`ALTER TABLE ${table} ADD COLUMN seat_id TEXT`);
        }
        this.db.exec(
          `UPDATE ${table} SET seat_id = (SELECT seat_id FROM sessions WHERE sessions.id = ${table}.session_id) WHERE seat_id IS NULL`
        );
      }
      // Seat-leading indexes cover isBanned, countStrikesSince, and countBansSince.
      // Seat cleanup checks EXISTS (SELECT 1 FROM sessions WHERE seat_id = ?)
      // per candidate; index it so retained seats do not rescan sessions.
      // Created here, after the seat_id column migration above, so old
      // databases without the column still open.
      this.db.exec("CREATE INDEX IF NOT EXISTS idx_sessions_seat ON sessions(seat_id)");
      this.db.exec("CREATE INDEX IF NOT EXISTS idx_bans_seat ON bans(seat_id, expires_at)");
      this.db.exec("CREATE INDEX IF NOT EXISTS idx_bans_seat_created ON bans(seat_id, created_at)");
      this.db.exec("CREATE INDEX IF NOT EXISTS idx_strikes_seat ON strikes(seat_id, created_at)");

      // Reports remember seats, so auto-pause counts different seats, not sessions.
      const reportColumns = this.db.prepare("PRAGMA table_info(reports)").all() as Array<{ name: string }>;
      if (!hasColumn(reportColumns, "reporter_seat")) {
        this.db.exec("ALTER TABLE reports ADD COLUMN reporter_seat TEXT");
      }
      if (!hasColumn(reportColumns, "reported_seat")) {
        this.db.exec("ALTER TABLE reports ADD COLUMN reported_seat TEXT");
      }
      if (!hasColumn(reportColumns, "snapshot")) {
        this.db.exec("ALTER TABLE reports ADD COLUMN snapshot TEXT");
      }
      this.db.exec(
        `UPDATE reports SET
           reporter_seat = COALESCE((SELECT seat_id FROM sessions WHERE sessions.id = reports.reporter_session), reporter_session),
           reported_seat = COALESCE((SELECT seat_id FROM sessions WHERE sessions.id = reports.reported_session), reported_session)
         WHERE reporter_seat IS NULL OR reported_seat IS NULL`
      );
      // The index needs reported_seat, so create it after the column migration above.
      this.db.exec("CREATE INDEX IF NOT EXISTS idx_reports_reported_seat ON reports(reported_seat, created_at)");

      // Chats remember the seats that took part, so a later seat change does not rewrite history.
      const chatColumns = this.db.prepare("PRAGMA table_info(chats)").all() as Array<{ name: string }>;
      if (!hasColumn(chatColumns, "a_seat")) this.db.exec("ALTER TABLE chats ADD COLUMN a_seat TEXT");
      if (!hasColumn(chatColumns, "b_seat")) this.db.exec("ALTER TABLE chats ADD COLUMN b_seat TEXT");
      this.db.exec(
        `UPDATE chats SET
           a_seat = COALESCE(a_seat, (SELECT seat_id FROM sessions WHERE sessions.id = chats.a_session)),
           b_seat = COALESCE(b_seat, (SELECT seat_id FROM sessions WHERE sessions.id = chats.b_session))
         WHERE a_seat IS NULL OR b_seat IS NULL`
      );
      // Both seat orders are indexed so recent-partner lookups do not scan the chat table.
      this.db.exec(
        "CREATE INDEX IF NOT EXISTS idx_chats_seats_ab ON chats(a_seat, b_seat, created_at)"
      );
      this.db.exec(
        "CREATE INDEX IF NOT EXISTS idx_chats_seats_ba ON chats(b_seat, a_seat, created_at)"
      );

      // Blocks made before seats keep blocking across tabs after the upgrade.
      // This runs once: later opens must not re-map old blocks to seats a session moved to.
      const blocksMigrated = this.db
        .prepare("SELECT 1 AS hit FROM schema_migrations WHERE name = 'blocks_to_seat_blocks'")
        .get();
      if (blocksMigrated === undefined) {
        this.db.exec(
          `INSERT OR IGNORE INTO seat_blocks (blocker_seat, blocked_seat, created_at)
           SELECT blocker.seat_id, blocked.seat_id, blocks.created_at
           FROM blocks
           JOIN sessions blocker ON blocker.id = blocks.blocker_session
           JOIN sessions blocked ON blocked.id = blocks.blocked_session
           WHERE blocker.seat_id IS NOT NULL
             AND blocked.seat_id IS NOT NULL
             AND blocker.seat_id != blocked.seat_id`
        );
        this.db
          .prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)")
          .run("blocks_to_seat_blocks", this.nowFn());
      }

      // Invites remember the tab that sent them, so acceptance resolves to that tab.
      const inviteColumns = this.db.prepare("PRAGMA table_info(friend_invites)").all() as Array<{ name: string }>;
      if (!hasColumn(inviteColumns, "from_session")) {
        this.db.exec("ALTER TABLE friend_invites ADD COLUMN from_session TEXT");
      }
    });
    migrate();
  }

  createSession(now = this.nowFn()): { session: SessionRecord; token: string } {
    const id = randomUUID();
    const token = randomBytes(32).toString("base64url");
    const tokenHash = hashToken(token);

    this.db
      .prepare("INSERT INTO sessions (id, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?)")
      .run(id, tokenHash, now, now);

    return { session: { id, tokenHash, createdAt: now, lastSeenAt: now }, token };
  }

  findSessionByToken(token: string, now = this.nowFn()): SessionRecord | undefined {
    const row = this.db
      .prepare("SELECT id, token_hash, created_at, last_seen_at FROM sessions WHERE token_hash = ?")
      .get(hashToken(token)) as Record<string, unknown> | undefined;

    if (!row) return undefined;

    this.touchSession(row.id as string, now);
    return { ...toSession(row), lastSeenAt: now };
  }

  touchSession(sessionId: string, now = this.nowFn()): void {
    this.db.prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?").run(now, sessionId);
  }

  getSession(sessionId: string): SessionRecordWithSeat | undefined {
    const row = this.db
      .prepare(
        "SELECT id, token_hash, seat_id, seat_token_hash, created_at, last_seen_at FROM sessions WHERE id = ?"
      )
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      ...toSession(row),
      seatId: (row.seat_id as string | null) ?? null,
      seatTokenHash: (row.seat_token_hash as string | null) ?? null
    };
  }

  setSessionSeat(sessionId: string, seatId: string, seatToken?: string): void {
    const current = this.db
      .prepare("SELECT seat_id FROM sessions WHERE id = ?")
      .get(sessionId) as { seat_id: string | null } | undefined;
    this.db
      .prepare("UPDATE sessions SET seat_id = ?, seat_token_hash = ? WHERE id = ?")
      .run(seatId, seatToken ? hashToken(seatToken) : null, sessionId);
    // Only a rebind releases an old seat cleanup may have passed. A first
    // assignment (seat_id NULL) releases nothing, so it must not restart
    // verification passes under a steady stream of new sessions.
    if (current && current.seat_id !== null && current.seat_id !== seatId) {
      this.referenceVersion += 1;
    }
  }

  // --- Comfort: seats, backup codes, friends --------------------------------

  /** A seat is the long-lived identity behind a browser. Sessions are tabs. */
  createSeat(now = this.nowFn()): { seat: SeatRecord; token: string } {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO seats (id, created_at, last_seen_at) VALUES (?, ?, ?)")
      .run(id, now, now);
    const token = this.addSeatToken(id, now);
    return { seat: { id, createdAt: now, lastSeenAt: now }, token };
  }

  addSeatToken(seatId: string, now = this.nowFn()): string {
    const token = randomBytes(32).toString("base64url");
    this.db
      .prepare("INSERT INTO seat_tokens (token_hash, seat_id, created_at) VALUES (?, ?, ?)")
      .run(hashToken(token), seatId, now);
    return token;
  }

  getSeat(seatId: string): SeatRecord | undefined {
    const row = this.db
      .prepare("SELECT id, created_at, last_seen_at FROM seats WHERE id = ?")
      .get(seatId) as Record<string, unknown> | undefined;
    return row ? toSeat(row) : undefined;
  }

  findSeatByToken(token: string, now = this.nowFn()): SeatRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT seats.id, seats.created_at, seats.last_seen_at
         FROM seat_tokens JOIN seats ON seats.id = seat_tokens.seat_id
         WHERE seat_tokens.token_hash = ?`
      )
      .get(hashToken(token)) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    this.touchSeat(row.id as string, now);
    return { ...toSeat(row), lastSeenAt: now };
  }

  touchSeat(seatId: string, now = this.nowFn()): void {
    this.db.prepare("UPDATE seats SET last_seen_at = ? WHERE id = ?").run(now, seatId);
  }

  /**
   * Remove every seat token except the one this device keeps, and revoke the seat
   * from sessions bound to the removed tokens. A revoked session that reconnects
   * starts on a fresh seat instead of receiving a new token for the old one.
   */
  revokeOtherSeatTokens(seatId: string, keepToken: string): number {
    const keepHash = hashToken(keepToken);
    const run = this.db.transaction(() => {
      const result = this.db
        .prepare("DELETE FROM seat_tokens WHERE seat_id = ? AND token_hash != ?")
        .run(seatId, keepHash);
      this.db
        .prepare(
          `UPDATE sessions SET seat_id = NULL, seat_token_hash = NULL
           WHERE seat_id = ? AND (seat_token_hash IS NULL OR seat_token_hash != ?)`
        )
        .run(seatId, keepHash);
      return result.changes;
    });
    return run();
  }

  setBackupCode(seatId: string, codeHash: string, now = this.nowFn()): void {
    this.db
      .prepare(
        `INSERT INTO backup_codes (seat_id, code_hash, created_at) VALUES (?, ?, ?)
         ON CONFLICT(seat_id) DO UPDATE SET code_hash = excluded.code_hash, created_at = excluded.created_at`
      )
      .run(seatId, codeHash, now);
  }

  getBackupCodeHash(seatId: string): string | undefined {
    const row = this.db
      .prepare("SELECT code_hash FROM backup_codes WHERE seat_id = ?")
      .get(seatId) as { code_hash: string } | undefined;
    return row?.code_hash;
  }

  deleteBackupCode(seatId: string): void {
    this.db.prepare("DELETE FROM backup_codes WHERE seat_id = ?").run(seatId);
  }

  findSeatByBackupCodeHash(codeHash: string): SeatRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT seats.id, seats.created_at, seats.last_seen_at
         FROM backup_codes JOIN seats ON seats.id = backup_codes.seat_id
         WHERE backup_codes.code_hash = ?`
      )
      .get(codeHash) as Record<string, unknown> | undefined;
    return row ? toSeat(row) : undefined;
  }

  addFriendRequest(fromSeat: string, toSeat: string, now = this.nowFn()): void {
    if (fromSeat === toSeat) return;
    this.db
      .prepare(
        "INSERT OR IGNORE INTO friend_requests (from_seat, to_seat, created_at) VALUES (?, ?, ?)"
      )
      .run(fromSeat, toSeat, now);
  }

  hasFriendRequest(fromSeat: string, toSeat: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS hit FROM friend_requests WHERE from_seat = ? AND to_seat = ?")
      .get(fromSeat, toSeat);
    return row !== undefined;
  }

  deleteFriendRequest(fromSeat: string, toSeat: string): void {
    this.db
      .prepare("DELETE FROM friend_requests WHERE from_seat = ? AND to_seat = ?")
      .run(fromSeat, toSeat);
  }

  deleteFriendRequestsBetween(aSeat: string, bSeat: string): void {
    this.db
      .prepare(
        `DELETE FROM friend_requests
         WHERE (from_seat = ? AND to_seat = ?) OR (from_seat = ? AND to_seat = ?)`
      )
      .run(aSeat, bSeat, bSeat, aSeat);
  }

  getIncomingFriendRequests(seatId: string): string[] {
    const rows = this.db
      .prepare("SELECT from_seat FROM friend_requests WHERE to_seat = ? ORDER BY created_at ASC")
      .all(seatId) as Array<{ from_seat: string }>;
    return rows.map((row) => row.from_seat);
  }

  getOutgoingFriendRequests(seatId: string): string[] {
    const rows = this.db
      .prepare("SELECT to_seat FROM friend_requests WHERE from_seat = ? ORDER BY created_at ASC")
      .all(seatId) as Array<{ to_seat: string }>;
    return rows.map((row) => row.to_seat);
  }

  addFriendship(aSeat: string, bSeat: string, now = this.nowFn()): void {
    if (aSeat === bSeat) return;
    const [first, second] = aSeat < bSeat ? [aSeat, bSeat] : [bSeat, aSeat];
    this.db
      .prepare("INSERT OR IGNORE INTO friendships (a_seat, b_seat, created_at) VALUES (?, ?, ?)")
      .run(first, second, now);
  }

  areFriends(aSeat: string, bSeat: string): boolean {
    const [first, second] = aSeat < bSeat ? [aSeat, bSeat] : [bSeat, aSeat];
    const row = this.db
      .prepare("SELECT 1 AS hit FROM friendships WHERE a_seat = ? AND b_seat = ?")
      .get(first, second);
    return row !== undefined;
  }

  removeFriendship(aSeat: string, bSeat: string): void {
    const [first, second] = aSeat < bSeat ? [aSeat, bSeat] : [bSeat, aSeat];
    this.db
      .prepare("DELETE FROM friendships WHERE a_seat = ? AND b_seat = ?")
      .run(first, second);
  }

  addFriendInvite(fromSeat: string, toSeat: string, fromSession: string | null = null, now = this.nowFn()): void {
    if (fromSeat === toSeat) return;
    this.db
      .prepare(
        `INSERT INTO friend_invites (from_seat, to_seat, from_session, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(from_seat, to_seat) DO UPDATE SET from_session = excluded.from_session, created_at = excluded.created_at`
      )
      .run(fromSeat, toSeat, fromSession, now);
  }

  getFriendInvite(fromSeat: string, toSeat: string): { fromSession: string | null } | undefined {
    const row = this.db
      .prepare("SELECT from_session FROM friend_invites WHERE from_seat = ? AND to_seat = ?")
      .get(fromSeat, toSeat) as { from_session: string | null } | undefined;
    return row ? { fromSession: row.from_session ?? null } : undefined;
  }

  hasFriendInvite(fromSeat: string, toSeat: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS hit FROM friend_invites WHERE from_seat = ? AND to_seat = ?")
      .get(fromSeat, toSeat);
    return row !== undefined;
  }

  deleteFriendInvite(fromSeat: string, toSeat: string): void {
    this.db
      .prepare("DELETE FROM friend_invites WHERE from_seat = ? AND to_seat = ?")
      .run(fromSeat, toSeat);
  }

  deleteFriendInvitesBetween(aSeat: string, bSeat: string): void {
    this.db
      .prepare(
        `DELETE FROM friend_invites
         WHERE (from_seat = ? AND to_seat = ?) OR (from_seat = ? AND to_seat = ?)`
      )
      .run(aSeat, bSeat, bSeat, aSeat);
  }

  getIncomingFriendInvites(seatId: string): string[] {
    const rows = this.db
      .prepare("SELECT from_seat FROM friend_invites WHERE to_seat = ? ORDER BY created_at ASC")
      .all(seatId) as Array<{ from_seat: string }>;
    return rows.map((row) => row.from_seat);
  }

  /** Only the seat that removed the friend may undo it. */
  recordFriendRemoval(seatId: string, friendSeat: string, now = this.nowFn()): void {
    this.db
      .prepare(
        `INSERT INTO friend_removals (seat_id, friend_seat, removed_at) VALUES (?, ?, ?)
         ON CONFLICT(seat_id, friend_seat) DO UPDATE SET removed_at = excluded.removed_at`
      )
      .run(seatId, friendSeat, now);
  }

  getRecentFriendRemoval(seatId: string, friendSeat: string, since: number): boolean {
    const row = this.db
      .prepare(
        "SELECT 1 AS hit FROM friend_removals WHERE seat_id = ? AND friend_seat = ? AND removed_at >= ?"
      )
      .get(seatId, friendSeat, since);
    return row !== undefined;
  }

  clearFriendRemovals(aSeat: string, bSeat: string): void {
    this.db
      .prepare(
        `DELETE FROM friend_removals
         WHERE (seat_id = ? AND friend_seat = ?) OR (seat_id = ? AND friend_seat = ?)`
      )
      .run(aSeat, bSeat, bSeat, aSeat);
  }

  getFriendSeatIds(seatId: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT CASE WHEN a_seat = ? THEN b_seat ELSE a_seat END AS friend_id
         FROM friendships WHERE a_seat = ? OR b_seat = ?`
      )
      .all(seatId, seatId, seatId) as Array<{ friend_id: string }>;
    return rows.map((row) => row.friend_id);
  }

  createChat(aSession: string, bSession: string, aSeat: string | null = null, bSeat: string | null = null, now = this.nowFn()): ChatRecord {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO chats (id, a_session, b_session, a_seat, b_seat, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, aSession, bSession, aSeat, bSeat, now);

    return { id, aSession, bSession, aSeat, bSeat, createdAt: now, endedAt: null, endReason: null };
  }

  endChat(chatId: string, reason: string, now = this.nowFn()): void {
    this.db
      .prepare("UPDATE chats SET ended_at = ?, end_reason = ? WHERE id = ? AND ended_at IS NULL")
      .run(now, reason, chatId);
  }

  endAllActiveChats(reason: string, now = this.nowFn()): number {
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
  /** Store a group of messages in one transaction. Used by the write queue. */
  insertMessagesBatch(
    items: Array<{
      chatId: string;
      senderSession: string;
      clientMsgId: string;
      body: string;
      now: number;
    }>
  ): Array<{ message: MessageRecord; duplicate: boolean }> {
    const run = this.db.transaction((batch: typeof items) =>
      batch.map((item) =>
        this.insertMessage(item.chatId, item.senderSession, item.clientMsgId, item.body, item.now)
      )
    );
    return run(items);
  }

  insertMessage(
    chatId: string,
    senderSession: string,
    clientMsgId: string,
    body: string,
    now = this.nowFn()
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

  /** Safety rows belong to the seat, so a new tab does not reset strikes or pauses. */
  addStrike(sessionId: string, seatId: string, tier: number, category: string, now = this.nowFn()): string {
    const id = randomUUID();
    this.db
      .prepare(
        "INSERT INTO strikes (id, session_id, seat_id, tier, category, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .run(id, sessionId, seatId, tier, category, now);
    return id;
  }

  countStrikesSince(seatId: string, since: number): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM strikes WHERE seat_id = ? AND created_at >= ?")
      .get(seatId, since) as { count: number };
    return row.count;
  }

  createBan(sessionId: string, seatId: string, reason: string, expiresAt: number, now = this.nowFn()): BanRecord {
    const ban: BanRecord = { id: randomUUID(), sessionId, reason, createdAt: now, expiresAt };
    this.db
      .prepare(
        "INSERT INTO bans (id, session_id, seat_id, reason, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .run(ban.id, ban.sessionId, seatId, ban.reason, ban.createdAt, ban.expiresAt);
    return ban;
  }

  getActiveBan(seatId: string, now = this.nowFn()): BanRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT id, session_id, reason, created_at, expires_at
         FROM bans WHERE seat_id = ? AND expires_at > ?
         ORDER BY expires_at DESC LIMIT 1`
      )
      .get(seatId, now) as Record<string, unknown> | undefined;
    return row ? toBan(row) : undefined;
  }

  countBansSince(seatId: string, since: number): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM bans WHERE seat_id = ? AND created_at >= ?")
      .get(seatId, since) as { count: number };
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

  createAppeal(banId: string, sessionId: string, text: string, now = this.nowFn()): AppealRecord {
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
  insertBlockedMessage(sessionId: string, clientMsgId: string, message: string, now = this.nowFn()): void {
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

  addBlock(blockerSession: string, blockedSession: string, now = this.nowFn()): void {
    if (blockerSession === blockedSession) return;
    this.db
      .prepare("INSERT OR IGNORE INTO blocks (blocker_session, blocked_session, created_at) VALUES (?, ?, ?)")
      .run(blockerSession, blockedSession, now);
  }

  addSeatBlock(blockerSeat: string, blockedSeat: string, now = this.nowFn()): void {
    if (blockerSeat === blockedSeat) return;
    this.db
      .prepare(
        `INSERT OR IGNORE INTO seat_blocks (blocker_seat, blocked_seat, created_at)
         VALUES (?, ?, ?)`
      )
      .run(blockerSeat, blockedSeat, now);
  }

  getSeatIdForSession(sessionId: string): string | null {
    const row = this.db.prepare("SELECT seat_id FROM sessions WHERE id = ?").get(sessionId) as
      | { seat_id: string | null }
      | undefined;
    return row?.seat_id ?? null;
  }

  isSeatBlockedEither(aSeat: string, bSeat: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS hit FROM seat_blocks
         WHERE (blocker_seat = ? AND blocked_seat = ?)
            OR (blocker_seat = ? AND blocked_seat = ?)
         LIMIT 1`
      )
      .get(aSeat, bSeat, bSeat, aSeat);
    return row !== undefined;
  }

  isBlockedEither(aSession: string, bSession: string): boolean {
    const leg = this.db
      .prepare(
        `SELECT 1 AS hit FROM blocks
         WHERE (blocker_session = ? AND blocked_session = ?)
            OR (blocker_session = ? AND blocked_session = ?)
         LIMIT 1`
      )
      .get(aSession, bSession, bSession, aSession);
    if (leg !== undefined) return true;

    const aSeat = this.getSeatIdForSession(aSession);
    const bSeat = this.getSeatIdForSession(bSession);
    if (!aSeat || !bSeat) return false;
    return this.isSeatBlockedEither(aSeat, bSeat);
  }

  addReport(
    report: Omit<ReportRecord, "id" | "createdAt">,
    now = this.nowFn()
  ): ReportRecord {
    const record: ReportRecord = { id: randomUUID(), ...report, createdAt: now };
    // Prefer the seats captured by the caller (the chat's seats). Older callers
    // that pass only session ids fall back to the session's current seat.
    const reporterSeat =
      record.reporterSeat ?? this.getSeatIdForSession(record.reporterSession) ?? record.reporterSession;
    const reportedSeat =
      record.reportedSeat ?? this.getSeatIdForSession(record.reportedSession) ?? record.reportedSession;
    const snapshot =
      record.snapshot && record.snapshot.length > 0 ? JSON.stringify(record.snapshot) : null;
    this.db
      .prepare(
        `INSERT INTO reports (id, chat_id, reporter_session, reported_session, reporter_seat, reported_seat, category, note, snapshot, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        record.chatId,
        record.reporterSession,
        record.reportedSession,
        reporterSeat,
        reportedSeat,
        record.category,
        record.note,
        snapshot,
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
    now = this.nowFn()
  ): ReportRecord {
    const run = this.db.transaction(() => {
      const record = this.addReport(report, now);
      this.addBlock(blockerSession, blockedSession, now);
      const blockerSeat = record.reporterSeat ?? this.getSeatIdForSession(blockerSession);
      const blockedSeat = record.reportedSeat ?? this.getSeatIdForSession(blockedSession);
      if (blockerSeat && blockedSeat) this.addSeatBlock(blockerSeat, blockedSeat, now);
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

  countActiveBans(now = this.nowFn()): number {
    const row = this.db
      .prepare("SELECT COUNT(DISTINCT COALESCE(seat_id, session_id)) AS count FROM bans WHERE expires_at > ?")
      .get(now) as { count: number };
    return row.count;
  }

  getReports(limit = 100): Array<{
    id: string;
    chatId: string;
    reporterSession: string;
    reportedSession: string;
    category: string;
    note: string;
    snapshot: ReportSnapshotEntry[] | null;
    createdAt: number;
  }> {
    const rows = this.db
      .prepare(
        `SELECT id, chat_id, reporter_session, reported_session, category, note, snapshot, created_at
         FROM reports ORDER BY created_at DESC LIMIT ?`
      )
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => {
      let snapshot: ReportSnapshotEntry[] | null = null;
      if (typeof row.snapshot === "string" && row.snapshot.length > 0) {
        try {
          const parsed: unknown = JSON.parse(row.snapshot);
          if (Array.isArray(parsed)) {
            const entries = parsed.filter(
              (entry): entry is ReportSnapshotEntry =>
                typeof entry === "object" &&
                entry !== null &&
                typeof (entry as ReportSnapshotEntry).seq === "number" &&
                ((entry as ReportSnapshotEntry).from === "reporter" ||
                  (entry as ReportSnapshotEntry).from === "reported") &&
                typeof (entry as ReportSnapshotEntry).text === "string"
            );
            snapshot = entries.length > 0 ? entries : null;
          }
        } catch {
          snapshot = null;
        }
      }
      return {
        id: row.id as string,
        chatId: row.chat_id as string,
        reporterSession: row.reporter_session as string,
        reportedSession: row.reported_session as string,
        category: row.category as string,
        note: row.note as string,
        snapshot,
        createdAt: row.created_at as number
      };
    });
  }

  getAppeals(status?: string, limit = 100): Array<{
    id: string;
    banId: string;
    sessionId: string;
    seatId: string | null;
    text: string;
    status: string;
    reason: string;
    until: number;
    createdAt: number;
  }> {
    const rows = this.db
      .prepare(
        `SELECT appeals.id, appeals.ban_id, appeals.session_id, appeals.text, appeals.status,
                appeals.created_at, bans.seat_id, bans.reason, bans.expires_at
         FROM appeals JOIN bans ON bans.id = appeals.ban_id
         WHERE (? IS NULL OR appeals.status = ?)
         ORDER BY appeals.created_at DESC LIMIT ?`
      )
      .all(status ?? null, status ?? null, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: row.id as string,
      banId: row.ban_id as string,
      sessionId: row.session_id as string,
      seatId: (row.seat_id as string | null) ?? null,
      text: row.text as string,
      status: row.status as string,
      reason: row.reason as string,
      until: row.expires_at as number,
      createdAt: row.created_at as number
    }));
  }

  /** Mark an appeal handled. "lift" also ends the pause now. */
  resolveAppeal(
    appealId: string,
    action: "lift" | "dismiss",
    now = this.nowFn()
  ): { banId: string; seatId: string | null } | null {
    const run = this.db.transaction(() => {
      const row = this.db
        .prepare(
          `SELECT appeals.ban_id, bans.seat_id
           FROM appeals JOIN bans ON bans.id = appeals.ban_id
           WHERE appeals.id = ?`
        )
        .get(appealId) as { ban_id: string; seat_id: string | null } | undefined;
      if (!row) return null;

      if (action === "lift") {
        this.db
          .prepare("UPDATE bans SET expires_at = ? WHERE id = ? AND expires_at > ?")
          .run(now, row.ban_id, now);
      }
      this.db
        .prepare("UPDATE appeals SET status = ? WHERE id = ?")
        .run(action === "lift" ? "lifted" : "dismissed", appealId);
      return { banId: row.ban_id, seatId: row.seat_id ?? null };
    });
    return run();
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      )
      .run(key, value);
  }

  // --- Operations: audit log, metrics, auto rules -----------------------------

  addAudit(actor: string, action: string, detail: unknown = {}, now = this.nowFn()): void {
    const text = typeof detail === "string" ? detail : JSON.stringify(detail ?? {});
    this.db
      .prepare("INSERT INTO audit_log (id, at, actor, action, detail) VALUES (?, ?, ?, ?, ?)")
      .run(randomUUID(), now, actor, action, text);
  }

  getAudit(limit = 100): Array<{ id: string; at: number; actor: string; action: string; detail: unknown }> {
    const rows = this.db
      .prepare("SELECT id, at, actor, action, detail FROM audit_log ORDER BY at DESC, rowid DESC LIMIT ?")
      .all(limit) as Array<{ id: string; at: number; actor: string; action: string; detail: string }>;
    return rows.map((row) => {
      let detail: unknown = row.detail;
      try {
        detail = JSON.parse(row.detail);
      } catch {
        // Keep the raw text when a stored row is not JSON.
      }
      return { id: row.id, at: row.at, actor: row.actor, action: row.action, detail };
    });
  }

  incrementMetric(name: string, delta = 1, now = this.nowFn()): void {
    const day = new Date(now).toISOString().slice(0, 10);
    this.db
      .prepare(
        `INSERT INTO daily_metrics (day, name, count) VALUES (?, ?, ?)
         ON CONFLICT(day, name) DO UPDATE SET count = count + excluded.count`
      )
      .run(day, name, delta);
  }

  /** Totals per event for the last `days` days, counted per UTC day. */
  getMetrics(days = 7, now = this.nowFn()): { days: number; totals: Record<string, number> } {
    const since = new Date(now - (days - 1) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const rows = this.db
      .prepare(
        "SELECT name, SUM(count) AS total FROM daily_metrics WHERE day >= ? GROUP BY name ORDER BY name"
      )
      .all(since) as Array<{ name: string; total: number }>;
    const totals: Record<string, number> = {};
    for (const row of rows) totals[row.name] = row.total;
    return { days, totals };
  }

  /** Count distinct reporter seats that reported this seat inside the window. */
  countReportsAgainstSeatSince(seatId: string, since: number): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(DISTINCT COALESCE(reporter_seat, reporter_session)) AS count
         FROM reports
         WHERE COALESCE(reported_seat, (SELECT seat_id FROM sessions WHERE sessions.id = reports.reported_session), reported_session) = ?
           AND created_at >= ?`
      )
      .get(seatId, since) as { count: number };
    return row.count;
  }

  /** True when these two seats shared a chat since the given time. */
  hasRecentChatBetweenSeats(aSeat: string, bSeat: string, since: number): boolean {
    // Captured seats are indexed in both orders, so this stays cheap as history grows.
    const direct = this.db
      .prepare(
        `SELECT 1 AS hit
         FROM chats
         WHERE created_at >= ?
           AND ((a_seat = ? AND b_seat = ?) OR (a_seat = ? AND b_seat = ?))
         LIMIT 1`
      )
      .get(since, aSeat, bSeat, bSeat, aSeat);
    if (direct !== undefined) return true;

    // Older rows without a seat snapshot fall back to their session rows.
    const legacy = this.db
      .prepare(
        `SELECT 1 AS hit
         FROM chats
         JOIN sessions sa ON sa.id = chats.a_session
         JOIN sessions sb ON sb.id = chats.b_session
         WHERE chats.created_at >= ?
           AND (chats.a_seat IS NULL OR chats.b_seat IS NULL)
           AND ((sa.seat_id = ? AND sb.seat_id = ?) OR (sa.seat_id = ? AND sb.seat_id = ?))
         LIMIT 1`
      )
      .get(since, aSeat, bSeat, bSeat, aSeat);
    return legacy !== undefined;
  }

  /**
   * Delete one bounded batch per table. Call it again until done is true.
   * Each step is short so the caller can yield to live sockets between steps.
   */
  cleanupStep(
    cutoff: number,
    liveSessionIds: readonly string[] = [],
    batchSize = CLEANUP_BATCH_SIZE
  ): { removed: number; done: boolean } {
    const now = this.nowFn();
    const limit = Math.max(1, Math.floor(batchSize));
    // Work on a local copy of the pass state and only commit it to
    // this.cleanupPass after the transaction succeeds. If a statement
    // throws, SQLite rolls the deletes back; advancing the in-memory
    // cursors anyway would make a retry with the same cutoff skip the
    // rolled-back candidates.
    let nextPass: CleanupPass | null = null;
    const run = this.db.transaction(() => {
      // Delete a bounded batch of messages first: messages.chat_id is
      // ON DELETE CASCADE, so deleting chats directly would remove every
      // message of each chat in one step, however many there are. A chat
      // is only deleted once no messages remain, so the cascade can
      // never fire here.
      // Walk a bounded window of the oldest expired chats first (the
      // (ended_at, id) index makes this traversal index-ordered even when
      // many chats share an ended_at, as endAllActiveChats produces),
      // then drain each candidate's messages through the (chat_id, seq)
      // index. Joining and sorting every expired chat's messages before
      // LIMIT would repeat that sort for every batch.
      const candidateChats = this.db
        .prepare(
          `SELECT id FROM chats
           WHERE ended_at IS NOT NULL AND ended_at < ?
           ORDER BY ended_at, id
           LIMIT ?`
        )
        .all(cutoff, limit) as Array<{ id: string }>;
      const deleteMessages = this.db.prepare(
        `DELETE FROM messages WHERE id IN (
           SELECT id FROM messages WHERE chat_id = ? ORDER BY seq LIMIT ?)`
      );
      let messagesRemoved = 0;
      for (const candidate of candidateChats) {
        if (messagesRemoved >= limit) break;
        messagesRemoved += deleteMessages.run(candidate.id, limit - messagesRemoved).changes;
      }
      // Bound the candidate window before the message check, so a step
      // never examines every remaining expired chat while messages
      // drain. Candidates are the oldest expired chats, the same window
      // the message batch above drains first.
      const chats = this.db
        .prepare(
          `DELETE FROM chats WHERE id IN (
             SELECT candidate.id FROM (
               SELECT id FROM chats
               WHERE ended_at IS NOT NULL AND ended_at < ?
               ORDER BY ended_at, id
               LIMIT ?
             ) AS candidate
             WHERE NOT EXISTS (SELECT 1 FROM messages WHERE messages.chat_id = candidate.id))`
        )
        .run(cutoff, limit);
      // Pause history backs the 30-day escalation window, so keep expired pauses for that long.
      const bans = this.db
        .prepare(
          "DELETE FROM bans WHERE id IN (SELECT id FROM bans WHERE expires_at < ? ORDER BY expires_at, id LIMIT ?)"
        )
        .run(now - BAN_KEEP_MS, limit);
      const reports = this.db
        .prepare(
          "DELETE FROM reports WHERE id IN (SELECT id FROM reports WHERE created_at < ? ORDER BY created_at, id LIMIT ?)"
        )
        .run(now - REPORT_KEEP_MS, limit);
      // Snapshots are short-lived: clear the message text after 7 days, but keep the report.
      const snapshots = this.db
        .prepare(
          "UPDATE reports SET snapshot = NULL WHERE id IN (SELECT id FROM reports WHERE snapshot IS NOT NULL AND created_at < ? ORDER BY created_at, id LIMIT ?)"
        )
        .run(now - REPORT_SNAPSHOT_KEEP_MS, limit);

      const live = new Set(liveSessionIds);

      // Examine at most `limit` session candidates per step, resuming from
      // the cursor. Reference predicates and the live-session exclusion are
      // rechecked for every candidate at deletion time.
      const pass: CleanupPass =
        this.cleanupPass && this.cleanupPass.cutoff === cutoff
          ? {
              ...this.cleanupPass,
              sessionCursor: this.cleanupPass.sessionCursor
                ? { ...this.cleanupPass.sessionCursor }
                : null,
              seatCursor: this.cleanupPass.seatCursor ? { ...this.cleanupPass.seatCursor } : null
            }
          : {
              cutoff,
              sessionCursor: null,
              sessionComplete: false,
              seatCursor: null,
              seatComplete: false,
              changed: false,
              verification: false,
              versionAtStart: this.referenceVersion,
              versionRestarts: 0
            };
      nextPass = pass;
      const sessionAfter = pass.sessionCursor;
      const sessionRows = pass.sessionComplete
        ? []
        : (this.db
            .prepare(
              `SELECT rowid AS rowid, id, last_seen_at FROM sessions
               WHERE last_seen_at < ?
                 AND (last_seen_at > ? OR (last_seen_at = ? AND rowid > ?))
               ORDER BY last_seen_at, rowid
               LIMIT ?`
            )
            .all(
              cutoff,
              sessionAfter?.lastSeenAt ?? -1,
              sessionAfter?.lastSeenAt ?? -1,
              sessionAfter?.rowid ?? 0,
              limit
            ) as Array<{ rowid: number; id: string; last_seen_at: number }>);
      if (!pass.sessionComplete && sessionRows.length < limit) {
        pass.sessionComplete = true;
        pass.sessionCursor = null;
      } else if (sessionRows.length > 0) {
        const lastSessionRow = sessionRows[sessionRows.length - 1]!;
        pass.sessionCursor = {
          lastSeenAt: lastSessionRow.last_seen_at,
          rowid: lastSessionRow.rowid
        };
      }
      const sessionReferenced = this.db.prepare(
        `SELECT 1 AS hit WHERE
           EXISTS (SELECT 1 FROM chats WHERE a_session = ? OR b_session = ?)
           OR EXISTS (SELECT 1 FROM bans WHERE session_id = ?)
           OR EXISTS (SELECT 1 FROM strikes WHERE session_id = ?)`
      );
      const deleteSession = this.db.prepare("DELETE FROM sessions WHERE id = ?");
      let sessionsRemoved = 0;
      for (const row of sessionRows) {
        if (live.has(row.id)) continue;
        if (sessionReferenced.get(row.id, row.id, row.id, row.id)) continue;
        sessionsRemoved += deleteSession.run(row.id).changes;
      }

      // Seats keep friends, backup codes, tokens, and recent safety rows. Drop only long-idle seats.
      const seatAfter = pass.seatCursor;
      const seatRows = pass.seatComplete
        ? []
        : (this.db
            .prepare(
              `SELECT rowid AS rowid, id, last_seen_at FROM seats
               WHERE last_seen_at < ?
                 AND (last_seen_at > ? OR (last_seen_at = ? AND rowid > ?))
               ORDER BY last_seen_at, rowid
               LIMIT ?`
            )
            .all(
              cutoff,
              seatAfter?.lastSeenAt ?? -1,
              seatAfter?.lastSeenAt ?? -1,
              seatAfter?.rowid ?? 0,
              limit
            ) as Array<{ rowid: number; id: string; last_seen_at: number }>);
      if (!pass.seatComplete && seatRows.length < limit) {
        pass.seatComplete = true;
        pass.seatCursor = null;
      } else if (seatRows.length > 0) {
        const lastSeatRow = seatRows[seatRows.length - 1]!;
        pass.seatCursor = { lastSeenAt: lastSeatRow.last_seen_at, rowid: lastSeatRow.rowid };
      }
      const seatReferenced = this.db.prepare(
        `SELECT 1 AS hit WHERE
           EXISTS (SELECT 1 FROM sessions WHERE seat_id = ?)
           OR EXISTS (SELECT 1 FROM bans WHERE seat_id = ?)
           OR EXISTS (SELECT 1 FROM strikes WHERE seat_id = ?)
           OR EXISTS (SELECT 1 FROM chats WHERE a_seat = ? OR b_seat = ?)`
      );
      const deleteSeat = this.db.prepare("DELETE FROM seats WHERE id = ?");
      let seatsRemoved = 0;
      for (const row of seatRows) {
        if (seatReferenced.get(row.id, row.id, row.id, row.id, row.id)) continue;
        seatsRemoved += deleteSeat.run(row.id).changes;
      }

      const changes =
        messagesRemoved +
        chats.changes +
        bans.changes +
        reports.changes +
        snapshots.changes +
        sessionsRemoved +
        seatsRemoved;
      if (changes > 0) pass.changed = true;
      // Done only after a whole pass that deleted nothing: both scans
      // complete, no batch table still draining, and no earlier step in
      // this pass deleted a row that may have released a reference to a
      // candidate examined before that deletion. If the pass changed
      // anything, restart both scans together for one verification pass.
      let done = false;
      if (changes === 0 && pass.sessionComplete && pass.seatComplete) {
        // Done only after a verification pass that deleted nothing and
        // saw no reference change: a deletion in an earlier pass, or a
        // session rebound to another seat between steps, can release a
        // candidate the cursor already passed. Restarting both scans
        // re-walks retained rows in bounded steps, unlike a final
        // eligibility query, whose LIMIT bounds rows returned rather
        // than rows examined.
        const versionChanged = pass.versionAtStart !== this.referenceVersion;
        // A deletion-free verification pass interrupted only by rebinds
        // restarts a bounded number of times. Past that bound this run
        // finishes anyway: a seat released after its cursor passed is
        // still idle at the next run, whose fresh cutoff examines it,
        // while holding this cutoff open would block that run entirely.
        const rebindOnlyRestart =
          pass.verification && !pass.changed && versionChanged;
        if (
          pass.changed ||
          !pass.verification ||
          (versionChanged &&
            (!rebindOnlyRestart ||
              pass.versionRestarts < MAX_CLEANUP_VERSION_RESTARTS))
        ) {
          if (rebindOnlyRestart) pass.versionRestarts += 1;
          pass.sessionCursor = null;
          pass.sessionComplete = false;
          pass.seatCursor = null;
          pass.seatComplete = false;
          pass.changed = false;
          pass.verification = true;
          pass.versionAtStart = this.referenceVersion;
        } else {
          done = true;
        }
      }
      return { removed: chats.changes, done };
    });
    const result = run();
    // Commit the pass state only now that the transaction has succeeded;
    // a thrown step leaves the previous state untouched for the retry.
    this.cleanupPass = result.done ? null : nextPass;
    return result;
  }

  /**
   * Delete expired data in bounded batches until nothing is left. Reports and
   * pause history use their own retention windows (30 days), and sessions with
   * a live connection are never deleted. Returns chats removed.
   */
  cleanup(cutoff: number, liveSessionIds: readonly string[] = []): number {
    let removed = 0;
    for (;;) {
      const step = this.cleanupStep(cutoff, liveSessionIds);
      removed += step.removed;
      if (step.done) return removed;
    }
  }

  close(): void {
    this.db.close();
  }
}
