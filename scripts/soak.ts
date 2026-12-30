/**
 * Soak test against a running BAL-Chat server.
 * Usage: npm run soak -- [ws-url]
 * Environment: DURATION_MS (default 60000), PAIRS (default 5), MESSAGES (default 5),
 * PAUSE_MS (default 200), SAMPLE_MS (default 5000), TIMEOUT_MS (default 30000),
 * ADMIN_TOKEN + ADMIN_OVERVIEW=1 (optional, both required)
 *
 * Each pair repeats a full chat: find, match, send messages, leave, then wait
 * PAUSE_MS. The pause keeps the client under the server's frame-flood limit.
 * The script reports client event-loop lag. With ADMIN_TOKEN and the
 * separate ADMIN_OVERVIEW=1 opt-in it also samples server memory from
 * /api/admin/overview, so a flat memory line is visible. An inherited
 * ADMIN_TOKEN alone is never sent: the WebSocket target must not select
 * the recipient of an administrator token by itself.
 * Raise limits on the test server (RATE_LIMIT_MAX, BOT_CHECK_DIFFICULTY=0).
 * Run this only against a dedicated test server: pairing uses the public
 * match queue, which this script cannot reserve. It checks that both test
 * clients landed in the same chat before sending, and leaves at once if not.
 */
import WebSocket from "ws";
import { solveBotCheck } from "../src/bot-check.js";
import { LoopLagMonitor } from "../src/loop-lag.js";

const url = process.argv[2] ?? "ws://127.0.0.1:3000/ws";
const durationMs = Number(process.env.DURATION_MS ?? 60_000);
const pairs = Number(process.env.PAIRS ?? 5);
const messages = Number(process.env.MESSAGES ?? 5);
const pauseMs = Number(process.env.PAUSE_MS ?? 200);
const sampleMs = Number(process.env.SAMPLE_MS ?? 5000);
const timeoutMs = Number(process.env.TIMEOUT_MS ?? 30_000);
const adminToken = process.env.ADMIN_TOKEN?.trim();
const adminOverviewOptIn = ["1", "true", "yes", "on"].includes(
  (process.env.ADMIN_OVERVIEW ?? "").trim().toLowerCase()
);
const runId = process.pid.toString(36);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class Client {
  private queue: Array<Record<string, unknown>> = [];
  private waiters: Array<{
    types: string[];
    resolve: (message: Record<string, unknown>) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  constructor(readonly ws: WebSocket) {
    ws.on("message", (data) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      const index = this.waiters.findIndex((waiter) => waiter.types.includes(message.type as string));
      if (index < 0) {
        this.queue.push(message);
        return;
      }
      const [waiter] = this.waiters.splice(index, 1);
      clearTimeout(waiter!.timer);
      waiter!.resolve(message);
    });
    ws.on("error", () => {
      // A close event rejects any pending waiter.
    });
    ws.on("close", (code, reason) => {
      for (const waiter of this.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(
          new Error(`Socket closed (${code} ${reason.toString()}) while waiting for ${waiter.types.join(" or ")}`)
        );
      }
    });
  }

  send(message: unknown): void {
    this.ws.send(JSON.stringify(message));
  }

  next(types: string[]): Promise<Record<string, unknown>> {
    const index = this.queue.findIndex((message) => types.includes(message.type as string));
    if (index >= 0) return Promise.resolve(this.queue.splice(index, 1)[0]!);
    return new Promise((resolve, reject) => {
      const waiter = {
        types,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          const queued = this.queue.map((message) => String(message.type)).join(", ");
          reject(new Error(`Timeout waiting for ${types.join(" or ")} (queued: ${queued || "none"})`));
        }, timeoutMs)
      };
      this.waiters.push(waiter);
    });
  }
}

// A hostile or broken server must not be able to hang the synchronous
// solver: a difficulty past the digest length can never be satisfied.
// Same bounds as scripts/loadtest.ts.
const MAX_BOT_CHECK_DIFFICULTY = 6;

