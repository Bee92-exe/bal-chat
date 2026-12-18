import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface ServerLock {
  release(): void;
}

/**
 * Hold a SQLite exclusive lock for the life of the server process. SQLite
 * releases the OS lock when the process ends, so a crash or a reused PID never
 * leaves a stale owner. The lock file stays in place across owners so two
 * servers can never lock different files at the same path.
 */
export function acquireServerLock(lockFile: string, ownerPid = process.pid): ServerLock {
  mkdirSync(dirname(lockFile), { recursive: true });
  const lockDb = new Database(lockFile, { timeout: 0 });
  try {
    lockDb.pragma("busy_timeout = 0");
    lockDb.pragma("journal_mode = DELETE");
    lockDb.exec(
      "CREATE TABLE IF NOT EXISTS server_lock (id INTEGER PRIMARY KEY, pid INTEGER NOT NULL, started_at INTEGER NOT NULL)"
    );
    lockDb.exec("BEGIN EXCLUSIVE");
    lockDb
      .prepare(
        "INSERT INTO server_lock (id, pid, started_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET pid = excluded.pid, started_at = excluded.started_at"
      )
      .run(ownerPid, Date.now());
  } catch (error) {
    try {
      lockDb.close();
    } catch {
      // Already closed.
    }
    const code = (error as { code?: string }).code;
    if (code === "SQLITE_BUSY" || code === "SQLITE_LOCKED") {
      throw new Error(`Another server is already using ${lockFile}.`);
    }
    if (code === "SQLITE_NOTADB") {
      throw new Error(
        `Lock file ${lockFile} is not a SQLite lock database. Remove it if no server is running.`
      );
    }
    throw error;
  }

  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      try {
        lockDb.exec("ROLLBACK");
      } catch {
        // The transaction may already be closed.
      }
      try {
        lockDb.close();
      } catch {
        // Already closed.
      }
      // The lock file stays on purpose: removing it after releasing the lock
      // would let another process lock a different file at the same path.
    }
  };
}
