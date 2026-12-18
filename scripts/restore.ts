/**
 * Restore the SQLite database from a backup file. Stop the server first.
 * Usage: npm run restore -- <backup-file>
 * Target: DB_PATH from the environment or .env, or ./data/bal-chat.db.
 */
import "dotenv/config";
import Database from "better-sqlite3";
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";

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
  // Stage the copy next to the target and swap it in only after the copy succeeds,
  // so a failed copy never removes the database that is already on disk.
  const staging = `${target}.restore-${process.pid}-${Date.now()}.tmp`;
  try {
    copyFileSync(source, staging);
    renameSync(staging, target);
  } catch (error) {
    rmSync(staging, { force: true });
    throw error;
  }
  for (const suffix of ["-wal", "-shm"]) {
    if (existsSync(target + suffix)) rmSync(target + suffix, { force: true });
  }
  console.log(`Database restored from ${source} to ${target}`);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
