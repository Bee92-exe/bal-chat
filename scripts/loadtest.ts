/**
 * Load test against a running BAL-Chat server.
 * Usage: npm run loadtest -- [ws-url]
 * Environment: PAIRS (default 20), MESSAGES (default 10), BOTH_SIDES (default 0),
 * PRESSURE (default 0), QUIET_WAIT_MS (default 0), ADMIN_TOKEN (optional)
 *
 * Pairs are matched one at a time first, so test clients never cross-match.
 * After every pair is ready, all pairs send messages at the same time.
 * PRESSURE=1 sends all MESSAGES at once per sender and reports rate-limit
 * errors, retry waits, and adaptive penalty steps. With QUIET_WAIT_MS set,
 * it waits, then sends a second burst from the same seats. ADMIN_TOKEN adds
 * server metrics from /api/admin/overview before and after the wait.
 * Every run prints client event-loop lag percentiles. With ADMIN_TOKEN and
 * ADMIN_OVERVIEW=1 it also prints server event-loop lag and memory from
 * /api/admin/overview. The token is only sent when the operator also sets
 * ADMIN_OVERVIEW=1, so an ambient token is never sent to a target by
 * accident in any mode.
 */
import WebSocket from "ws";
import { solveBotCheck } from "../src/bot-check.js";
import { LoopLagMonitor } from "../src/loop-lag.js";

const url = process.argv[2] ?? "ws://127.0.0.1:3000/ws";
const pairs = Number(process.env.PAIRS ?? 20);
const messages = Number(process.env.MESSAGES ?? 10);
const bothSides = ["1", "true", "yes", "on"].includes(
  (process.env.BOTH_SIDES ?? "").trim().toLowerCase()
);
const pressure = ["1", "true", "yes", "on"].includes(
  (process.env.PRESSURE ?? "").trim().toLowerCase()
);
const quietWaitMs = Number(process.env.QUIET_WAIT_MS ?? 0);
const adminToken = process.env.ADMIN_TOKEN?.trim();
const adminOverviewOptIn = ["1", "true", "yes", "on"].includes(
  (process.env.ADMIN_OVERVIEW ?? "").trim().toLowerCase()
);
const timeoutMs = Number(process.env.TIMEOUT_MS ?? 30_000);
const runId = process.pid.toString(36);
const MAX_BOT_CHECK_DIFFICULTY = 6;
const sockets: WebSocket[] = [];
const lag = new LoopLagMonitor();
lag.start();

interface AdminOverview {
  metrics?: { totals?: Record<string, number> };
  eventLoopLag?: { p50Ms: number; p95Ms: number; p99Ms: number; maxMs: number };
  memory?: { rssMb: number; heapUsedMb: number };
}

class Inbox {
  private queue: Array<Record<string, unknown>> = [];
  private waiters = new Set<() => void>();

  push(message: Record<string, unknown>): void {
    this.queue.push(message);
    for (const wake of [...this.waiters]) wake();
  }

  waitFor(type: string, count = 1, limitMs = timeoutMs): Promise<Array<Record<string, unknown>>> {
    return this.waitAny([type], count, limitMs);
  }

  waitAny(
    types: string[],
    count = 1,
    limitMs = timeoutMs
  ): Promise<Array<Record<string, unknown>>> {
    const take = (): Array<Record<string, unknown>> | null => {
      const picked: Array<Record<string, unknown>> = [];
      const rest: Array<Record<string, unknown>> = [];
      for (const message of this.queue) {
        if (picked.length < count && types.includes(message.type as string)) picked.push(message);
        else rest.push(message);
      }
      if (picked.length < count) return null;
      this.queue = rest;
      return picked;
    };

    const immediate = take();
    if (immediate) return Promise.resolve(immediate);

    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const finish = (action: () => void): void => {
        clearTimeout(timer);
        this.waiters.delete(wake);
        action();
      };
      const wake = (): void => {
        const got = take();
        if (got) finish(() => resolve(got));
      };
      timer = setTimeout(() => {
        finish(() => reject(new Error(`Timeout waiting for ${count} ${types.join(" or ")}`)));
      }, limitMs);
      this.waiters.add(wake);
    });
  }
}

interface Client {
  ws: WebSocket;
  inbox: Inbox;
}

