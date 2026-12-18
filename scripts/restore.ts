/**
 * Restore the SQLite database from a backup file. Stop the server first.
 * Usage: npm run restore -- <backup-file>
 * Target: DB_PATH from the environment, or ./data/bal-chat.db.
 */
import Database from "better-sqlite3";
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";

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
  copyFileSync(source, target);
  for (const suffix of ["-wal", "-shm"]) {
    if (existsSync(target + suffix)) rmSync(target + suffix, { force: true });
  }
  console.log(`Database restored from ${source} to ${target}`);
}

main();
