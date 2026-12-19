// Shared test helpers for timing-independent tests (#31). Never wait a fixed
// time and hope the runner was fast enough: wait for the condition itself, or
// run the code under test on a virtual clock.
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

/**
 * Resolve once `predicate()` is truthy; polls every `interval` ms and fails
 * with `message` after `timeout` ms. The timeout only guards against a hang —
 * on a fast machine the wait ends after the first interval.
 */
export async function waitFor(predicate, { timeout = 5_000, interval = 10, message = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() >= deadline) throw new Error(`waitFor: ${message} not met within ${timeout} ms`);
    await new Promise((r) => setTimeout(r, interval));
  }
}

/**
 * Virtual clock for waitForImport({ clock }): sleep() advances the time
 * instantly, so deadlines and poll counts are exact on any runner. `advance()`
 * lets a fake request "take" virtual time.
 */
export function virtualClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
    advance: (ms) => {
      t += ms;
    },
    elapsed: () => t - start,
  };
}

/**
 * The V8 garbage collector, or undefined when it cannot be exposed. Prefers
 * `global.gc` (node --expose-gc); otherwise tries to enable it at runtime,
 * which works on Node 20/22 but is not guaranteed. Memory tests skip when
 * this returns undefined instead of failing on an unrelated runtime change.
 */
export function exposeGc() {
  if (typeof globalThis.gc === "function") return globalThis.gc;
  try {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc");
    return typeof gc === "function" ? gc : undefined;
  } catch {
    return undefined;
  }
}

export const GC_UNAVAILABLE =
  "garbage collector není dostupný (spusť node s --expose-gc) — test uvolnění paměti přeskočen";
