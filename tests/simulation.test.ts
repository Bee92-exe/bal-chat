import { describe, expect, it } from "vitest";
import { runSimulation } from "./sim-harness.js";

// Fixed seed set. Add a seed with SIM_SEED=123 to replay or explore one seed:
//   SIM_SEED=123 npx vitest run tests/simulation.test.ts
const FIXED_SEEDS = [1, 2, 3, 4, 5];
const extra = Number(process.env.SIM_SEED);
const SEEDS =
  Number.isInteger(extra) && extra > 0 && !FIXED_SEEDS.includes(extra) ? [...FIXED_SEEDS, extra] : FIXED_SEEDS;

describe("seeded simulation", () => {
  it("holds every core invariant across the fixed seed set", () => {
    for (const seed of SEEDS) {
      const result = runSimulation(seed, { steps: 250 });
      expect(result.error, `seed ${seed}`).toBeNull();
      expect(result.ok, `seed ${seed}`).toBe(true);
      expect(result.chats, `seed ${seed} made no chats`).toBeGreaterThan(0);
      expect(result.messages, `seed ${seed} sent no messages`).toBeGreaterThan(0);
    }
  });

  it("replays the same seed with the same actions and the same failure", () => {
    const first = runSimulation(7, { steps: 60 });
    const second = runSimulation(7, { steps: 60 });
    expect(first.ok).toBe(true);
    expect(second.log).toEqual(first.log);
    expect(second.chats).toBe(first.chats);
    expect(second.messages).toBe(first.messages);

    // Force a failure through the test hook. A failing seed must replay exactly.
    const probe = (step: number): void => {
      if (step === 12) throw new Error("forced failure");
    };
    const failedA = runSimulation(7, { steps: 60, probe });
    const failedB = runSimulation(7, { steps: 60, probe });
    expect(failedA.ok).toBe(false);
    expect(failedA.error).toContain("seed=7 step=12 action=");
    expect(failedA.error).toContain("forced failure");
    expect(failedB.error).toBe(failedA.error);
    expect(failedB.log).toEqual(failedA.log);
    expect(failedA.log).toHaveLength(12);
  });
});
