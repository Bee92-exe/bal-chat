import { createHash } from "node:crypto";
import { mixPowTable } from "./pow.js";

/** Final bot-check digest for a challenge and nonce, as lowercase hex. */
export function botCheckDigestHex(challenge: string, nonce: string): string {
  const seed = createHash("sha256").update(`${challenge}:${nonce}`).digest();
  const mixed = mixPowTable(seed);
  return createHash("sha256").update(mixed).digest("hex");
}

export function verifyBotCheck(challenge: string, nonce: string, difficulty: number): boolean {
  if (difficulty <= 0) return true;
  if (typeof nonce !== "string" || nonce.length === 0 || nonce.length > 64) return false;
  return botCheckDigestHex(challenge, nonce).startsWith("0".repeat(difficulty));
}

/** Small solver used by tests and scripts. The browser has its own async solver. */
export function solveBotCheck(challenge: string, difficulty: number): string {
  const prefix = "0".repeat(difficulty);
  for (let nonce = 0; ; nonce += 1) {
    const value = String(nonce);
    if (botCheckDigestHex(challenge, value).startsWith(prefix)) return value;
  }
}
