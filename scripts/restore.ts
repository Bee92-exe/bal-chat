/**
 * Restore the SQLite database from a backup file. Stop the server first.
 * Usage: npm run restore -- <backup-file>
 * Target: DB_PATH from the environment or .env, or ./data/bal-chat.db.
 */
import "dotenv/config";
import Database from "better-sqlite3";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync
} from "node:fs";
import { dirname, resolve } from "node:path";

/** True while the server that owns this database is still running. */
function serverLockActive(lockFile: string): boolean {
  if (!existsSync(lockFile)) return false;
  const raw = readFileSync(lockFile, "utf8").trim();
  const pid = Number(raw);
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else: still running.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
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
  const lockFile = `${target}.server.lock`;
  if (serverLockActive(lockFile)) {
    console.error(`Server lock found at ${lockFile}. Stop the server before restoring.`);
    process.exitCode = 1;
    return;
  }
  // A stale lock from a crashed server can be removed now.
  rmSync(lockFile, { force: true });
  mkdirSync(dirname(target), { recursive: true });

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
    for (const suffix of ["-wal", "-shm"]) {
      if (existsSync(target + suffix)) {
        console.error(`Cannot clear ${target}${suffix}. Stop the server and try again.`);
        process.exitCode = 1;
        return;
      }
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
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
