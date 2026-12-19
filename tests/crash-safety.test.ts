import Database from "better-sqlite3";
import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { TestClient } from "./helpers.js";
import { startChildServer, type ChildServer } from "./server-process.js";

describe("crash safety", () => {
  const started: ChildServer[] = [];
  const dirs: string[] = [];

  afterEach(async () => {
    for (const server of started.splice(0)) {
      await server.stop().catch(() => undefined);
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps committed messages and recovers open chats after a hard kill", async () => {
    const first = await startChildServer();
    started.push(first);
    dirs.push(first.dir);

    const a = await TestClient.connect(first.wsUrl);
    const readyA = await a.hello();
    const b = await TestClient.connect(first.wsUrl);
    await b.hello();

    a.send({ type: "find" });
    await a.next("searching");
    b.send({ type: "find" });
    const [matchedA] = await Promise.all([a.next("matched"), b.next("matched")]);

    a.send({ type: "send", clientMsgId: "crash-msg-0001", text: "before the crash" });
    const ack = await a.next("ack");
    expect(ack.duplicate).toBe(false);

    // Hard kill while the chat is still open. No shutdown hook runs.
    await first.kill();

    const crashed = new Database(first.dbPath, { readonly: true });
    try {
      expect(crashed.pragma("integrity_check", { simple: true })).toBe("ok");
      const message = crashed
        .prepare("SELECT body FROM messages WHERE id = ?")
        .get(ack.messageId) as { body: string } | undefined;
      expect(message?.body).toBe("before the crash");
      const chat = crashed.prepare("SELECT ended_at FROM chats WHERE id = ?").get(matchedA.chatId) as
        | { ended_at: number | null }
        | undefined;
      expect(chat?.ended_at).toBeNull();
    } finally {
      crashed.close();
    }

    // Same database, new process: startup closes chats that were open in memory.
    const second = await startChildServer({ dataDir: first.dir });
    started.push(second);

    const restarted = new Database(second.dbPath, { readonly: true });
    try {
      expect(restarted.pragma("integrity_check", { simple: true })).toBe("ok");
      const chat = restarted
        .prepare("SELECT ended_at, end_reason FROM chats WHERE id = ?")
        .get(matchedA.chatId) as { ended_at: number | null; end_reason: string | null };
      expect(chat.ended_at).not.toBeNull();
      expect(chat.end_reason).toBe("server_restart");
      const messages = restarted
        .prepare("SELECT COUNT(*) AS count FROM messages WHERE client_msg_id = ?")
        .get("crash-msg-0001") as { count: number };
      expect(messages.count).toBe(1);
    } finally {
      restarted.close();
    }

    // The old session token still works, and a retry returns the saved ack.
    const again = await TestClient.connect(second.wsUrl);
    const resumed = await again.hello(readyA.token);
    expect(resumed.sessionId).toBe(readyA.sessionId);
    again.send({ type: "send", clientMsgId: "crash-msg-0001", text: "before the crash" });
    const retry = await again.next("ack");
    expect(retry.duplicate).toBe(true);
    expect(retry.messageId).toBe(ack.messageId);
    expect(retry.seq).toBe(ack.seq);

    // The server can match and store new messages after the restart.
    const c = await TestClient.connect(second.wsUrl);
    await c.hello();
    again.send({ type: "find" });
    await again.next("searching");
    c.send({ type: "find" });
    await Promise.all([again.next("matched"), c.next("matched")]);
    again.send({ type: "send", clientMsgId: "crash-msg-0002", text: "after the restart" });
    const ack2 = await again.next("ack");
    expect(ack2.duplicate).toBe(false);

    await again.close();
    await c.close();
  }, 45_000);
});
