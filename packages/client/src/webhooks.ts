/**
 * Checking that a webhook notice really comes from Kipora. Uses Web Crypto, so it works the same in Node,
 * Next.js (also on the edge), Deno, Bun, Cloudflare Workers and browsers. No dependencies.
 *
 * Kipora sends:  Kipora-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
 */

/** The parts of a notice that a receiver usually needs, typed. */
export interface KiporaWebhookEvent<T = Record<string, unknown>> {
  id: string;
  type: "request.created" | "handoff.created" | "agent.published" | "ping";
  createdAt: string;
  data: T;
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/**
 * true when `signature` (the Kipora-Signature header) was made with `secret` for exactly this `rawBody`
 * (the text as it arrived, before JSON.parse) and is at most `toleranceSec` old (default 5 minutes).
 */
export async function verifyWebhook(secret: string, rawBody: string, signature: string | null | undefined, toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
  if (!signature || !secret) return false;
  const parts = new Map(signature.split(",").map((p) => p.trim().split("=", 2) as [string, string]));
  const t = Number(parts.get("t"));
  const v1 = parts.get("v1") ?? "";
  if (!Number.isInteger(t) || Math.abs(nowSec - t) > toleranceSec || !/^[a-f0-9]{64}$/.test(v1)) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${rawBody}`)));
  // Constant time: looks at every character, so the time taken does not reveal how much matched.
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ v1.charCodeAt(i);
  return diff === 0;
}

/** Verifies and parses in one step. Returns null when the notice is not valid. */
export async function readWebhook<T = Record<string, unknown>>(secret: string, rawBody: string, signature: string | null | undefined, toleranceSec = 300): Promise<KiporaWebhookEvent<T> | null> {
  if (!(await verifyWebhook(secret, rawBody, signature, toleranceSec))) return null;
  try {
    return JSON.parse(rawBody) as KiporaWebhookEvent<T>;
  } catch {
    return null;
  }
}
