import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acquireServerLock } from "../src/server/lock.js";

describe("server database lock", () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("lets only one server hold the lock and keeps the lock file in place", () => {
    dir = mkdtempSync(join(tmpdir(), "bal-chat-lock-"));
    const lockFile = join(dir, "db.server.lock");

    const first = acquireServerLock(lockFile, 101);
    expect(() => acquireServerLock(lockFile, 202)).toThrow(/already using/);

    first.release();
    // The file stays so the next owner locks the same path instead of a new file.
    expect(existsSync(lockFile)).toBe(true);

    const second = acquireServerLock(lockFile, 303);
    expect(() => acquireServerLock(lockFile, 404)).toThrow(/already using/);
    second.release();
    expect(existsSync(lockFile)).toBe(true);
  });

  it("refuses a lock path that is not a SQLite database", () => {
    dir = mkdtempSync(join(tmpdir(), "bal-chat-lock-"));
    const lockFile = join(dir, "db.server.lock");
    writeFileSync(lockFile, "12345");
    expect(() => acquireServerLock(lockFile, 101)).toThrow(/not a SQLite lock database/);
  });
});
