/**
 * Kipora Guard for a Node.js web app (Express, Connect, or plain node:http), in one line:
 *
 *   const guard = kiporaGuard({ url: process.env.KIPORA_GUARD_URL, source: ..., secret: ..., isAdmin: (req) => req.user?.role === "Admin" });
 *   app.use(guard.middleware);
 *
 * What it does, and only this:
 *  - refuses requests from a blocked address (403), from a copy of Guard's block list refreshed every 30 seconds;
 *  - tells Guard about requests that matter (errors, 401, 403, 404, 429, attack-looking addresses), in batches;
 *  - looks at the form and JSON fields your body parser already read (put it after express.json() /
 *    express.urlencoded() to use this) and sends Guard only fields that look like an attack, never password-like ones;
 *  - serves the alert pop-up for your admin panel: /kipora-guard/widget.js and /kipora-guard/alerts (admins only);
 *  - serves the browser sensor for your public pages: /kipora-guard/sensor.js, which reports to /kipora-guard/sensor.
 * It never reads passwords, never changes a request, and never changes your app. If Guard cannot be reached, your app
 * keeps working (it never blocks everyone because Guard is down).
 */
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isIP } from "node:net";
import { inspectPath } from "./detect.ts";
import { fieldEvents, parseSensorReport, rateLimiter, sensorEvent } from "./forms.ts";
import type { GuardEventInput } from "./events.ts";
import { guardClient } from "./ingest.ts";

type Req = IncomingMessage & { originalUrl?: string; ip?: string };
type Next = (err?: unknown) => void;

export interface KiporaGuardOptions {
  /** Kipora's address, for example http://localhost:4400 (KIPORA_GUARD_URL). */
  url: string;
  /** KIPORA_GUARD_SOURCE */
  source: string;
  /** KIPORA_GUARD_SECRET: keep it on the server, never in the browser. */
  secret: string;
  /** Is this request from an admin of your app? Only admins get the alert pop-up. Without it, nobody does. */
  isAdmin?: (req: Req) => boolean | Promise<boolean>;
  /** Where the pop-up's main button goes; "{id}" is replaced by the incident id. Default: Kipora Studio. */
  alertLink?: string;
  /** Where the widget and its data are served. Default "/kipora-guard". */
  mountPath?: string;
  /**
   * How many proxies of yours stand in front of this app (true = 1). The visitor's address is then taken from
   * X-Forwarded-For, counted from the right: what is further to the left was written by the visitor and can be a lie.
   */
  trustProxy?: boolean | number;
  /** How often the block list is refreshed. Default 30 seconds. */
  blockRefreshSec?: number;
  /** Look at the fields of parsed request bodies (req.body). Default true. */
  inspectBodies?: boolean;
  /** Serve the browser sensor and accept its reports. Default true. */
  sensor?: boolean;
  fetch?: typeof fetch;
  /** Problems talking to Guard (it is down, a wrong secret). Default: one console warning per minute. */
  onError?: (err: unknown) => void;
}

export interface KiporaGuard {
  middleware: (req: Req, res: ServerResponse, next: Next) => void;
  /** Tell Guard something only your app knows: a failed login, a role change, a suspicious form, a big export. */
  report: (events: GuardEventInput | GuardEventInput[]) => void;
  /** Is this address, account or API key blocked? Ask it before a login. Uses the local copy: no network call. */
  isBlocked: (q: { ip?: string | null; user?: string | null; key?: string | null }) => { kind: string; until: string | null } | null;
  /** Sends what is waiting and stops the timers. */
  close: () => Promise<void>;
}

const asset = (name: string) => {
  try {
    return readFileSync(new URL(`../widget/${name}`, import.meta.url), "utf8");
  } catch {
    return `/* Kipora Guard: ${name} not found in the package */`;
  }
};
const WIDGET = asset("guard-widget.js");
const SENSOR = asset("guard-sensor.js");

const MAX_QUEUE = 5000;

