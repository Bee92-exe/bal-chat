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
  moderationWordsFile: string;
  reportSnapshotEnabled: boolean;
  adminToken: string;
  trustProxy: boolean;
  perIpMaxConnections: number;
  perIpSessionLimit: number;
  perIpSessionWindowMs: number;
  botCheckDifficulty: number;
  autoPauseReports: number;
  autoPauseWindowHours: number;
  perIpRateMax: number;
  perIpRateWindowMs: number;
  reportCooldownMs: number;
  writeQueueLimit: number;
  recentPartnerWindowMs: number;
  maxQueueSize: number;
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

export interface StartupWarning {
  code: string;
  message: string;
}

function isLoopbackHost(host: string): boolean {
  const value = host.trim().toLowerCase();
  return value === "127.0.0.1" || value === "localhost" || value === "::1" || value === "[::1]";
}

/** Non-fatal checks: the server still starts, but the log names what to fix. */
export function startupWarnings(config: Config): StartupWarning[] {
  const warnings: StartupWarning[] = [];
  if (config.adminToken.length > 0 && config.adminToken.length < 24) {
    warnings.push({
      code: "weak_admin_token",
      message: "ADMIN_TOKEN is shorter than 24 characters. Use a long random value."
    });
  }
  if (!isLoopbackHost(config.host)) {
    warnings.push({
      code: "public_bind",
      message: "HOST is not loopback. Put a TLS reverse proxy in front before public traffic."
    });
  }
  if (config.trustProxy && !isLoopbackHost(config.host)) {
    warnings.push({
      code: "trust_proxy",
      message:
        "TRUST_PROXY=true while HOST is public. Keep this port private to your proxy, or clients can spoof X-Forwarded-For."
    });
  }
  return warnings;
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
    strikeWindowHours: readInt(env, "STRIKE_WINDOW_HOURS", 24, 1, 720),
    moderationWordsFile: env.MODERATION_WORDS_FILE?.trim() || "",
    reportSnapshotEnabled: readBool(env, "REPORT_SNAPSHOT_ENABLED", false),
    adminToken: env.ADMIN_TOKEN?.trim() || "",
    trustProxy: readBool(env, "TRUST_PROXY", false),
    perIpMaxConnections: readInt(env, "PER_IP_MAX_CONNECTIONS", 20, 1, 10_000),
    perIpSessionLimit: readInt(env, "PER_IP_SESSION_LIMIT", 30, 1, 10_000),
    perIpSessionWindowMs: readInt(env, "PER_IP_SESSION_WINDOW_MS", 60_000, 1000, 3_600_000),
    botCheckDifficulty: readInt(env, "BOT_CHECK_DIFFICULTY", 2, 0, 6),
    autoPauseReports: readInt(env, "AUTO_PAUSE_REPORTS", 3, 0, 20),
    autoPauseWindowHours: readInt(env, "AUTO_PAUSE_WINDOW_HOURS", 24, 1, 168),
    perIpRateMax: readInt(env, "PER_IP_RATE_MAX", 60, 1, 100_000),
    perIpRateWindowMs: readInt(env, "PER_IP_RATE_WINDOW_MS", 10_000, 100, 600_000),
    reportCooldownMs: readInt(env, "REPORT_COOLDOWN_MS", 5_000, 0, 600_000),
    writeQueueLimit: readInt(env, "WRITE_QUEUE_LIMIT", 500, 1, 10_000),
    recentPartnerWindowMs: readInt(env, "RECENT_PARTNER_WINDOW_MS", 600_000, 0, 86_400_000),
    maxQueueSize: readInt(env, "MAX_QUEUE_SIZE", 2_000, 1, 100_000)
  };
}
