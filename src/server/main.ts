import "dotenv/config";
import Database from "better-sqlite3";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { buildApp, APP_NAME, APP_VERSION } from "../app.js";
import { loadConfig } from "../config.js";

const config = loadConfig(process.env);
const dbPath = resolve(config.dbPath);
// The lock database is held with BEGIN EXCLUSIVE for the life of this process.
// SQLite releases the OS lock when the process ends, so a crash never leaves a
// stale owner and a reused PID cannot look like a running server.
const lockFile = `${dbPath}.server.lock`;

function openLock(): Database.Database {
  mkdirSync(dirname(dbPath), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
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
        .run(process.pid, Date.now());
      return lockDb;
    } catch (error) {
      lockDb.close();
      const code = (error as { code?: string }).code;
      if (code === "SQLITE_NOTADB" && attempt === 0) {
        // Not a lock database, so no server can be holding it.
        rmSync(lockFile, { force: true });
        continue;
      }
      if (code === "SQLITE_BUSY" || code === "SQLITE_LOCKED") {
        throw new Error(`Another server is already using ${dbPath}.`);
      }
      throw error;
    }
  }
  throw new Error(`Could not acquire the database lock at ${lockFile}.`);
}

const lockDb = openLock();
let lockClosed = false;

function releaseLock(): void {
  if (lockClosed) return;
  lockClosed = true;
  try {
    lockDb.exec("ROLLBACK");
  } catch {
    // The transaction may already be closed.
  }
  try {
    lockDb.close();
    rmSync(lockFile, { force: true });
  } catch {
    // Best effort on exit.
  }
}
process.on("exit", releaseLock);

const built = await buildApp({ config, logger: { level: config.logLevel } });

await built.app.listen({ host: config.host, port: config.port });
built.app.log.info({ version: APP_VERSION }, `${APP_NAME} is listening on http://${config.host}:${config.port}`);

function cleanup(): void {
  try {
    const removed = built.store.cleanup(
      Date.now() - config.retentionHours * 60 * 60 * 1000,
      built.service.getConnectedSessionIds()
    );
    if (removed > 0) {
      built.app.log.info({ removed }, "Removed chats past the retention window");
    }
  } catch (error) {
    built.app.log.error({ err: error }, "Retention cleanup failed");
  }
}

cleanup();
const cleanupTimer = setInterval(cleanup, 60 * 60 * 1000);
cleanupTimer.unref();

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(cleanupTimer);
  built.app.log.info({ signal }, "Shutting down");
  try {
    await built.app.close();
    releaseLock();
    process.exit(0);
  } catch (error) {
    built.app.log.error({ err: error }, "Shutdown failed");
    releaseLock();
    process.exit(1);
  }
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