async function connect(): Promise<Client> {
  const ws = new WebSocket(url, { handshakeTimeout: timeoutMs });
  sockets.push(ws);
  const inbox = new Inbox();
  ws.on("message", (data) => {
    try {
      inbox.push(JSON.parse(data.toString()) as Record<string, unknown>);
    } catch {
      // Ignore a frame that is not JSON.
    }
  });
  ws.on("error", () => {
    // A failed connection rejects the open promise or ends a waiter with a timeout.
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return { ws, inbox };
}

async function start(): Promise<Client> {
  const client = await connect();
  const hello = { type: "hello" };
  client.ws.send(JSON.stringify(hello));
  const first = await client.inbox.waitAny(["ready", "challenge"], 1);
  if (first[0]?.type === "challenge") {
    const challenge = first[0].challenge;
    const difficulty = first[0].difficulty;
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
    client.ws.send(JSON.stringify({ ...hello, pow }));
    await client.inbox.waitFor("ready", 1);
  }
  return client;
}

interface ReadyPair {
  a: Client;
  b: Client;
}

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]" ||
    host.endsWith(".localhost")
  );
}

async function readAdminOverview(): Promise<AdminOverview | null> {
  // Separate opt-in: an inherited ADMIN_TOKEN alone never selects a
  // recipient; the operator must also set ADMIN_OVERVIEW=1 for this target.
  if (!adminToken || !adminOverviewOptIn) return null;
  let target = process.env.ADMIN_OVERVIEW_URL;
  if (!target) {
    const parsed = new URL(url);
    parsed.protocol = parsed.protocol === "wss:" ? "https:" : "http:";
    parsed.pathname = "/api/admin/overview";
    parsed.search = "";
    parsed.hash = "";
    target = parsed.toString();
  }
  const parsedTarget = new URL(target);
  // Never send the admin token in clear text to a remote host.
  if (parsedTarget.protocol !== "https:" && !isLoopbackHost(parsedTarget.hostname)) {
    throw new Error(
      "ADMIN_TOKEN is only sent over https:// to remote hosts. Use an https:// URL or a loopback address."
    );
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let completed = false;
  try {
    const response = await fetch(target, {
      headers: { Authorization: `Bearer ${adminToken}` },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`Admin overview failed with status ${response.status}`);
    const overview = (await response.json()) as AdminOverview;
    completed = true;
    return overview;
  } finally {
    // Abort an unread or unparseable body before removing its deadline,
    // so its socket cannot keep the process alive after the report.
    if (!completed) controller.abort();
    clearTimeout(timer);
  }
}

/** Admin telemetry must never suppress the chat report after the work ran. */
async function readAdminOverviewSafely(): Promise<{
  overview: AdminOverview | null;
  error: string | null;
}> {
  try {
    return { overview: await readAdminOverview(), error: null };
  } catch (error) {
    return { overview: null, error: error instanceof Error ? error.message : String(error) };
  }
}

async function main(): Promise<void> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error("TIMEOUT_MS must be a positive number of milliseconds.");
  }
  if (!Number.isInteger(pairs) || pairs < 1) throw new Error("PAIRS must be a whole number of 1 or more.");
  if (!Number.isInteger(messages) || messages < 1) {
    throw new Error("MESSAGES must be a whole number of 1 or more.");
  }
  if (!Number.isFinite(quietWaitMs) || quietWaitMs < 0) {
    throw new Error("QUIET_WAIT_MS must be a whole number of 0 or more.");
  }

  const ready: ReadyPair[] = [];
  const setupStarted = Date.now();

  // Match pairs one at a time. Only one pair waits in the queue at a time,
  // so the script's own clients can never match across pairs.
  for (let i = 0; i < pairs; i += 1) {
    const a = await start();
    const b = await start();

    a.ws.send(JSON.stringify({ type: "find" }));
    await a.inbox.waitFor("searching", 1);
    b.ws.send(JSON.stringify({ type: "find" }));
    const [[aMatched], [bMatched]] = await Promise.all([
      a.inbox.waitFor("matched", 1),
      b.inbox.waitFor("matched", 1)
    ]);
    if (aMatched?.chatId !== bMatched?.chatId) {
      throw new Error(`Pair ${i + 1} matched with another pair. Stop and check the queue.`);
    }
    ready.push({ a, b });
  }
  const setupMs = Date.now() - setupStarted;

  if (pressure) {
    const runPressurePhase = async (phase: number) => {
      const started = Date.now();
      const runPressure = async (
        sender: Client,
        receiver: Client,
        pairIndex: number,
        tag: string
      ) => {
        const sentAt = Date.now();
        for (let m = 0; m < messages; m += 1) {
          const clientMsgId = `lt-${runId}-p${phase}-${pairIndex}-${tag}-${m}`;
          sender.ws.send(
            JSON.stringify({
              type: "send",
              clientMsgId,
              text: `pressure phase ${phase} message ${m}`
            })
          );
        }
        const responses = await sender.inbox.waitAny(["ack", "error"], messages);
        let acked = 0;
        const waitSeconds: number[] = [];
        const otherErrors: string[] = [];
        for (const response of responses) {
          if (response.type === "ack") {
            acked += 1;
            continue;
          }
          if (response.code === "rate_limited") {
            const match = /Wait (\d+) second/.exec(String(response.message ?? ""));
            waitSeconds.push(match ? Number(match[1]) : 0);
          } else {
            otherErrors.push(`${String(response.code)}: ${String(response.message)}`);
          }
        }
        if (acked > 0) await receiver.inbox.waitFor("message", acked);
        return { acked, waitSeconds, otherErrors, elapsedMs: Date.now() - sentAt };
      };

      const results = await Promise.all(
        ready.flatMap((pair, index) => {
          const jobs = [runPressure(pair.a, pair.b, index, "a")];
          if (bothSides) jobs.push(runPressure(pair.b, pair.a, index, "b"));
          return jobs;
        })
      );

      const elapsedMs = Date.now() - started;
      const waitCounts = new Map<number, number>();
      const otherErrors: string[] = [];
      let accepted = 0;
      let rateLimitedErrors = 0;
      for (const result of results) {
        accepted += result.acked;
        rateLimitedErrors += result.waitSeconds.length;
        for (const wait of result.waitSeconds) {
          waitCounts.set(wait, (waitCounts.get(wait) ?? 0) + 1);
        }
        otherErrors.push(...result.otherErrors);
      }
      if (otherErrors.length > 0) {
        throw new Error(`Unexpected error in pressure run: ${otherErrors[0]}`);
      }
      const totalAttempts = results.length * messages;
      const waitSecondsHistogram: Record<string, number> = {};
      for (const [wait, count] of [...waitCounts.entries()].sort((a, b) => a[0] - b[0])) {
        waitSecondsHistogram[String(wait)] = count;
      }
      return {
        elapsedMs,
        totalAttempts,
        accepted,
        rejected: totalAttempts - accepted,
        rateLimitedErrors,
        attemptsPerSecond: Math.round((totalAttempts / Math.max(1, elapsedMs)) * 1000),
        waitSecondsHistogram,
        maxWaitSeconds: Math.max(0, ...waitCounts.keys()),
        senders: results.length
      };
    };

    const phase1Started = Date.now();
    const initial = await readAdminOverviewSafely();
    const overviewInitial = initial.overview;
    const metricsInitial = overviewInitial?.metrics?.totals ?? null;
    const phase1 = await runPressurePhase(1);
    const afterPhase1 = await readAdminOverviewSafely();
    const metricsBeforeWait = afterPhase1.overview?.metrics?.totals ?? null;

    const output: Record<string, unknown> = {
      url,
      mode: "pressure",
      pairs,
      bothSides,
      messagesPerSide: messages,
      setupMs,
      ...phase1
    };
    if (metricsInitial) output.serverMetricsInitial = metricsInitial;
    if (overviewInitial?.eventLoopLag) {
      output.serverEventLoopLagInitialMs = overviewInitial.eventLoopLag;
    }
    if (overviewInitial?.memory) output.serverMemoryInitialMb = overviewInitial.memory;
    // Headline server measurements come from after the pressure workload,
    // not from the baseline taken before it.
    if (afterPhase1.overview?.eventLoopLag) {
      output.serverEventLoopLagMs = afterPhase1.overview.eventLoopLag;
    }
    if (afterPhase1.overview?.memory) output.serverMemoryMb = afterPhase1.overview.memory;
    const adminErrors = [initial.error, afterPhase1.error].filter(Boolean);
    if (adminErrors.length > 0) output.serverMetricsError = adminErrors[0];

    if (quietWaitMs > 0) {
      output.quietWaitMs = quietWaitMs;
      if (metricsBeforeWait) output.serverMetricsBeforeWait = metricsBeforeWait;
      await sleep(quietWaitMs);
      const afterQuiet = await readAdminOverviewSafely();
      const metricsAfterQuiet = afterQuiet.overview?.metrics?.totals ?? null;
      const phase2 = await runPressurePhase(2);
      output.phase2 = phase2;
      output.totalElapsedMs = Date.now() - phase1Started;
      if (metricsAfterQuiet) output.serverMetricsAfterQuiet = metricsAfterQuiet;
      const afterSecondBurst = await readAdminOverviewSafely();
      const metricsAfterSecondBurst = afterSecondBurst.overview?.metrics?.totals ?? null;
      if (metricsAfterSecondBurst) {
        output.serverMetricsAfterSecondBurst = metricsAfterSecondBurst;
      }
      if (afterSecondBurst.overview?.eventLoopLag) {
        output.serverEventLoopLagMs = afterSecondBurst.overview.eventLoopLag;
      }
      if (afterSecondBurst.overview?.memory) {
        output.serverMemoryMb = afterSecondBurst.overview.memory;
      }
      const laterAdminError = afterQuiet.error ?? afterSecondBurst.error;
      if (laterAdminError && !output.serverMetricsError) {
        output.serverMetricsError = laterAdminError;
      }
    } else if (metricsBeforeWait) {
      output.serverMetricsAfterBurst = metricsBeforeWait;
    }

    // Capture client lag after the final burst (phase two when present),
    // so stalls during the second burst appear in the report.
    output.eventLoopLagMs = lag.snapshot();
    if (adminToken && !adminOverviewOptIn) {
      output.serverMetricsSkipped =
        "ADMIN_TOKEN is set but ADMIN_OVERVIEW is not 1, so the token was not sent.";
    }
    console.log(JSON.stringify(output));
  } else {
    const latencies: number[] = [];
    const started = Date.now();

    const sendLoop = async (sender: Client, receiver: Client, pairIndex: number, tag: string) => {
      for (let m = 0; m < messages; m += 1) {
        const clientMsgId = `lt-${runId}-${pairIndex}-${tag}-${m}`;
        const sentAt = Date.now();
        sender.ws.send(JSON.stringify({ type: "send", clientMsgId, text: `load message ${m}` }));
        await Promise.all([
          sender.inbox.waitFor("ack", 1),
          receiver.inbox.waitFor("message", 1)
        ]);
        latencies.push(Date.now() - sentAt);
      }
    };

    // All pairs send together after setup.
    await Promise.all(
      ready.flatMap((pair, index) => {
        const jobs = [sendLoop(pair.a, pair.b, index, "a")];
        if (bothSides) jobs.push(sendLoop(pair.b, pair.a, index, "b"));
        return jobs;
      })
    );

    const elapsedMs = Date.now() - started;
    latencies.sort((x, y) => x - y);
    const totalMessages = latencies.length;

    const output: Record<string, unknown> = {
      url,
      mode: "normal",
      pairs,
      bothSides,
      messagesPerPair: messages * (bothSides ? 2 : 1),
      totalMessages,
      setupMs,
      elapsedMs,
      messagesPerSecond: Math.round((totalMessages / Math.max(1, elapsedMs)) * 1000),
      p50Ms: percentile(latencies, 0.5),
      p95Ms: percentile(latencies, 0.95),
      p99Ms: percentile(latencies, 0.99),
      maxMs: latencies[latencies.length - 1] ?? 0,
      eventLoopLagMs: lag.snapshot()
    };
    if (adminToken && adminOverviewOptIn) {
      const { overview, error } = await readAdminOverviewSafely();
      if (overview?.eventLoopLag) output.serverEventLoopLagMs = overview.eventLoopLag;
      if (overview?.memory) output.serverMemoryMb = overview.memory;
      if (error) output.serverMetricsError = error;
    } else if (adminToken) {
      output.serverMetricsSkipped =
        "ADMIN_TOKEN is set but ADMIN_OVERVIEW is not 1, so the token was not sent in normal mode.";
    }
    console.log(JSON.stringify(output));
  }

  lag.stop();
  for (const ws of sockets) ws.close();
  await new Promise((resolve) => setTimeout(resolve, 100));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  for (const ws of sockets) {
    try {
      ws.terminate();
    } catch {
      // Already closed.
    }
  }
  process.exit(1);
});
