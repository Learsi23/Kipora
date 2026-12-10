/**
 * Webhooks: Kipora tells your systems (a CRM, an agenda, Zapier...) when something happens.
 *
 * Each notice is an HTTP POST with the event as JSON and these headers:
 *   Kipora-Event:      request.created
 *   Kipora-Delivery:   dl_...   (the same on every retry of this notice)
 *   Kipora-Signature:  t=1765300000,v1=<hex>
 * v1 = HMAC-SHA256(secret, "<t>.<body>"). The receiver computes the same with its copy of the secret: if it
 * matches, the notice is from Kipora and was not changed; t lets it reject old notices sent again (replays).
 *
 * Notices are queued in studio.db and sent by WebhookSender, with retries when the receiver fails.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { DueDelivery, StudioStore } from "./store.ts";

/** Waits between attempts: 10 s, 1 min, 5 min, 30 min, 2 h, 6 h. After the 7th failure: "failed". */
export const RETRY_DELAYS_MS = [10_000, 60_000, 300_000, 1_800_000, 7_200_000, 21_600_000];

export function signWebhook(secret: string, body: string, t: number = Math.floor(Date.now() / 1000)): string {
  const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

/**
 * For the receiver: true when `header` (Kipora-Signature) was made with `secret` for exactly this `body`
 * (the raw text, before parsing the JSON) and is at most `toleranceSec` old.
 */
export function verifyWebhook(secret: string, body: string, header: string | null | undefined, toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=", 2) as [string, string]));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1 || Math.abs(nowSec - t) > toleranceSec) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(`${t}.${body}`).digest("hex"));
  const given = Buffer.from(parts.v1);
  // Compared in constant time: the time taken does not reveal how many characters matched.
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Checks a webhook address: https, or http only to this computer (for trying). Returns the error, or null. */
export function webhookUrlError(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "It is not a valid address";
  }
  if (u.username || u.password) return "The address cannot contain a user or password";
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) || u.hostname.endsWith(".localhost");
  if (u.protocol === "https:") return null;
  if (u.protocol === "http:" && local) return null;
  return "It must start with https:// (http:// only for localhost, to try)";
}

export interface SenderOptions {
  /** How often it looks for notices to send. Default 2 s. */
  intervalMs?: number;
  /** How long it waits for the receiver. Default 10 s. */
  timeoutMs?: number;
  fetch?: typeof fetch;
  onError?: (err: unknown) => void;
}

export class WebhookSender {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<number> | undefined;
  private readonly fetch: typeof fetch;

  constructor(private store: StudioStore, private o: SenderOptions = {}) {
    this.fetch = o.fetch ?? fetch;
  }

  start(): void {
    this.timer ??= setInterval(() => void this.tick().catch(this.o.onError ?? console.error), this.o.intervalMs ?? 2000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }

  /** Sends what is due now. Returns how many it tried. Never two ticks at once. */
  tick(now = new Date()): Promise<number> {
    this.running ??= (async () => {
      try {
        const timeout = this.o.timeoutMs ?? 10_000;
        const due = this.store.claimDue(now, 20, timeout + 60_000);
        await Promise.all(due.map((d) => this.send(d, timeout)));
        return due.length;
      } finally {
        this.running = undefined;
      }
    })();
    return this.running;
  }

  private async send(d: DueDelivery, timeoutMs: number): Promise<void> {
    let status: number | null = null;
    let error: string | null = null;
    try {
      const res = await this.fetch(d.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "Kipora-Webhooks/1",
          "kipora-event": d.type,
          "kipora-delivery": d.id,
          "kipora-signature": signWebhook(d.secret, d.payload),
        },
        body: d.payload,
        // A redirect could send the customer's data somewhere else: it counts as a failure.
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = res.status;
      await res.body?.cancel(); // the answer is not read: only its status matters
      if (status >= 200 && status < 300) {
        this.store.recordAttempt(d.id, { ok: true, status, error: null, nextAt: null });
        return;
      }
      error = status >= 300 && status < 400 ? "Redirects are not followed" : `The receiver answered ${status}`;
    } catch (err) {
      error = err instanceof Error && err.name === "TimeoutError" ? `No answer in ${timeoutMs / 1000} s` : String((err as Error)?.message ?? err);
    }
    const wait = RETRY_DELAYS_MS[d.attempts];
    this.store.recordAttempt(d.id, { ok: false, status, error, nextAt: wait === undefined ? null : new Date(Date.now() + wait) });
  }
}
