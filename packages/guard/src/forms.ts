/**
 * G4: watching forms.
 *
 * The server side is what counts: an attacker does not run your page's JavaScript, but whatever they send reaches
 * your server. So the middlewares look at the form and JSON fields your app already received, and send Guard only
 * the fields that look like an attack (never passwords, tokens or card numbers).
 *
 * The browser sensor (widget/guard-sensor.js) adds what only a browser sees: a hidden field people never fill in
 * (bots do), and forms sent faster than anyone can type.
 */
import { inspectText, type Finding } from "./detect.ts";
import type { GuardEventInput } from "./events.ts";

/** The hidden field the browser sensor adds to forms. You can also put it in your HTML yourself (see the README). */
export const HONEYPOT_FIELD = "kg_website";

/** Field names whose values Guard never looks at or sends. */
export const SENSITIVE_FIELD = /pass|pwd|secret|token|card|cvv|cvc|iban|ssn|personnummer|otp|pin$|^pin|code$/i;

export interface FieldFinding {
  field: string;
  sample: string;
  findings: Finding[];
}

/** Looks at the fields of a parsed form or JSON body. At most `maxFields` strings, four levels deep. */
export function inspectFields(body: unknown, maxFields = 60): { suspicious: FieldFinding[]; honeypot: boolean } {
  const suspicious: FieldFinding[] = [];
  let honeypot = false;
  let seen = 0;
  const walk = (v: unknown, name: string, depth: number) => {
    if (seen >= maxFields || depth > 4 || v === null || v === undefined) return;
    if (typeof v === "string") {
      seen++;
      const leaf = name.split(".").pop() ?? name;
      if (leaf === HONEYPOT_FIELD) {
        if (v.trim()) honeypot = true;
        return;
      }
      if (SENSITIVE_FIELD.test(leaf) || !v.trim()) return;
      const findings = inspectText(v.slice(0, 4000));
      if (findings.length && suspicious.length < 5) suspicious.push({ field: name.slice(0, 100), sample: v.slice(0, 500), findings });
      return;
    }
    if (Array.isArray(v)) {
      v.slice(0, 20).forEach((x, i) => walk(x, `${name}[${i}]`, depth + 1));
      return;
    }
    if (typeof v === "object") for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 60)) walk(x, name ? `${name}.${k}` : k, depth + 1);
  };
  walk(body, "", 0);
  return { suspicious, honeypot };
}

/** The events to send for a body: one per suspicious field, and one if the hidden field was filled. */
export function fieldEvents(body: unknown, base: Omit<GuardEventInput, "type">): GuardEventInput[] {
  const r = inspectFields(body);
  const out: GuardEventInput[] = r.suspicious.map((f) => ({ ...base, type: "input.suspicious" as const, field: f.field, sample: f.sample }));
  if (r.honeypot) out.push({ ...base, type: "form.bot", detail: "the hidden field people never see was filled in" });
  return out;
}

/** What the browser sensor may send. Anything else is refused. */
export interface SensorReport {
  kind: "honeypot" | "too-fast";
  /** The form's id, name or action path. */
  form?: string;
  /** For "too-fast": milliseconds from the page loading to the form being sent. */
  ms?: number;
}

export function parseSensorReport(raw: string): SensorReport | null {
  if (raw.length > 2048) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (o.kind !== "honeypot" && o.kind !== "too-fast") return null;
  const form = typeof o.form === "string" ? o.form.replace(/[^\w./#-]/g, "").slice(0, 100) : undefined;
  const ms = typeof o.ms === "number" && Number.isFinite(o.ms) ? Math.max(0, Math.min(600_000, Math.round(o.ms))) : undefined;
  return { kind: o.kind, ...(form ? { form } : {}), ...(ms !== undefined ? { ms } : {}) };
}

/** A browser report as a Guard event. The address comes from the server, never from the browser. */
export function sensorEvent(r: SensorReport, ip: string | null): GuardEventInput {
  const where = r.form ? ` (form ${r.form})` : "";
  const detail = r.kind === "honeypot"
    ? `browser sensor: the hidden field people never see was filled in${where}`
    : `browser sensor: a form was sent ${r.ms ?? "?"} ms after the page opened${where}`;
  return { type: "form.bot", ...(ip ? { ip } : {}), detail: `${detail}. Reported by the visitor's browser, so it can be faked; Guard only counts it.` };
}

/** A small per-address limit, so the open sensor endpoint cannot be used to flood Guard. */
export function rateLimiter(perMinute: number): (key: string) => boolean {
  const hits = new Map<string, { n: number; reset: number }>();
  return (key) => {
    const now = Date.now();
    if (hits.size > 10_000) hits.clear();
    const h = hits.get(key);
    if (!h || h.reset < now) {
      hits.set(key, { n: 1, reset: now + 60_000 });
      return true;
    }
    h.n++;
    return h.n <= perMinute;
  };
}
