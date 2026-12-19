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

export async function startChildServer(options: StartChildOptions = {}): Promise<ChildServer> {
  const dir = options.dataDir ?? mkdtempSync(join(tmpdir(), "bal-chat-proc-"));
  const dbPath = join(dir, "test.sqlite");
  const port = await freePort();
  const child: ChildProcess = spawn(process.execPath, ["--import", "tsx", "src/server/main.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      DB_PATH: dbPath,
      PUBLIC_DIR: join(dir, "no-public"),
      LOG_LEVEL: "silent",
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

  const url = `http://127.0.0.1:${port}`;
  const started = Date.now();
  let ready = false;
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
    child.kill("SIGKILL");
    throw new Error(`Server did not become ready in 20s:\n${output}`);
  }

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
