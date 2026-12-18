import "dotenv/config";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { buildApp, APP_NAME, APP_VERSION } from "../app.js";
import { loadConfig } from "../config.js";

const config = loadConfig(process.env);
const dbPath = resolve(config.dbPath);
// The lock tells restore scripts that this process owns the database file.
const lockFile = `${dbPath}.server.lock`;
let ownsLock = false;

function lockOwnerAlive(raw: string): boolean {
  const pid = Number(raw.trim());
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function acquireLock(): void {
  mkdirSync(dirname(dbPath), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockFile, "wx", 0o600);
      try {
        writeFileSync(fd, String(process.pid));
      } finally {
        closeSync(fd);
      }
      ownsLock = true;
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (attempt > 0) throw new Error(`Database lock is already held: ${lockFile}`);
      const existing = readFileSync(lockFile, "utf8");
      if (lockOwnerAlive(existing)) {
        throw new Error(
          `Another server (pid ${existing.trim() || "unknown"}) is already using ${dbPath}.`
        );
      }
      // A lock left by a crashed server can be replaced.
      rmSync(lockFile, { force: true });
    }
  }
}

function releaseLock(): void {
  if (!ownsLock) return;
  ownsLock = false;
  try {
    if (readFileSync(lockFile, "utf8").trim() === String(process.pid)) {
      rmSync(lockFile, { force: true });
    }
  } catch {
    // Best effort on exit.
  }
}

acquireLock();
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
