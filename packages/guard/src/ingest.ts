/**
 * How a system talks to Guard, over HTTP, signed with its source's secret (HMAC-SHA256):
 *
 *   POST /guard/events   { "events": [ { "type": "login.failed", "ip": "...", "user": "..." }, ... ] }
 *   POST /guard/check    { "ip": "...", "user": "...", "key": "..." }  ->  { "blocked": true, "until": ..., "reason": ... }
 *   GET  /guard/blocks   the active blocks, for a middleware that keeps a copy
 *   GET  /guard/alerts   the pop-up design and the open incidents of this system, for its admin panel
 *
 * Headers:  X-Kipora-Source: <source id>
 *           X-Kipora-Timestamp: <unix seconds>
 *           X-Kipora-Nonce: <16 to 64 random letters, digits, - or _, new for every call>
 *           X-Kipora-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<nonce>.<action>.<body>">
 *                               (action is events, check, blocks or alerts; body is "" for GET)
 *
 * The same nonce twice, or a call older than 5 minutes, is refused: nobody can replay a recorded call.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { alertStyle, openAlerts, type AlertItem, type AlertStyle } from "./alerts.ts";
import { z } from "zod";
import { eventSchema } from "./events.ts";
import type { Guard } from "./guard.ts";

export const MAX_EVENTS_PER_CALL = 500;
const MAX_SKEW_S = 300;
const CALLS_PER_MINUTE = 240;

const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
export const GUARD_ACTIONS = ["events", "check", "blocks", "alerts"] as const;

/** The signature a sensor puts in X-Kipora-Signature. */
export function signGuardRequest(secret: string, timestamp: number, nonce: string, action: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${nonce}.${action}.${body}`).digest("hex")}`;
}

/** The four headers of a signed call. */
export function guardHeaders(source: string, secret: string, action: string, body: string, now = Date.now()): Record<string, string> {
  const ts = Math.floor(now / 1000);
  const nonce = randomBytes(16).toString("hex");
  return {
    "x-kipora-source": source,
    "x-kipora-timestamp": String(ts),
    "x-kipora-nonce": nonce,
    "x-kipora-signature": signGuardRequest(secret, ts, nonce, action, body),
  };
}

export interface GuardRequest {
  method: "GET" | "POST";
  /** "events" | "check" | "blocks" | "alerts" */
  action: string;
  header(name: string): string | undefined;
  body: string;
  /** The caller's address (to notice someone forging signatures). */
  ip: string | null;
}

export interface GuardResponse {
  status: number;
  body: unknown;
}

const checkBody = z.object({ ip: z.string().max(64).optional(), user: z.string().max(200).optional(), key: z.string().max(100).optional() }).strict();
const eventsBody = z.object({ events: z.array(z.unknown()).min(1).max(MAX_EVENTS_PER_CALL) }).strict();

/** Answers the /guard/* calls. Kept apart from any web framework so it can be tested and mounted anywhere. */
export class GuardGate {
  private seen = new Map<string, number>();
  private calls = new Map<string, { minute: number; n: number }>();

  constructor(private guard: Guard, private now: () => Date = () => new Date()) {}

