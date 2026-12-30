import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { buildApp, type BuiltApp } from "../src/app.js";
import { solveBotCheck } from "../src/bot-check.js";
import type { Config } from "../src/config.js";
import type { ClientMessage, ServerMessage } from "../src/protocol.js";

export type MessageOf<T extends ServerMessage["type"]> = Extract<ServerMessage, { type: T }>;

export interface TestServer extends BuiltApp {
  url: string;
  wsUrl: string;
  close(): Promise<void>;
}

export async function startTestServer(overrides: Partial<Config> = {}): Promise<TestServer> {
  const dir = mkdtempSync(join(tmpdir(), "bal-chat-test-"));
  const config: Config = {
    host: "127.0.0.1",
    port: 0,
    dbPath: join(dir, "test.sqlite"),
    publicDir: join(dir, "no-public"),
    reconnectGraceMs: 1500,
    messageMaxLength: 500,
    retentionHours: 24,
    rateLimitWindowMs: 10_000,
    rateLimitMax: 1000,
    logLevel: "silent",
    moderationEnabled: true,
    strikeLimit: 3,
    strikeWindowHours: 24,
    moderationWordsFile: "",
    reportSnapshotEnabled: false,
    adminToken: "",
    trustProxy: false,
    perIpMaxConnections: 1000,
    perIpSessionLimit: 1000,
    perIpSessionWindowMs: 60_000,
    botCheckDifficulty: 2,
    autoPauseReports: 3,
    autoPauseWindowHours: 24,
    perIpRateMax: 100_000,
    perIpRateWindowMs: 10_000,
    reportCooldownMs: 0,
    writeQueueLimit: 500,
    recentPartnerWindowMs: 600_000,
    maxQueueSize: 100_000,
    ...overrides
  };

  const built = await buildApp({ config, logger: false });
  const address = await built.app.listen({ host: "127.0.0.1", port: 0 });
  let closed = false;

  return {
    ...built,
    url: address,
    wsUrl: address.replace(/^http/, "ws") + "/ws",
    async close() {
      if (closed) return;
      closed = true;
      try {
        await built.app.close();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  };
}

interface Waiter {
  pred: (message: ServerMessage) => boolean;
  resolve: (message: ServerMessage) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function solvePow(challenge: string, difficulty: number): string {
  return solveBotCheck(challenge, difficulty);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class TestClient {
  readonly ws: WebSocket;
  private inbox: ServerMessage[] = [];
  private waiters: Waiter[] = [];
  private closed = false;
  private closeInfo: { code: number; reason: string } | null = null;
  private closeWaiters: Array<(info: { code: number; reason: string }) => void> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on("message", (data) => this.onMessage(data.toString()));
    ws.on("close", (code, reason) => {
      this.closed = true;
      this.closeInfo = { code, reason: reason.toString() };
      for (const waiter of this.closeWaiters.splice(0)) waiter(this.closeInfo);
      for (const waiter of this.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(`Socket closed (${code}) while waiting`));
      }
    });
    ws.on("error", () => {
      // Tests observe close codes and timeouts directly.
    });
  }

  static connect(url: string): Promise<TestClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const client = new TestClient(ws);
      ws.once("open", () => resolve(client));
      ws.once("error", reject);
    });
  }

  private onMessage(raw: string): void {
    const message = JSON.parse(raw) as ServerMessage;
    const index = this.waiters.findIndex((waiter) => waiter.pred(message));
    if (index >= 0) {
      const [waiter] = this.waiters.splice(index, 1);
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(message);
      }
      return;
    }
    this.inbox.push(message);
  }

  send(message: ClientMessage | Record<string, unknown>): void {
    this.ws.send(JSON.stringify(message));
  }

  sendRaw(raw: string): void {
    this.ws.send(raw);
  }

  next<T extends ServerMessage["type"]>(
    type: T,
    pred?: (message: MessageOf<T>) => boolean,
    timeoutMs = 2000
  ): Promise<MessageOf<T>> {
    const matches = (message: ServerMessage): message is MessageOf<T> =>
      message.type === type && (pred ? pred(message as MessageOf<T>) : true);

    const index = this.inbox.findIndex(matches);
    if (index >= 0) {
      const [message] = this.inbox.splice(index, 1);
      return Promise.resolve(message as MessageOf<T>);
    }

    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        pred: (message) => matches(message),
        resolve: (message) => resolve(message as MessageOf<T>),
        reject,
        timer: setTimeout(() => {
          const at = this.waiters.indexOf(waiter);
          if (at >= 0) this.waiters.splice(at, 1);
          reject(new Error(`Timed out waiting for server message "${type}"`));
        }, timeoutMs)
      };
      this.waiters.push(waiter);
    });
  }

  nextAny(
    types: ServerMessage["type"][],
    timeoutMs = 2000
  ): Promise<ServerMessage> {
    const index = this.inbox.findIndex((message) => types.includes(message.type));
    if (index >= 0) {
      const [message] = this.inbox.splice(index, 1);
      return Promise.resolve(message!);
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        pred: (message) => types.includes(message.type),
        resolve,
        reject,
        timer: setTimeout(() => {
          const at = this.waiters.indexOf(waiter);
          if (at >= 0) this.waiters.splice(at, 1);
          reject(new Error(`Timed out waiting for server message: ${types.join(", ")}`));
        }, timeoutMs)
      };
      this.waiters.push(waiter);
    });
  }

  async hello(token?: string, seatToken?: string): Promise<MessageOf<"ready">> {
    const base = {
      type: "hello" as const,
      // Like the bundled browser client: merge chunked history.
      historyChunks: true,
      ...(token ? { token } : {}),
      ...(seatToken ? { seatToken } : {})
    };
    this.send(base);
    const first = await this.nextAny(["ready", "challenge"]);
    if (first.type === "ready") return first;
    if (first.type === "challenge") {
      const pow = solvePow(first.challenge, first.difficulty);
      this.send({ ...base, pow });
      return this.next("ready");
    }
    throw new Error(`Unexpected reply to hello: ${first.type}`);
  }

  async expectNo(type: ServerMessage["type"], waitMs = 80): Promise<void> {
    await sleep(waitMs);
    if (this.inbox.some((message) => message.type === type)) {
      throw new Error(`Did not expect server message "${type}"`);
    }
  }

  waitClose(timeoutMs = 2000): Promise<{ code: number; reason: string }> {
    if (this.closeInfo) return Promise.resolve(this.closeInfo);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for socket close")), timeoutMs);
      this.closeWaiters.push((info) => {
        clearTimeout(timer);
        resolve(info);
      });
    });
  }

  async terminate(): Promise<void> {
    if (this.closed) return;
    const done = this.waitClose();
    this.ws.terminate();
    await done;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    const done = this.waitClose();
    this.ws.close();
    await done;
  }
}

export async function connectClient(
  server: TestServer,
  bag: TestClient[],
  token?: string
): Promise<{ client: TestClient; ready: MessageOf<"ready"> }> {
  const client = await TestClient.connect(server.wsUrl);
  bag.push(client);
  const ready = await client.hello(token);
  return { client, ready };
}

export async function matchPair(server: TestServer, bag: TestClient[]) {
  const aSide = await connectClient(server, bag);
  const bSide = await connectClient(server, bag);

  aSide.client.send({ type: "find" });
  await aSide.client.next("searching");

  bSide.client.send({ type: "find" });
  const [aMatched, bMatched] = await Promise.all([
    aSide.client.next("matched"),
    bSide.client.next("matched")
  ]);

  return { a: aSide.client, b: bSide.client, aReady: aSide.ready, bReady: bSide.ready, aMatched, bMatched };
}
