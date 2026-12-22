/**
 * The open event format. Any system can send these (a .NET or Node middleware, a log reader, a script): they are
 * plain JSON, signed with the source's secret (see ingest.ts).
 */
import { isIP } from "node:net";
import { z } from "zod";
import { inspectPath, inspectText, redact, type Finding } from "./detect.ts";

export const EVENT_TYPES = [
  /** Any HTTP request (from a log or a middleware): Guard looks at its path and status. */
  "http.request",
  "login.failed",
  "login.succeeded",
  "account.locked",
  /** A token or API key that is invalid, expired or forged. */
  "token.rejected",
  /** 403: someone tried something their role does not allow. */
  "access.denied",
  /** 429. */
  "rate.limited",
  /** Text someone sent: Guard runs its own detectors on `sample` (the sensor may have found something too). */
  "input.suspicious",
  /** A hidden trap field was filled, or a form came back faster than a person can type. */
  "form.bot",
  "apikey.new-ip",
  "user.role-changed",
  "user.created",
  "user.deactivated",
  /** Many reads, exports or deletes by the same person or key. */
  "data.bulk",
  /** "I am alive": lets Guard notice when a sensor goes quiet. */
  "heartbeat",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const eventSchema = z.object({
  /** Your own id for the event: the same id twice is stored once (safe retries). */
  id: z.string().min(1).max(100).optional(),
  type: z.enum(EVENT_TYPES),
  /** When it happened (ISO). Default: when Guard received it. */
  at: z.string().max(40).optional(),
  ip: z.string().max(64).optional(),
  /** The account (user name, email or id) the event is about. */
  user: z.string().max(200).optional(),
  /** The NAME of an API key, never the key itself. */
  key: z.string().max(100).optional(),
  method: z.string().max(10).optional(),
  path: z.string().max(2000).optional(),
  status: z.number().int().min(100).max(599).optional(),
  /** The form field or JSON property the sample came from. */
  field: z.string().max(100).optional(),
  /** The suspicious text, as sent. Guard keeps at most 200 characters, with secrets hidden. */
  sample: z.string().max(4000).optional(),
  /** Short, no personal data: "role Member -> Admin", "350 rows exported". */
  detail: z.string().max(300).optional(),
}).strict();
export type GuardEventInput = z.infer<typeof eventSchema>;

/** An event as Guard keeps it: checked, with what the detectors found and tags the rules match on. */
export interface GuardEvent {
  source: string;
  extId: string | null;
  type: EventType;
  at: string;
  ip: string | null;
  user: string | null;
  key: string | null;
  method: string | null;
  path: string | null;
  status: number | null;
  field: string | null;
  sample: string | null;
  detail: string | null;
  findings: Finding[];
  tags: string[];
}

/** Paths of login forms and token endpoints in common frameworks. */
const LOGIN_PATH = /\/(log-?in|sign-?in|auth(enticate)?|session|token|account\/login|api\/auth\/login|connect\/token|wp-login\.php)(\/|\?|$)/i;

function cleanIp(ip: string | undefined): string | null {
  if (!ip) return null;
  // "::ffff:203.0.113.5" is an IPv4 address seen through IPv6.
  const v = ip.trim().replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1");
  return isIP(v) ? v : null;
}

function cleanAt(at: string | undefined, now: Date): string {
  if (!at) return now.toISOString();
  const d = new Date(at);
  // A wrong clock or a lie: an event "from next week" or "from 1999" is stored as received now.
  if (Number.isNaN(d.getTime()) || Math.abs(d.getTime() - now.getTime()) > 7 * 86_400_000) return now.toISOString();
  return d.toISOString();
}

/**
 * Turns what a sensor sent into what Guard keeps. Guard runs its OWN detectors: a sensor can add events, but it
 * cannot make Guard ignore an attack. A failed POST to a login path also counts as a failed login.
 */
export function normalize(e: GuardEventInput, source: string, now = new Date()): GuardEvent[] {
  const findings: Finding[] = [];
  if (e.path) findings.push(...inspectPath(e.path));
  if (e.sample) for (const f of inspectText(e.sample)) if (!findings.some((x) => x.kind === f.kind)) findings.push(f);

  const tags = new Set<string>();
  if (e.status) tags.add(String(e.status));
  if (e.status && e.status >= 400 && e.status < 500) tags.add("4xx");
  for (const f of findings) {
    tags.add(f.kind === "probe" ? "probe" : f.kind === "prompt-injection" ? "prompt-injection" : "attack");
    tags.add(`attack:${f.kind}`);
  }
  if (e.type === "token.rejected") tags.add("401");
  if (e.type === "access.denied") tags.add("403");
  if (e.type === "rate.limited") tags.add("429");
  if (e.type === "user.role-changed" && /\b(admin|administrator|owner|root|superuser)\b/i.test(`${e.detail ?? ""}`.split(/->|→|\bto\b/i).pop() ?? "")) tags.add("to-admin");

  const base: GuardEvent = {
    source,
    extId: e.id ?? null,
    type: e.type,
    at: cleanAt(e.at, now),
    ip: cleanIp(e.ip),
    user: e.user?.trim() || null,
    key: e.key?.trim() || null,
    method: e.method?.toUpperCase() ?? null,
    path: e.path ? redact(e.path).slice(0, 500) : null,
    status: e.status ?? null,
    field: e.field ?? null,
    sample: e.sample ? redact(e.sample).slice(0, 200) : null,
    detail: e.detail ? redact(e.detail) : null,
    findings,
    tags: [...tags],
  };
  const out = [base];
  // A middleware may report a failed login as a plain request, a 401 or a 403: all count.
  if (["http.request", "token.rejected", "access.denied"].includes(e.type) && base.method === "POST" && e.path && LOGIN_PATH.test(e.path.split("?")[0]!) && [400, 401, 403].includes(e.status ?? 0)) {
    out.push({ ...base, extId: base.extId ? `${base.extId}#login` : null, type: "login.failed", findings: [], tags: [] });
  }
  return out;
}
