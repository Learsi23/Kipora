import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/**
 * What an API key may do:
 *  - runs:read          list and read runs, events, ledger verification, pending approvals
 *  - runs:write         start and resume runs
 *  - runs:context       also give a run its own instructions (`context`): only for the operator's own server
 *  - approvals:decide   approve or deny tool calls waiting for a human
 *  - subjects:erase     erase everything about a person (GDPR right to erasure). Never given by default.
 *  - metrics:read       GET /metrics (Prometheus). Give it only to your monitoring.
 *  - widget             ONLY the public chat widget (/widget/chat) of the key's agents, from the key's web origins.
 *                       This key is visible in your web page's HTML: it can do nothing else.
 */
export const SCOPES = ["runs:read", "runs:write", "runs:context", "approvals:decide", "subjects:erase", "metrics:read", "widget", "studio"] as const;
export type Scope = (typeof SCOPES)[number];
/** What a new key gets when no scopes are given: everything except erasing people. */
export const DEFAULT_SCOPES: Scope[] = ["runs:read", "runs:write", "approvals:decide"];

export interface ApiKey {
  /** Who uses the key ("lora-studio", "ana"...). Recorded in the ledger as `by` when deciding. */
  name: string;
  /** "sha256:<hex>" of the key. The key itself is never stored. */
  hash: string;
  scopes: Scope[];
  /**
   * The customer company this key belongs to (multi-tenant). The key only sees and creates runs of that tenant;
   * other tenants' runs answer 404. Without it, the key is a platform (admin) key and sees every tenant.
   */
  tenant?: string;
  /** Agents (or workflows) this key may run. Default: all. A widget key needs exactly the agents it chats with. */
  agents?: string[];
  /** Widget keys: the web sites allowed to use it ("https://mitienda.com"). Browsers enforce it (CORS). */
  origins?: string[];
  /** Requests allowed for this key, for example "120/minute". Default: the API's rateLimit. */
  rateLimit?: string;
}

const origin = z.string().regex(/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/, 'an origin like "https://mitienda.com" (no path)');
const apiKeySchema = z.object({
  name: z.string().regex(/^[a-zA-Z0-9_.@-]{1,64}$/, "letters, digits, _ . @ - (max 64)"),
  hash: z.string().regex(/^sha256:[0-9a-f]{64}$/, 'must be "sha256:" + 64 hex characters'),
  scopes: z.array(z.enum(SCOPES)).min(1),
  tenant: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/, "letters, digits, _ . - (max 64)").optional(),
  agents: z.array(z.string().regex(/^[A-Za-z0-9_.~-]{1,64}$/)).min(1).optional(),
  origins: z.array(origin).min(1).optional(),
  rateLimit: z.string().regex(/^\d+\/(second|minute|hour|day)$/, 'like "120/minute"').optional(),
})
  .refine((k) => !k.scopes.includes("widget") || (k.scopes.length === 1 && !!k.agents?.length && !!k.origins?.length), {
    message: 'a "widget" key has only that scope, and needs "agents" and "origins"',
  });

/** Parses KIPORA_API_KEYS (a JSON array of { name, hash, scopes }). Throws a clear error if it is wrong. */
export function parseApiKeys(json: string | undefined): ApiKey[] {
  if (!json?.trim()) throw new Error("No API keys configured (KIPORA_API_KEYS is empty). Create one with `pnpm api:key <name>`.");
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error("KIPORA_API_KEYS is not valid JSON");
  }
  const parsed = z.array(apiKeySchema).min(1).safeParse(raw);
  if (!parsed.success) throw new Error(`KIPORA_API_KEYS is invalid: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const names = new Set<string>();
  for (const k of parsed.data) {
    if (names.has(k.name)) throw new Error(`KIPORA_API_KEYS: duplicate key name "${k.name}"`);
    names.add(k.name);
  }
  return parsed.data;
}

export function hashApiKey(key: string): string {
  return `sha256:${createHash("sha256").update(key, "utf8").digest("hex")}`;
}

/** A new random key ("kip_" + 43 characters, 256 bits) and the entry to put in KIPORA_API_KEYS. */
export function generateApiKey(
  name: string, scopes: Scope[] = DEFAULT_SCOPES, opts: { tenant?: string; agents?: string[]; origins?: string[] } = {},
): { key: string; entry: ApiKey } {
  // Widget keys are public (they live in a web page): a different prefix makes that obvious.
  const key = `${scopes.includes("widget") ? "kpw" : "kip"}_${randomBytes(32).toString("base64url")}`;
  return {
    key,
    entry: apiKeySchema.parse({
      name, hash: hashApiKey(key), scopes,
      ...(opts.tenant ? { tenant: opts.tenant } : {}), ...(opts.agents?.length ? { agents: opts.agents } : {}), ...(opts.origins?.length ? { origins: opts.origins } : {}),
    }) as ApiKey,
  };
}

/** Finds the key matching a presented token. Compares every hash in constant time. */
export function findApiKey(keys: ApiKey[], token: string): ApiKey | undefined {
  const presented = Buffer.from(hashApiKey(token));
  let found: ApiKey | undefined;
  for (const k of keys) {
    const stored = Buffer.from(k.hash);
    if (stored.length === presented.length && timingSafeEqual(stored, presented)) found ??= k;
  }
  return found;
}
