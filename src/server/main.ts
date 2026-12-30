import "dotenv/config";
import { resolve } from "node:path";
import { buildApp, APP_NAME, APP_VERSION } from "../app.js";
import { loadConfig } from "../config.js";
import { acquireServerLock } from "./lock.js";

const config = loadConfig(process.env);
const dbPath = resolve(config.dbPath);
// The lock tells restore scripts that this process owns the database file.
const serverLock = acquireServerLock(`${dbPath}.server.lock`);
process.on("exit", () => serverLock.release());

const built = await buildApp({ config, logger: { level: config.logLevel } });

await built.app.listen({ host: config.host, port: config.port });
built.app.log.info({ version: APP_VERSION }, `${APP_NAME} is listening on http://${config.host}:${config.port}`);

let cleaning = false;

async function cleanup(): Promise<void> {
  if (cleaning) return;
  cleaning = true;
  try {
    const cutoff = Date.now() - config.retentionHours * 60 * 60 * 1000;
    let removed = 0;
    for (;;) {
      const step = built.store.cleanupStep(cutoff, built.service.getConnectedSessionIds());
      removed += step.removed;
      if (step.done) break;
      // Give live sockets a turn between delete batches.
      await new Promise<void>((resolveTurn) => setImmediate(resolveTurn));
    }
    if (removed > 0) {
      built.app.log.info({ removed }, "Removed chats past the retention window");
    }
  } catch (error) {
    built.app.log.error({ err: error }, "Retention cleanup failed");
  } finally {
    cleaning = false;
  }
}

void cleanup();
const cleanupTimer = setInterval(() => void cleanup(), 60 * 60 * 1000);
cleanupTimer.unref();

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(cleanupTimer);
  built.app.log.info({ signal }, "Shutting down");
  try {
    await built.app.close();
    serverLock.release();
    process.exit(0);
  } catch (error) {
    built.app.log.error({ err: error }, "Shutdown failed");
    serverLock.release();
    process.exit(1);
  }
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
