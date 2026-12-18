import "dotenv/config";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { buildApp, APP_NAME, APP_VERSION } from "../app.js";
import { loadConfig } from "../config.js";

const config = loadConfig(process.env);
const dbPath = resolve(config.dbPath);
// The lock tells restore scripts that this process owns the database file.
const lockFile = `${dbPath}.server.lock`;
mkdirSync(dirname(dbPath), { recursive: true });
writeFileSync(lockFile, String(process.pid));

function releaseLock(): void {
  try {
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