  async handle(req: GuardRequest): Promise<GuardResponse> {
    const auth = this.authenticate(req);
    if ("status" in auth) {
      if (auth.status === 401) await this.forged(req.ip);
      return auth;
    }
    const source = auth.source;

    if (req.method === "GET" && req.action === "alerts") {
      return { status: 200, body: { style: alertStyle(this.guard), incidents: openAlerts(this.guard, source) } };
    }

    if (req.method === "GET" && req.action === "blocks") {
      return {
        status: 200,
        body: { blocks: this.guard.store.blocks({ active: true }, this.now()).map((b) => ({ kind: b.kind, value: b.value, until: b.expiresAt })) },
      };
    }
    let json: unknown;
    try {
      json = req.body ? JSON.parse(req.body) : {};
    } catch {
      return { status: 400, body: { error: "bad_request", message: "The body must be JSON" } };
    }
    if (req.method === "POST" && req.action === "check") {
      const p = checkBody.safeParse(json);
      if (!p.success) return { status: 400, body: { error: "bad_request", message: p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") } };
      const b = this.guard.isBlocked(p.data);
      return { status: 200, body: b ? { blocked: true, kind: b.kind, until: b.expiresAt, reason: b.reason } : { blocked: false } };
    }
    if (req.method === "POST" && req.action === "events") {
      const p = eventsBody.safeParse(json);
      if (!p.success) return { status: 400, body: { error: "bad_request", message: `Send { "events": [...] } with 1 to ${MAX_EVENTS_PER_CALL} events` } };
      const events = [];
      const errors: string[] = [];
      for (const [i, raw] of p.data.events.entries()) {
        const e = eventSchema.safeParse(raw);
        if (e.success) events.push(e.data);
        else if (errors.length < 10) errors.push(`events[${i}]: ${e.error.issues.map((x) => `${x.path.join(".") || "event"} ${x.message}`).join(", ")}`);
      }
      if (!events.length) return { status: 400, body: { error: "bad_request", message: errors.join("; ") } };
      const r = await this.guard.ingest(source, events);
      // The good events are kept even if some were wrong: a sensor bug never hides an attack.
      return { status: 202, body: { ...r, ...(errors.length ? { rejected: errors } : {}) } };
    }
    return { status: 404, body: { error: "not_found", message: "Route not found" } };
  }

  private authenticate(req: GuardRequest): { source: string } | GuardResponse {
    const sourceId = req.header("x-kipora-source") ?? "";
    const ts = Number(req.header("x-kipora-timestamp"));
    const signature = req.header("x-kipora-signature") ?? "";
    const nonce = req.header("x-kipora-nonce") ?? "";
    const deny = (message: string): GuardResponse => ({ status: 401, body: { error: "unauthorized", message } });
    if (!/^src_[a-f0-9]{16}$/.test(sourceId)) return deny("Missing or unknown X-Kipora-Source");
    const secret = this.guard.store.sourceSecret(sourceId);
    if (!secret) return deny("Missing or unknown X-Kipora-Source");
    const nowS = Math.floor(this.now().getTime() / 1000);
    if (!Number.isInteger(ts) || Math.abs(nowS - ts) > MAX_SKEW_S) return deny("X-Kipora-Timestamp is missing or more than 5 minutes away from this server's clock");
    if (!NONCE.test(nonce)) return deny("X-Kipora-Nonce must be 16 to 64 random letters, digits, - or _");
    const expected = Buffer.from(signGuardRequest(secret, ts, nonce, req.action, req.body));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return deny("Wrong X-Kipora-Signature");
    const once = `${sourceId}:${nonce}`;
    if (this.seen.has(once)) return { status: 409, body: { error: "conflict", message: "This signed request was already received" } };
    this.remember(once, nowS);
    const minute = Math.floor(nowS / 60);
    const c = this.calls.get(sourceId);
    if (c && c.minute === minute && c.n >= CALLS_PER_MINUTE) return { status: 429, body: { error: "rate_limited", message: "Too many calls: send events in batches" } };
    this.calls.set(sourceId, c && c.minute === minute ? { minute, n: c.n + 1 } : { minute, n: 1 });
    return { source: sourceId };
  }

  private remember(signature: string, nowS: number): void {
    this.seen.set(signature, nowS);
    if (this.seen.size > 20_000) {
      for (const [k, t] of this.seen) if (nowS - t > MAX_SKEW_S * 2) this.seen.delete(k);
    }
  }

  /** A wrong signature is itself a signal: someone may be trying to feed Guard lies or to guess a secret. */
  private async forged(ip: string | null): Promise<void> {
    if (!ip) return;
    const s = this.guard.ensureSource("kipora", "internal");
    await this.guard.ingest(s.id, [{ type: "token.rejected", ip, path: "/guard", detail: "a call to Guard with a wrong signature" }]);
  }
}

/** For a Node.js system: sends events to Guard and asks whether a request is blocked. */
export function guardClient(o: { url: string; source: string; secret: string; fetch?: typeof fetch }) {
  const base = o.url.replace(/\/+$/, "");
  const call = async (method: "GET" | "POST", action: string, body?: unknown) => {
    const text = body === undefined ? "" : JSON.stringify(body);
    const res = await (o.fetch ?? fetch)(`${base}/guard/${action}`, {
      method,
      headers: { "content-type": "application/json", ...guardHeaders(o.source, o.secret, action, text) },
      ...(method === "POST" ? { body: text } : {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Guard answered ${res.status}: ${(data as { message?: string }).message ?? ""}`);
    return data;
  };
  return {
    send: (events: unknown[]) => call("POST", "events", { events }) as Promise<{ received: number; stored: number; incidents: string[]; rejected?: string[] }>,
    check: (q: { ip?: string; user?: string; key?: string }) => call("POST", "check", q) as Promise<{ blocked: boolean; kind?: string; until?: string | null; reason?: string }>,
    blocks: () => call("GET", "blocks") as Promise<{ blocks: Array<{ kind: string; value: string; until: string | null }> }>,
    alerts: () => call("GET", "alerts") as Promise<{ style: AlertStyle; incidents: AlertItem[] }>,
  };
}
