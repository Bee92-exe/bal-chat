/**
 * Restore the SQLite database from a backup file. Stop the server first.
 * Usage: npm run restore -- <backup-file>
 * Target: DB_PATH from the environment or .env, or ./data/bal-chat.db.
 */
import "dotenv/config";
import Database from "better-sqlite3";
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** Hold the same SQLite lock the server uses while the database is replaced. */
function acquireRestoreLock(lockFile: string): Database.Database | null {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const db = new Database(lockFile, { timeout: 0 });
    try {
      db.pragma("busy_timeout = 0");
      db.exec(
        "CREATE TABLE IF NOT EXISTS server_lock (id INTEGER PRIMARY KEY, pid INTEGER NOT NULL, started_at INTEGER NOT NULL)"
      );
      db.exec("BEGIN EXCLUSIVE");
      return db;
    } catch (error) {
      db.close();
      const code = (error as { code?: string }).code;
      if (code === "SQLITE_BUSY" || code === "SQLITE_LOCKED") return null;
      if (code === "SQLITE_NOTADB" && attempt === 0) {
        // Not a lock database: no server can be holding it.
        rmSync(lockFile, { force: true });
        continue;
      }
      throw error;
    }
  }
  return null;
}

function main(): void {
  const sourceArg = process.argv[2];
  if (!sourceArg) {
    console.error("Give a backup file: npm run restore -- backups/bal-chat-....db");
    process.exitCode = 1;
    return;
  }
  const source = resolve(sourceArg);
  if (!existsSync(source)) {
    console.error(`Backup file not found: ${source}`);
    process.exitCode = 1;
    return;
  }

  const check = new Database(source, { readonly: true, fileMustExist: true });
  try {
    const result = check.pragma("integrity_check", { simple: true });
    if (result !== "ok") {
      console.error(`Backup failed integrity check: ${String(result)}`);
      process.exitCode = 1;
      return;
    }
  } finally {
    check.close();
  }

  const target = resolve(process.env.DB_PATH?.trim() || "./data/bal-chat.db");
  mkdirSync(dirname(target), { recursive: true });
  const lockFile = `${target}.server.lock`;
  const restoreLock = acquireRestoreLock(lockFile);
  if (!restoreLock) {
    console.error(`Server lock is held at ${lockFile}. Stop the server before restoring.`);
    process.exitCode = 1;
    return;
  }
  try {
    // A stopped database can still have WAL files after a crash. Checkpoint it
    // first so old frames cannot be replayed into the restored database.
    if (existsSync(target)) {
      try {
        const existing = new Database(target);
        try {
          existing.pragma("wal_checkpoint(TRUNCATE)");
        } finally {
          existing.close();
        }
      } catch (error) {
        // A file that is not a database has no WAL frames to replay; the swap replaces it.
        if ((error as { code?: string }).code !== "SQLITE_NOTADB") throw error;
      }
    }
    // Sidecars can outlive a missing database file. Always check before replacing.
    for (const suffix of ["-wal", "-shm"]) {
      if (existsSync(target + suffix)) {
        console.error(`Cannot clear ${target}${suffix}. Stop the server and try again.`);
        process.exitCode = 1;
        return;
      }
    }

    // Stage the copy next to the target and swap it in only after the copy succeeds,
    // so a failed copy never removes the database that is already on disk.
    const staging = `${target}.restore-${process.pid}-${Date.now()}.tmp`;
    try {
      copyFileSync(source, staging);
    } catch (error) {
      rmSync(staging, { force: true });
      throw error;
    }

    // Keep the previous database as a recoverable copy until the swap succeeds.
    const previous = `${target}.before-restore`;
    const hadTarget = existsSync(target);
    try {
      if (hadTarget) renameSync(target, previous);
      renameSync(staging, target);
    } catch (error) {
      if (hadTarget && !existsSync(target) && existsSync(previous)) {
        renameSync(previous, target);
      }
      rmSync(staging, { force: true });
      throw error;
    }
    console.log(`Database restored from ${source} to ${target}`);
    if (hadTarget) console.log(`Previous database kept at ${previous}`);
  } finally {
    try {
      restoreLock.exec("ROLLBACK");
    } catch {
      // The transaction may already be closed.
    }
    restoreLock.close();
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
