/**
 * Back up the SQLite database while the server is running.
 * Usage: npm run backup -- [target-file]
 * Source: DB_PATH from the environment or .env, or ./data/bal-chat.db.
 */
import "dotenv/config";
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

async function main(): Promise<void> {
  const source = resolve(process.env.DB_PATH?.trim() || "./data/bal-chat.db");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = resolve(process.argv[2] ?? `./backups/bal-chat-${stamp}.db`);
  mkdirSync(dirname(target), { recursive: true });

  const db = new Database(source, { readonly: true, fileMustExist: true });
  try {
    await db.backup(target);
  } finally {
    db.close();
  }
  console.log(`Backup written to ${target}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
