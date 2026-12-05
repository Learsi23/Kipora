import { createHash } from "node:crypto";

/** prevHash of the first event of every run: there is no previous event. */
export const GENESIS = "GENESIS";

/**
 * "Canonical" JSON: object keys always in alphabetical order.
 * The same content always produces the same text, and therefore the same hash,
 * even if the object was built with its keys in a different order.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

export function computeHash(parts: {
  prevHash: string;
  runId: string;
  seq: number;
  type: string;
  payload: unknown;
  at: string;
}): string {
  const text = [parts.prevHash, parts.runId, parts.seq, parts.type, parts.at, canonicalJson(parts.payload)].join("|");
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Checks a run's chain: order, links and, for every readable event, its content.
 * An erased event (payload { _erased: true }: its person's key was deleted) cannot be re-hashed, but it is still
 * checked as a link: the next event must point to its stored hash, so nothing can be inserted, removed or reordered.
 */
export function verifyChain(events: Array<{ runId: string; seq: number; type: string; payload: Record<string, unknown>; at: string; prevHash: string; hash: string }>, runId?: string): {
  ok: boolean; events: number; brokenAt?: number; reason?: string; erased?: number;
} {
  let prev = GENESIS;
  let erased = 0;
  const fail = (seq: number, reason: string) => ({ ok: false, events: events.length, brokenAt: seq, reason, ...(erased ? { erased } : {}) });
  for (const [i, e] of events.entries()) {
    if (runId !== undefined && e.runId !== runId) return fail(e.seq, "event of another run");
    if (e.seq !== i + 1) return fail(e.seq, "an event is missing or out of order");
    if (e.prevHash !== prev) return fail(e.seq, "prevHash does not match the previous event");
    if (e.payload._erased === true) erased++;
    else if (computeHash(e) !== e.hash) return fail(e.seq, "the event content was modified");
    prev = e.hash;
  }
  return { ok: true, events: events.length, ...(erased ? { erased } : {}) };
}