async function start(): Promise<Client> {
  const ws = new WebSocket(url, { handshakeTimeout: timeoutMs });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  const client = new Client(ws);
  try {
    client.send({ type: "hello" });
    const first = await client.next(["ready", "challenge"]);
    if (first.type === "challenge") {
      const challenge = first.challenge;
      const difficulty = first.difficulty;
      if (
        typeof challenge !== "string" ||
        challenge.length === 0 ||
        challenge.length > 128 ||
        !Number.isInteger(difficulty) ||
        (difficulty as number) < 0 ||
        (difficulty as number) > MAX_BOT_CHECK_DIFFICULTY
      ) {
        throw new Error("Server sent an invalid bot-check challenge.");
      }
      const pow = solveBotCheck(challenge, difficulty as number);
      client.send({ type: "hello", pow });
      await client.next(["ready"]);
    }
  } catch (error) {
    // Do not leak the socket (or its timers) when startup fails; the
    // caller only receives a client on success.
    try {
      ws.terminate();
    } catch {
      // Already closed.
    }
    throw error;
  }
  return client;
}

async function adminOverview(signal?: AbortSignal): Promise<Record<string, unknown>> {
  const target = new URL(url);
  target.protocol = target.protocol === "wss:" ? "https:" : "http:";
  target.pathname = "/api/admin/overview";
  target.search = "";
  target.hash = "";
  const host = target.hostname.toLowerCase();
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  if (target.protocol !== "https:" && !loopback) {
    throw new Error("ADMIN_TOKEN is only sent over https:// to remote hosts. Use an https:// URL or loopback.");
  }
  // One controller carries both the request timeout and the caller's
  // cleanup abort, so a sample still in flight at the end of the run
  // cannot keep the process alive after the summary is printed.
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`Admin overview timed out after ${timeoutMs}ms`)),
    timeoutMs
  );
  const onAbort = (): void => controller.abort(signal?.reason);
  signal?.addEventListener("abort", onAbort, { once: true });
  let completed = false;
  try {
    const response = await fetch(target, {
      headers: { Authorization: `Bearer ${adminToken}` },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`Admin overview failed with status ${response.status}`);
    const overview = (await response.json()) as Record<string, unknown>;
    completed = true;
    return overview;
  } finally {
    // A non-2xx or unparseable response can leave its body open. Abort
    // before removing the timer and the caller's listener, so that body
    // cannot keep the process alive after the summary is printed. A
    // successful read keeps its deadline for the whole body.
    if (!completed) controller.abort();
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

let matchLock: Promise<void> = Promise.resolve();

/** Only one pair searches at a time, so test clients never cross-match. */
async function withMatchLock<T>(work: () => Promise<T>): Promise<T> {
  const previous = matchLock;
  let release!: () => void;
  matchLock = new Promise((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await work();
  } finally {
    release();
  }
}

async function runPair(pairIndex: number, deadline: number, stats: { chats: number; messages: number }) {
  const a = await start();
  const b = await start();
  let round = 0;
  try {
    while (Date.now() < deadline) {
      round += 1;
      await withMatchLock(async () => {
        a.send({ type: "find" });
        await a.next(["searching"]);
        b.send({ type: "find" });
        await b.next(["searching"]);
        const [matchedA, matchedB] = await Promise.all([a.next(["matched"]), b.next(["matched"])]);
        if (matchedA.chatId !== matchedB.chatId) {
          // The public queue paired a test client with someone else. Leave
          // both chats before any synthetic message can be sent.
          a.send({ type: "leave" });
          b.send({ type: "leave" });
          throw new Error(
            "Soak clients matched into different chats. The queue is shared with other users; run soak against a dedicated test server."
          );
        }
      });
      for (let m = 0; m < messages && Date.now() < deadline; m += 1) {
        a.send({ type: "send", clientMsgId: `soak-${runId}-${pairIndex}-${round}-${m}`, text: `soak ${round}-${m}` });
        const ack = await a.next(["ack", "error"]);
        if (ack.type === "ack") {
          await b.next(["message"]);
          stats.messages += 1;
        }
      }
      a.send({ type: "leave" });
      await a.next(["left"]);
      await b.next(["partner_left"]);
      stats.chats += 1;
      await sleep(Math.max(0, Math.min(pauseMs, deadline - Date.now())));
    }
  } finally {
    for (const client of [a, b]) {
      try {
        client.ws.close();
      } catch {
        // Already closed.
      }
    }
  }
}

async function main(): Promise<void> {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new Error("DURATION_MS must be a positive number of milliseconds.");
  }
  if (!Number.isInteger(pairs) || pairs < 1) throw new Error("PAIRS must be a whole number of 1 or more.");
  if (!Number.isInteger(messages) || messages < 1) {
    throw new Error("MESSAGES must be a whole number of 1 or more.");
  }
  if (!Number.isFinite(pauseMs) || pauseMs < 0) {
    throw new Error("PAUSE_MS must be 0 or more.");
  }
  if (!Number.isFinite(sampleMs) || sampleMs <= 0) {
    throw new Error("SAMPLE_MS must be a positive number of milliseconds.");
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error("TIMEOUT_MS must be a positive number of milliseconds.");
  }

  const lag = new LoopLagMonitor();
  lag.start();
  // Aggregate as samples arrive instead of retaining the series: a long
  // or frequently sampled run must not spread every sample into
  // Math.min/Math.max (argument-limit throw) before printing results.
  interface MemoryAggregate {
    count: number;
    first: { rssMb: number; heapUsedMb: number };
    last: { rssMb: number; heapUsedMb: number };
    min: { rssMb: number; heapUsedMb: number };
    max: { rssMb: number; heapUsedMb: number };
  }
  let memoryAggregate: MemoryAggregate | null = null;
  let sampler: ReturnType<typeof setInterval> | undefined;
  const sampleAbort = new AbortController();
  if (adminToken && adminOverviewOptIn) {
    const takeSample = async (): Promise<void> => {
      const overview = await adminOverview(sampleAbort.signal);
      const memory = overview.memory as { rssMb: unknown; heapUsedMb: unknown } | undefined;
      // Only finite numbers reach the summary: a parseable response with
      // an unconvertible memory field must not throw during aggregation
      // and lose the chat results with it.
      if (
        memory &&
        typeof memory.rssMb === "number" &&
        Number.isFinite(memory.rssMb) &&
        typeof memory.heapUsedMb === "number" &&
        Number.isFinite(memory.heapUsedMb)
      ) {
        const sample = { rssMb: memory.rssMb, heapUsedMb: memory.heapUsedMb };
        if (!memoryAggregate) {
          memoryAggregate = {
            count: 1,
            first: sample,
            last: sample,
            min: { ...sample },
            max: { ...sample }
          };
        } else {
          memoryAggregate.count += 1;
          memoryAggregate.last = sample;
          memoryAggregate.min.rssMb = Math.min(memoryAggregate.min.rssMb, sample.rssMb);
          memoryAggregate.min.heapUsedMb = Math.min(
            memoryAggregate.min.heapUsedMb,
            sample.heapUsedMb
          );
          memoryAggregate.max.rssMb = Math.max(memoryAggregate.max.rssMb, sample.rssMb);
          memoryAggregate.max.heapUsedMb = Math.max(
            memoryAggregate.max.heapUsedMb,
            sample.heapUsedMb
          );
        }
      }
    };
    // Best effort, like the later samples: the admin overview is optional
    // telemetry, so a refused credential or unavailable endpoint must not
    // stop the chat traffic this script exists to generate.
    await takeSample().catch((error: unknown) => {
      console.error(
        `Admin overview sampling unavailable, continuing soak without it: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    });
    sampler = setInterval(() => void takeSample().catch(() => undefined), sampleMs);
    sampler.unref();
  }

  const stats = { chats: 0, messages: 0 };
  const deadline = Date.now() + durationMs;
  let lagStats: ReturnType<LoopLagMonitor["snapshot"]>;
  try {
    await Promise.all(
      Array.from({ length: pairs }, (_, index) => runPair(index, deadline, stats))
    );
    lagStats = lag.snapshot();
  } finally {
    if (sampler) clearInterval(sampler);
    // Abort any sample still in flight; its result would be discarded.
    sampleAbort.abort();
    lag.stop();
  }

  const aggregate = memoryAggregate as MemoryAggregate | null;
  const summary = (key: "rssMb" | "heapUsedMb") =>
    !aggregate
      ? null
      : {
          first: aggregate.first[key],
          last: aggregate.last[key],
          min: aggregate.min[key],
          max: aggregate.max[key]
        };

  console.log(
    JSON.stringify({
      url,
      mode: "soak",
      durationMs,
      pairs,
      chats: stats.chats,
      messages: stats.messages,
      eventLoopLagMs: lagStats,
      ...(adminToken && !adminOverviewOptIn
        ? {
            serverMemorySkipped:
              "ADMIN_TOKEN is set but ADMIN_OVERVIEW is not 1, so the token was not sent."
          }
        : {}),
      serverMemoryMb: !aggregate
        ? null
        : {
            samples: aggregate.count,
            rss: summary("rssMb"),
            heapUsed: summary("heapUsedMb")
          }
    })
  );
  await sleep(100);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
