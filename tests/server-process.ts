import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

export interface ChildServer {
  url: string;
  wsUrl: string;
  dir: string;
  dbPath: string;
  output(): string;
  /** Hard kill, like a power cut or kill -9. */
  kill(): Promise<void>;
  /** Normal stop signal. */
  stop(): Promise<void>;
  cleanup(): void;
}

export interface StartChildOptions {
  dataDir?: string;
  env?: Record<string, string>;
}

// Every setting loadConfig reads, pinned to a fixed test value. The child
// also loads .env through src/server/main.ts, but dotenv never overrides a
// variable that is already set, so pinning all of them keeps both the
// developer environment and .env from leaking into these tests. Deliberate
// options.env overrides still win.
const FIXED_APP_ENV: Record<string, string> = {
  HOST: "127.0.0.1",
  RECONNECT_GRACE_MS: "30000",
  MESSAGE_MAX_LENGTH: "500",
  RETENTION_HOURS: "24",
  RATE_LIMIT_WINDOW_MS: "10000",
  RATE_LIMIT_MAX: "20",
  LOG_LEVEL: "silent",
  MODERATION_ENABLED: "true",
  MODERATION_WORDS_FILE: "",
  REPORT_SNAPSHOT_ENABLED: "false",
  STRIKE_LIMIT: "3",
  STRIKE_WINDOW_HOURS: "24",
  ADMIN_TOKEN: "",
  TRUST_PROXY: "false",
  PER_IP_MAX_CONNECTIONS: "20",
  PER_IP_SESSION_LIMIT: "30",
  PER_IP_SESSION_WINDOW_MS: "60000",
  BOT_CHECK_DIFFICULTY: "2",
  AUTO_PAUSE_REPORTS: "3",
  AUTO_PAUSE_WINDOW_HOURS: "24",
  PER_IP_RATE_MAX: "60",
  PER_IP_RATE_WINDOW_MS: "10000",
  REPORT_COOLDOWN_MS: "5000",
  WRITE_QUEUE_LIMIT: "500",
  RECENT_PARTNER_WINDOW_MS: "600000",
  MAX_QUEUE_SIZE: "2000"
};

export async function startChildServer(options: StartChildOptions = {}): Promise<ChildServer> {
  const createdDir = options.dataDir === undefined;
  const dir = options.dataDir ?? mkdtempSync(join(tmpdir(), "bal-chat-proc-"));
  const dbPath = join(dir, "test.sqlite");
  const port = await freePort();
  const child: ChildProcess = spawn(process.execPath, ["--import", "tsx", "src/server/main.ts"], {
    cwd: process.cwd(),
    env: {
      // Only the process basics the runtime needs, not the whole environment.
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      SystemRoot: process.env.SystemRoot ?? "",
      TEMP: process.env.TEMP ?? "",
      TMP: process.env.TMP ?? "",
      ...FIXED_APP_ENV,
      PORT: String(port),
      DB_PATH: dbPath,
      PUBLIC_DIR: join(dir, "no-public"),
      ...options.env
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });

  let exited = false;
  child.once("exit", () => {
    exited = true;
  });

  const waitExit = (limitMs: number): Promise<void> =>
    new Promise((resolve) => {
      if (exited) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
      }, limitMs);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });

  const url = `http://127.0.0.1:${port}`;
  const started = Date.now();
  let ready = false;
  try {
    while (Date.now() - started < 20_000) {
      if (exited) throw new Error(`Server exited before it was ready:\n${output}`);
      try {
        const response = await fetch(`${url}/api/health`);
        if (response.ok) {
          ready = true;
          break;
        }
      } catch {
        // Not listening yet.
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!ready) {
      throw new Error(`Server did not become ready in 20s:\n${output}`);
    }
  } catch (error) {
    // Release what this call owns: stop and reap the child, and remove the
    // temporary directory only when this call created it. A caller-supplied
    // dataDir (crash-safety restart) must survive a failed start.
    if (!exited) child.kill("SIGKILL");
    await waitExit(5_000);
    if (createdDir) rmSync(dir, { recursive: true, force: true });
    throw error;
  }

  return {
    url,
    wsUrl: url.replace(/^http/, "ws") + "/ws",
    dir,
    dbPath,
    output: () => output,
    async kill() {
      if (exited) return;
      child.kill("SIGKILL");
      await waitExit(5_000);
    },
    async stop() {
      if (exited) return;
      child.kill("SIGTERM");
      await waitExit(5_000);
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}
