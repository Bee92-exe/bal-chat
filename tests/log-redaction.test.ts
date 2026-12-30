import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { TestClient } from "./helpers.js";
import { startChildServer, type ChildServer } from "./server-process.js";

describe("log redaction", () => {
  it("redacts header-bearing objects through the configured logger", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bal-chat-log-"));
    const chunks: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk.toString());
        callback();
      }
    });
    const built = await buildApp({
      config: loadConfig({
        DB_PATH: join(dir, "test.sqlite"),
        PUBLIC_DIR: join(dir, "no-public"),
        LOG_LEVEL: "info"
      }),
      logger: { level: "info", stream }
    });
    try {
      // Pass the exact shapes the redact paths name. The absence checks
      // below prove none of these secrets reach the stream; they do not
      // prove each req/res path ran, since the aggregate [redacted]
      // assertion could be satisfied by the top-level headers object and
      // a serializer omitting req/res headers would also pass. The
      // defensive req/res redact paths in src/app.ts stay regardless.
      built.app.log.info(
        {
          req: {
            headers: {
              authorization: "Bearer req-secret-111",
              cookie: "session=req-cookie-222"
            }
          },
          res: { headers: { "set-cookie": "session=res-cookie-333" } },
          headers: { authorization: "Bearer plain-secret-444", cookie: "plain-cookie-555" }
        },
        "redaction probe"
      );
    } finally {
      await built.app.close();
      rmSync(dir, { recursive: true, force: true });
    }
    const logs = chunks.join("");
    expect(logs).toContain("[redacted]");
    for (const secret of [
      "req-secret-111",
      "req-cookie-222",
      "res-cookie-333",
      "plain-secret-444",
      "plain-cookie-555"
    ]) {
      expect(logs).not.toContain(secret);
    }
  });

  let server: ChildServer | undefined;

  afterEach(async () => {
    if (server) {
      await server.stop().catch(() => undefined);
      server.cleanup();
      server = undefined;
    }
  });

  it("never writes tokens, backup codes, message bodies, or report notes to the logs", async () => {
    const adminToken = "phase-a-admin-secret-9f3c7a";
    const messageBody = "phase-a-message-body-42";
    const reportNote = "phase-a-report-note-77";
    server = await startChildServer({ env: { ADMIN_TOKEN: adminToken, LOG_LEVEL: "info" } });

    const unauthorized = await fetch(`${server.url}/api/admin/overview`, {
      headers: { Authorization: "Bearer wrong-token-value-123" }
    });
    expect(unauthorized.status).toBe(401);
    const overview = await fetch(`${server.url}/api/admin/overview`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    expect(overview.status).toBe(200);
    await overview.text();

    const a = await TestClient.connect(server.wsUrl);
    const readyA = await a.hello();
    const b = await TestClient.connect(server.wsUrl);
    const readyB = await b.hello();

    a.send({ type: "find" });
    await a.next("searching");
    b.send({ type: "find" });
    const [matchedA, matchedB] = await Promise.all([a.next("matched"), b.next("matched")]);

    a.send({ type: "send", clientMsgId: "log-msg-0001", text: messageBody });
    await a.next("ack");
    await b.next("message");

    a.send({ type: "backup_code_create" });
    const backup = await a.next("backup_code");

    b.send({ type: "report", chatId: matchedB.chatId, category: "spam", note: reportNote });
    await b.next("left");
    await a.next("partner_left");
    expect(matchedA.chatId).toBe(matchedB.chatId);

    await a.close();
    await b.close();
    await server.stop();

    const logs = server.output();
    // Prove that request logs were captured, not only a quiet start.
    expect(logs).toContain("/api/admin/overview");
    expect(logs.length).toBeGreaterThan(100);

    const secrets = [
      adminToken,
      "wrong-token-value-123",
      readyA.token,
      readyA.seatToken,
      readyB.token,
      readyB.seatToken,
      backup.code,
      messageBody,
      reportNote
    ];
    for (const secret of secrets) {
      expect(secret.length).toBeGreaterThan(0);
      expect(logs).not.toContain(secret);
    }
  }, 30_000);
});
