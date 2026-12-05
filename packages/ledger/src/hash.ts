import { createHash } from "node:crypto";

/** Hash del primer evento de cada run: no hay evento anterior. */
export const GENESIS = "GENESIS";

/**
 * JSON "canónico": las claves de los objetos siempre en orden alfabético.
 * Así el mismo contenido produce siempre el mismo texto, y por tanto el mismo hash,
 * aunque el objeto se haya creado con las claves en otro orden.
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
