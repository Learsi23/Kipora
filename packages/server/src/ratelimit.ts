/**
 * Request limits per key (an API key, an API key + visitor IP...), in memory: each server process counts its own.
 * Sliding window: "at most N requests in the last W milliseconds".
 */
export interface Limit {
  max: number;
  windowMs: number;
}

/** "60/minute", "1000/hour", "10/second", "5000/day" → { max, windowMs }. */
export function parseLimit(spec: string): Limit {
  const m = /^\s*(\d+)\s*\/\s*(second|minute|hour|day)\s*$/.exec(spec);
  if (!m || Number(m[1]) < 1) throw new Error(`Invalid limit "${spec}": use "<number>/<second|minute|hour|day>", for example "60/minute"`);
  const unit = { second: 1_000, minute: 60_000, hour: 3_600_000, day: 86_400_000 }[m[2] as "second"];
  return { max: Number(m[1]), windowMs: unit };
}

export class RateLimiter {
  private hits = new Map<string, number[]>();
  private sweeps = 0;

  constructor(private readonly limits: Limit[]) {}

  /** Counts one request for `key`. Returns 0 if allowed, or the seconds to wait. */
  take(key: string, now = Date.now()): number {
    const longest = Math.max(...this.limits.map((l) => l.windowMs));
    const list = (this.hits.get(key) ?? []).filter((t) => t > now - longest);
    for (const l of this.limits) {
      const inWindow = list.filter((t) => t > now - l.windowMs);
      if (inWindow.length >= l.max) {
        this.hits.set(key, list);
        return Math.max(1, Math.ceil((inWindow[0]! + l.windowMs - now) / 1000));
      }
    }
    list.push(now);
    this.hits.set(key, list);
    // Forget idle keys from time to time, so memory does not grow with every visitor ever seen.
    if (++this.sweeps % 1000 === 0) {
      for (const [k, v] of this.hits) if (!v.some((t) => t > now - longest)) this.hits.delete(k);
    }
    return 0;
  }
}
