import { afterEach, describe, expect, it } from "vitest";
import { TestClient } from "./helpers.js";
import { startChildServer, type ChildServer } from "./server-process.js";

describe("log redaction", () => {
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