export function kiporaGuard(o: KiporaGuardOptions): KiporaGuard {
  if (!o.url || !o.source || !o.secret) throw new Error("Kipora Guard needs url, source and secret (KIPORA_GUARD_URL, KIPORA_GUARD_SOURCE, KIPORA_GUARD_SECRET)");
  const client = guardClient({ url: o.url, source: o.source, secret: o.secret, ...(o.fetch ? { fetch: o.fetch } : {}) });
  const mount = (o.mountPath ?? "/kipora-guard").replace(/\/+$/, "");
  const link = o.alertLink ?? `${o.url.replace(/\/+$/, "")}/studio#security/{id}`;
  let lastWarn = 0;
  const warn = o.onError ?? ((err: unknown) => {
    if (Date.now() - lastWarn < 60_000) return;
    lastWarn = Date.now();
    console.warn(`[Kipora Guard] ${err instanceof Error ? err.message : String(err)}`);
  });

  // ---------- blocks: a local copy, so checking costs nothing ----------
  let blocks = new Map<string, { kind: string; until: string | null }>();
  const refresh = async () => {
    try {
      const r = await client.blocks();
      blocks = new Map(r.blocks.map((b) => [`${b.kind}:${b.value.toLowerCase()}`, { kind: b.kind, until: b.until }]));
    } catch (err) {
      warn(err); // keep the last copy: Guard being down never blocks everyone, nor lets the known attackers in
    }
  };
  const isBlocked: KiporaGuard["isBlocked"] = (q) => {
    const now = Date.now();
    for (const [kind, v] of [["ip", q.ip], ["user", q.user], ["key", q.key]] as const) {
      if (!v) continue;
      const b = blocks.get(`${kind}:${v.toLowerCase()}`);
      if (b && (!b.until || Date.parse(b.until) > now)) return b;
    }
    return null;
  };

  // ---------- events: in batches ----------
  let queue: GuardEventInput[] = [];
  let sending: Promise<void> | null = null;
  const flush = async (): Promise<void> => {
    if (sending) await sending;
    if (!queue.length) return;
    const batch = queue.splice(0, 500);
    sending = client.send(batch).then(() => undefined, (err) => {
      warn(err);
      if (queue.length + batch.length <= MAX_QUEUE) queue.unshift(...batch);
    }).finally(() => { sending = null; });
    await sending;
  };
  const report: KiporaGuard["report"] = (e) => {
    const list = Array.isArray(e) ? e : [e];
    if (queue.length + list.length > MAX_QUEUE) return;
    queue.push(...list);
    if (queue.length >= 200) void flush();
  };

  const eventsTimer = setInterval(() => void flush(), 2000);
  const blocksTimer = setInterval(() => void refresh(), (o.blockRefreshSec ?? 30) * 1000);
  eventsTimer.unref?.();
  blocksTimer.unref?.();
  void refresh();

  // ---------- the pop-up data, for admins only, cached a few seconds ----------
  let alertsCache: { at: number; body: unknown } | null = null;
  const alerts = async () => {
    if (alertsCache && Date.now() - alertsCache.at < 5000) return alertsCache.body;
    const r = await client.alerts();
    alertsCache = { at: Date.now(), body: { ...r, link } };
    return alertsCache.body;
  };

  const ipOf = (req: Req): string | null => {
    const hops = o.trustProxy === true ? 1 : Number(o.trustProxy || 0);
    const chain = hops ? String(req.headers["x-forwarded-for"] ?? "").split(",").map((x) => x.trim()).filter(Boolean) : [];
    let ip = chain[chain.length - hops] ?? "";
    if (!ip) ip = req.socket?.remoteAddress ?? req.ip ?? "";
    ip = ip.replace(/^::ffff:/, "");
    return isIP(ip) ? ip : null;
  };
  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.statusCode = status;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    res.end(JSON.stringify(body));
  };

  const sensorLimit = rateLimiter(20);
  const script = (res: ServerResponse, body: string) => {
    res.statusCode = 200;
    res.setHeader("content-type", "text/javascript; charset=utf-8");
    res.setHeader("cache-control", "public, max-age=3600");
    res.end(body);
  };

  const middleware: KiporaGuard["middleware"] = (req, res, next) => {
    const url = req.originalUrl ?? req.url ?? "/";
    const path = url.split("?")[0] ?? "/";
    const ip = ipOf(req);

    if (path === `${mount}/widget.js` && req.method === "GET") return script(res, WIDGET);
    if (o.sensor !== false && path === `${mount}/sensor.js` && req.method === "GET") return script(res, SENSOR);
    if (o.sensor !== false && path === `${mount}/sensor` && req.method === "POST") {
      if (!sensorLimit(ip ?? "?")) return json(res, 429, { error: "too_many" });
      const parsed = (req as { body?: unknown }).body;
      const done = (raw: string) => {
        const r = parseSensorReport(raw);
        if (!r) return json(res, 400, { error: "bad_report" });
        report(sensorEvent(r, ip));
        res.statusCode = 204;
        res.end();
      };
      if (parsed && typeof parsed === "object") return done(JSON.stringify(parsed));
      let raw = "";
      req.setEncoding("utf8");
      req.on("data", (c: string) => {
        raw += c;
        if (raw.length > 2048) req.destroy();
      });
      req.on("end", () => done(raw));
      return;
    }
    if (path === `${mount}/alerts` && req.method === "GET") {
      void (async () => {
        try {
          if (!o.isAdmin || !(await o.isAdmin(req))) return json(res, 403, { error: "forbidden", message: "Only admins see Guard's alerts" });
          json(res, 200, await alerts());
        } catch (err) {
          warn(err);
          json(res, 502, { error: "guard_unavailable", message: "Kipora Guard could not be reached" });
        }
      })();
      return;
    }

    const b = isBlocked({ ip });
    if (b) return json(res, 403, { error: "blocked", message: "Access from this address is blocked for now." });

    res.on("finish", () => {
      const status = res.statusCode;
      const body = (req as { body?: unknown }).body;
      if (o.inspectBodies !== false && body && typeof body === "object" && req.method !== "GET") {
        const events = fieldEvents(body, { ...(ip ? { ip } : {}), method: req.method ?? "POST", path: url.split("?")[0]!.slice(0, 500), status });
        if (events.length) report(events);
      }
      const attack = inspectPath(url).length > 0;
      if (!attack && status < 400) return;
      const base = { ...(ip ? { ip } : {}), method: req.method ?? "GET", path: url.slice(0, 500), status };
      report(attack ? { type: "http.request", ...base }
        : status === 401 ? { type: "token.rejected", ...base }
        : status === 403 ? { type: "access.denied", ...base }
        : status === 429 ? { type: "rate.limited", ...base }
        : { type: "http.request", ...base });
    });
    next();
  };

  return {
    middleware,
    report,
    isBlocked,
    close: async () => {
      clearInterval(eventsTimer);
      clearInterval(blocksTimer);
      await flush();
    },
  };
}
