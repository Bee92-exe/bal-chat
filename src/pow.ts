// Memory-mixed proof of work shared by the server and the browser.
// The seed hash is expanded into a small table, mixed in place, and folded back
// to 32 bytes. Each attempt costs memory and branching work, not only hashing.

const TABLE_WORDS = 256;
const MIX_WORDS = 8;

function rotl32(value: number, bits: number): number {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0;
}

export function mixPowTable(seed: Uint8Array): Uint8Array {
  if (seed.length < 32) throw new Error("pow seed must be 32 bytes");

  const table = new Uint32Array(TABLE_WORDS);
  let state = 0x9e3779b9;
  for (let i = 0; i < MIX_WORDS; i += 1) {
    const at = i * 4;
    const word =
      ((seed[at]! << 24) | (seed[at + 1]! << 16) | (seed[at + 2]! << 8) | seed[at + 3]!) >>> 0;
    state = (state ^ word) >>> 0;
  }
  // xorshift32 never lets the state stay zero.
  if (state === 0) state = 0x6a09e667;
  for (let i = 0; i < TABLE_WORDS; i += 1) {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    table[i] = state;
  }

  // Two passes of data-dependent mixing make a precomputed table less useful.
  for (let pass = 0; pass < 2; pass += 1) {
    for (let i = 0; i < TABLE_WORDS; i += 1) {
      const j = table[i]! & (TABLE_WORDS - 1);
      const k = (i + j) & (TABLE_WORDS - 1);
      const mixed = (table[i]! + table[k]!) >>> 0;
      table[i] = (mixed ^ rotl32(table[j]!, (j & 15) + 1)) >>> 0;
    }
  }

  const out = new Uint8Array(32);
  for (let w = 0; w < MIX_WORDS; w += 1) {
    let acc = 0;
    for (let k = w; k < TABLE_WORDS; k += MIX_WORDS) acc = (acc ^ table[k]!) >>> 0;
    out[w * 4] = (acc >>> 24) & 0xff;
    out[w * 4 + 1] = (acc >>> 16) & 0xff;
    out[w * 4 + 2] = (acc >>> 8) & 0xff;
    out[w * 4 + 3] = acc & 0xff;
  }
  return out;
}
