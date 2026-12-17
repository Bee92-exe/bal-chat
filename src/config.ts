export interface Config {
  host: string;
  port: number;
  dbPath: string;
  publicDir: string;
  reconnectGraceMs: number;
  messageMaxLength: number;
  retentionHours: number;
  rateLimitWindowMs: number;
  rateLimitMax: number;
  logLevel: string;
  moderationEnabled: boolean;
  strikeLimit: number;
  strikeWindowHours: number;
}

const LOG_LEVELS = new Set(["fatal", "error", "warn", "info", "debug", "trace", "silent"]);

function readInt(
  env: NodeJS.ProcessEnv,
  key: string,
  fallback: number,
  min: number,
  max: number
): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") return fallback;

  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be a whole number from ${min} to ${max}. Got "${raw}".`);
  }
  return value;
}

function readBool(env: NodeJS.ProcessEnv, key: string, fallback: boolean): boolean {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") return fallback;

  const value = raw.trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(value)) return true;
  if (["false", "0", "no", "off"].includes(value)) return false;
  throw new Error(`${key} must be true or false. Got "${raw}".`);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const logLevel = (env.LOG_LEVEL ?? "info").trim().toLowerCase();
  if (!LOG_LEVELS.has(logLevel)) {
    throw new Error(`LOG_LEVEL must be one of: ${[...LOG_LEVELS].join(", ")}.`);
  }

  return {
    host: env.HOST?.trim() || "127.0.0.1",
    port: readInt(env, "PORT", 3000, 1, 65535),
    dbPath: env.DB_PATH?.trim() || "./data/bal-chat.db",
    publicDir: env.PUBLIC_DIR?.trim() || "./web/dist",
    reconnectGraceMs: readInt(env, "RECONNECT_GRACE_MS", 30_000, 100, 600_000),
    messageMaxLength: readInt(env, "MESSAGE_MAX_LENGTH", 500, 1, 5000),
    retentionHours: readInt(env, "RETENTION_HOURS", 24, 1, 2160),
    rateLimitWindowMs: readInt(env, "RATE_LIMIT_WINDOW_MS", 10_000, 100, 600_000),
    rateLimitMax: readInt(env, "RATE_LIMIT_MAX", 20, 1, 10_000),
    logLevel,
    moderationEnabled: readBool(env, "MODERATION_ENABLED", true),
    strikeLimit: readInt(env, "STRIKE_LIMIT", 3, 1, 20),
    strikeWindowHours: readInt(env, "STRIKE_WINDOW_HOURS", 24, 1, 720)
  };
}
