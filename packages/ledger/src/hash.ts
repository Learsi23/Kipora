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
