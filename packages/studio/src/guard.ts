/**
 * Kipora Guard inside Studio's server:
 *   - POST /guard/events, POST /guard/check, GET /guard/blocks   signed calls from the systems it watches
 *   - the logs in KIPORA_GUARD_LOGS, followed read-only
 *   - Kipora's own server is watched and protected too (wrong admin keys, scanners)
 *   - alerts: the console, Studio's Security tab, webhooks ("security.incident") and KIPORA_GUARD_ALERT_URL (Slack, Discord...)
 *   - every incident, block and decision goes to Kipora's signed ledger (audit runs "_guard")
 */
import { join } from "node:path";
import type { Kipora } from "@kipora/core";
import type { ApiOptions } from "@kipora/server";
import { Guard, GuardGate, LogWatcher, inspectPath, parseLogList, type Alert, type GuardEventInput } from "@kipora/guard";
import type { StudioStore } from "./store.ts";
import { webhookUrlError } from "./webhooks.ts";

export interface StudioGuard {
  guard: Guard;
  gate: GuardGate;
  /** For startServer's `guard` option: blocks and watches Kipora's own server. */
  serverHook: NonNullable<ApiOptions["guard"]>;
  /** The /guard/* routes (public: each call is signed). */
  mount: NonNullable<NonNullable<ApiOptions["routes"]>["public"]>;
  /** The logs being followed, for Studio to show. */
  logs: Array<{ name: string; format: string; path: string }>;
  stop(): Promise<void>;
}

/** Posts the one-line summary to a chat webhook: Slack and Discord get their own shape, anything else the whole alert. */
async function postAlert(url: string, alert: Alert, fetcher: typeof fetch = fetch): Promise<void> {
  const host = new URL(url).hostname;
  const text = `${alert.summary}\n${alert.explain}`;
  const body = host === "hooks.slack.com" ? { text } : /(^|\.)discord(app)?\.com$/.test(host) ? { content: text.slice(0, 1900) } : { type: "security.incident", ...alertData(alert) };
  await fetcher(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
}

export function alertData(a: Alert) {
  const i = a.incident;
  return {
    kind: a.kind,
    summary: a.summary,
    explain: a.explain,
    at: a.at,
    incident: {
      id: i.id, rule: i.rule, title: i.title, severity: i.severity, subjectKind: i.subjectKind, subjectValue: i.subjectValue,
      count: i.count, firstAt: i.firstAt, lastAt: i.lastAt,
    },
    ...(a.block ? { block: { id: a.block.id, kind: a.block.kind, value: a.block.value, until: a.block.expiresAt } } : {}),
  };
}

export function createStudioGuard(o: {
  dir: string;
  env: Record<string, string | undefined>;
  kipora: Kipora;
  store: StudioStore;
  log?: (line: string) => void;
}): StudioGuard {
  const log = o.log ?? ((line: string) => console.warn(line));
  const alertUrl = o.env.KIPORA_GUARD_ALERT_URL?.trim();
  if (alertUrl && webhookUrlError(alertUrl)) throw new Error(`KIPORA_GUARD_ALERT_URL: ${webhookUrlError(alertUrl)}`);

  const guard = new Guard({
    store: join(o.dir, "guard.db"),
    audit: (facts) => o.kipora.recordAudit("_guard", facts),
    onAlert: async (a) => {
      const tag = a.kind === "blocked" ? "BLOCKED" : a.kind === "repeat" ? "STILL OPEN" : a.kind === "silence" ? "SILENCE" : "SECURITY";
      log(`\n[Kipora Guard] ${tag} ${a.summary}\n  ${a.explain}\n  Open Studio > Security to decide.`);
      o.store.emit("security.incident", alertData(a));
      if (alertUrl) await postAlert(alertUrl, a).catch((err) => log(`[Kipora Guard] could not post to KIPORA_GUARD_ALERT_URL: ${err instanceof Error ? err.message : err}`));
    },
  });
  const gate = new GuardGate(guard);

  // Kipora itself is a source: its own server is watched like any other system.
  const self = guard.ensureSource("kipora", "internal");
  let pending: GuardEventInput[] = [];
  const flush = async () => {
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    await guard.ingest(self.id, batch).catch(() => {});
  };
  const flushTimer = setInterval(() => void flush(), 1000);
  flushTimer.unref();

  const serverHook: StudioGuard["serverHook"] = {
    blocked: ({ ip }) => {
      const b = guard.isBlocked({ ip });
      return b ? { reason: b.reason, until: b.expiresAt } : undefined;
    },
    observe: ({ ip, method, path, status }) => {
      const attack = inspectPath(path).length > 0;
      if (status < 400 && !attack) return;
      const base = { ip, method, path, status };
      pending.push(
        // A request that looks like an attack stays an HTTP request (its status still counts): the probe rules see it.
        attack ? { type: "http.request", ...base }
          : status === 401 ? { type: "token.rejected", ...base, detail: path.startsWith("/studio/") ? "wrong Studio admin key" : "wrong API key" }
          : status === 403 ? { type: "access.denied", ...base }
          : status === 429 ? { type: "rate.limited", ...base }
          : { type: "http.request", ...base },
      );
      if (pending.length >= 200) void flush();
    },
  };

  const mount: StudioGuard["mount"] = (app) => {
    const handle = (method: "GET" | "POST", action: string) => app.on(method, `/guard/${action}`, async (c) => {
      const body = method === "POST" ? await c.req.text() : "";
      const ip = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress ?? null;
      const r = await gate.handle({ method, action, header: (n) => c.req.header(n), body, ip });
      return c.json(r.body as object, r.status as 200);
    });
    handle("POST", "events");
    handle("POST", "check");
    handle("GET", "blocks");
  };

  // Logs: read-only, from where they stopped.
  const logs = parseLogList(o.env.KIPORA_GUARD_LOGS ?? "");
  const watchers = logs.map((l) => {
    const source = guard.ensureSource(l.name, "log");
    const w = new LogWatcher({
      path: l.path,
      format: l.format,
      onEvents: (events) => guard.ingest(source.id, events),
      position: {
        load: () => guard.store.getSetting<{ file: string; pos: number }>(`logpos:${source.id}`),
        save: (p) => guard.store.setSetting(`logpos:${source.id}`, p),
      },
      onError: (err) => log(`[Kipora Guard] could not read the log "${l.name}" (${l.path}): ${err instanceof Error ? err.message : err}`),
    });
    w.start();
    return w;
  });

  guard.start();
  return {
    guard,
    gate,
    serverHook,
    mount,
    logs: logs.map((l) => ({ name: l.name, format: l.format, path: l.path })),
    async stop() {
      clearInterval(flushTimer);
      for (const w of watchers) w.stop();
      await flush();
      await guard.stop();
      guard.close();
    },
  };
}
