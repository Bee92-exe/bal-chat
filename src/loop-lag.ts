import { monitorEventLoopDelay } from "node:perf_hooks";

export interface LoopLagStats {
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
}

/**
 * Measures how long callbacks wait for the event loop while it is enabled.
 * Percentiles are read from the histogram and reported in milliseconds.
 */
export class LoopLagMonitor {
  private readonly histogram = monitorEventLoopDelay({ resolution: 20 });
  private running = false;

  start(): void {
    if (this.running) return;
    this.running = true;
    this.histogram.enable();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.histogram.disable();
    this.histogram.reset();
  }

  snapshot(): LoopLagStats {
    // Histogram values are in nanoseconds; round to 0.1 ms.
    const ms = (ns: number): number => (Number.isFinite(ns) && ns > 0 ? Math.round(ns / 1e5) / 10 : 0);
    return {
      p50Ms: ms(this.histogram.percentile(50)),
      p95Ms: ms(this.histogram.percentile(95)),
      p99Ms: ms(this.histogram.percentile(99)),
      maxMs: ms(this.histogram.max)
    };
  }
}
