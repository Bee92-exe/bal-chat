import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Store } from "../src/store.js";

// Tables as they existed before seats, chat seat snapshots, and invite sessions.
const LEGACY_SCHEMA = `
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE TABLE chats (
  id TEXT PRIMARY KEY,
  a_session TEXT NOT NULL,
  b_session TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  ended_at INTEGER,
  end_reason TEXT
);
CREATE TABLE strikes (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  tier INTEGER NOT NULL,
  category TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE bans (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  reporter_session TEXT NOT NULL,
  reported_session TEXT NOT NULL,
  category TEXT NOT NULL,
  note TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE friend_invites (
  from_seat TEXT NOT NULL,
  to_seat TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (from_seat, to_seat)
);
CREATE TABLE blocks (
  blocker_session TEXT NOT NULL,
  blocked_session TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_session, blocked_session)
);
`;

describe("legacy database migration", () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("assigns seats before backfilling safety rows and chat history", () => {
    dir = mkdtempSync(join(tmpdir(), "bal-chat-migrate-"));
    const path = join(dir, "legacy.db");
    const now = Date.now();
    const legacy = new Database(path);
    legacy.exec(LEGACY_SCHEMA);
    const insertSession = legacy.prepare(
      "INSERT INTO sessions (id, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?)"
    );
    insertSession.run("s1", "hash-1", now, now);
    insertSession.run("s2", "hash-2", now, now);
    legacy
      .prepare("INSERT INTO chats (id, a_session, b_session, created_at) VALUES (?, ?, ?, ?)")
      .run("c1", "s1", "s2", now);
    legacy
      .prepare("INSERT INTO strikes (id, session_id, tier, category, created_at) VALUES (?, ?, ?, ?, ?)")
      .run("st1", "s1", 2, "abuse", now);
    legacy
      .prepare("INSERT INTO bans (id, session_id, reason, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
      .run("b1", "s1", "abuse", now, now + 60_000);
    legacy
      .prepare(
        "INSERT INTO reports (id, chat_id, reporter_session, reported_session, category, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      )
      .run("r1", "c1", "s1", "s2", "spam", "note", now);
    legacy
      .prepare("INSERT INTO blocks (blocker_session, blocked_session, created_at) VALUES (?, ?, ?)")
      .run("s1", "s2", now);
    legacy.close();

    const store = new Store(path);
    try {
      const s1 = store.getSession("s1")!;
      const s2 = store.getSession("s2")!;
      expect(s1.seatId).toBeTruthy();
      expect(s2.seatId).toBeTruthy();
      expect(s1.seatId).not.toBe(s2.seatId);

      // Old strikes, pauses, reports, and chat history follow the new seats.
      expect(store.countStrikesSince(s1.seatId!, now - 1000)).toBe(1);
      expect(store.getActiveBan(s1.seatId!, now)).toBeTruthy();
      expect(store.countReportsAgainstSeatSince(s2.seatId!, now - 1000)).toBe(1);
      expect(store.hasRecentChatBetweenSeats(s1.seatId!, s2.seatId!, now - 1000)).toBe(true);
      expect(store.hasRecentChatBetweenSeats(s2.seatId!, s1.seatId!, now - 1000)).toBe(true);
      // A block made before seats still blocks across tabs after the upgrade.
      expect(store.isSeatBlockedEither(s1.seatId!, s2.seatId!)).toBe(true);
      const chat = store.db.prepare("SELECT a_seat, b_seat FROM chats WHERE id = 'c1'").get() as {
        a_seat: string;
        b_seat: string;
      };
      expect(chat.a_seat).toBe(s1.seatId);
      expect(chat.b_seat).toBe(s2.seatId);

      // The invite table gained the session column without losing old rows.
      const seatA = store.createSeat();
      const seatB = store.createSeat();
      store.addFriendInvite(seatA.seat.id, seatB.seat.id, "session-a", now);
      expect(store.getFriendInvite(seatA.seat.id, seatB.seat.id)).toEqual({ fromSession: "session-a" });

      // Legacy blocks convert once: a later seat change on s2 must not create a new block.
      const newSeat = store.createSeat();
      store.setSessionSeat("s2", newSeat.seat.id);
      const reopened = new Store(path);
      try {
        expect(reopened.isSeatBlockedEither(s1.seatId!, s2.seatId!)).toBe(true);
        expect(reopened.isSeatBlockedEither(s1.seatId!, newSeat.seat.id)).toBe(false);
      } finally {
        reopened.close();
      }
    } finally {
      store.close();
    }
  });
});
