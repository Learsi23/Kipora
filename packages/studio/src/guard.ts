/**
 * Kipora Guard inside Studio's server:
 *   - POST /guard/events, POST /guard/check, GET /guard/blocks   signed calls from the systems it watches
 *   - the logs in KIPORA_GUARD_LOGS, followed read-only
 *   - Kipora's own server is watched and protected too (wrong admin keys, scanners)
 *   - alerts: the console, Studio's Security tab, webhooks ("security.incident") and KIPORA_GUARD_ALERT_URL (Slack, Discord...)
 *   - every incident, block and decision goes to Kipora's signed ledger (audit runs "_guard")
 *   - G3: a local model EXPLAINS incidents, a daily digest, and read-only reviews of project folders
 */
import { isAbsolute, join, relative, resolve } from "node:path";
import type { Kipora } from "@kipora/core";
import type { ApiOptions } from "@kipora/server";
import {
  AI_LANGUAGES, Guard, GuardGate, LogWatcher, explainIncident, inspectPath, makeDigest, parseLogList, runReview,
  type AiCheck, type AiLanguage, type Alert, type Digest, type GuardEventInput, type GuardModel, type Review,
} from "@kipora/guard";
import type { ModelProvider } from "@kipora/models";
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
  ai: GuardAi;
  stop(): Promise<void>;
}

export interface AiSettings {
  /** Explain high and critical incidents as soon as they open. */
  autoExplain: boolean;
  language: AiLanguage;
  /** The hour (this computer's time) of the daily digest; null = no daily digest. */
  digestHour: number | null;
}

export const DEFAULT_AI_SETTINGS: AiSettings = { autoExplain: true, language: "en", digestHour: 8 };

export interface GuardAi {
  /** The model that explains incidents and writes the digest's reading (null: none usable). */
  model: GuardModel | null;
  /** The model that reviews code (null: only the fixed checks). */
  reviewModel: GuardModel | null;
  /** Why a model is missing, in plain words. */
  notes: string[];
  /** Folders Studio may review (the command line can review any). */
  reviewRoots: string[];
  settings(): AiSettings;
  setSettings(s: AiSettings): AiSettings;
  explain(incidentId: string): Promise<{ text: string; model: string; createdAt: string; checks: AiCheck | null }>;
  digestNow(): Promise<Digest>;
  startReview(path: string, useAi: boolean): Review;
}

/**
 * A Kipora model as a GuardModel. Only models that run here are used unless KIPORA_GUARD_ALLOW_CLOUD=yes:
 * incidents contain addresses and accounts, and project reviews contain your code.
 */
export function guardModelFrom(ref: string | undefined, providers: ModelProvider[], env: Record<string, string | undefined>, timeoutMs: number): { model: GuardModel | null; note?: string } {
  if (!ref || ref.toLowerCase() === "off") return { model: null, note: "turned off" };
  const [pid, ...rest] = ref.split("/");
  const name = rest.join("/");
  const provider = providers.find((p) => p.id === pid);
  if (!provider || !name) return { model: null, note: `"${ref}" is not available (no provider "${pid}")` };
  if (!provider.local && env.KIPORA_GUARD_ALLOW_CLOUD?.toLowerCase() !== "yes") {
    return { model: null, note: `"${ref}" runs in the cloud: incident data and code would leave this computer. Set KIPORA_GUARD_ALLOW_CLOUD=yes to allow it.` };
  }
  return {
    model: {
      name: ref,
      local: provider.local,
      async generate({ system, prompt, maxTokens, temperature, signal }) {
        const timeout = AbortSignal.timeout(timeoutMs);
        const r = await provider.generate({
          model: name, system, maxTokens, messages: [{ role: "user", content: prompt }], ...(temperature !== undefined ? { temperature } : {}),
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        return r.text;
      },
    },
  };
}

/** Is `path` inside one of the roots? (No "..", no other drive.) */
export function insideRoots(path: string, roots: string[]): boolean {
  const p = resolve(path);
  return roots.some((r) => {
    const rel = relative(resolve(r), p);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  });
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
  /** Kipora's model providers, for the AI helper. Without them the AI parts stay off. */
  providers?: ModelProvider[];
  /** Folders Studio may review besides KIPORA_GUARD_REVIEW_ROOTS and KIPORA_FORGE_ROOT. */
  reviewRoots?: string[];
  /** Test hook: replace the models. */
  models?: { model?: GuardModel | null; reviewModel?: GuardModel | null };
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
      // The AI explains serious new incidents in the background. It never acts: the text is only shown.
      if ((a.kind === "opened" || a.kind === "escalated") && (a.incident.severity === "high" || a.incident.severity === "critical") && aiSettings().autoExplain) {
        queueExplain(a.incident.id);
      }
    },
  });

  // ---------- G3: the AI helper (explains only) ----------
  const providers = o.providers ?? [];
  const picked = guardModelFrom(o.env.KIPORA_GUARD_MODEL ?? "ollama/qwen2.5:14b", providers, o.env, 180_000);
  const pickedReview = guardModelFrom(o.env.KIPORA_GUARD_REVIEW_MODEL ?? "ollama/qwen2.5-coder:32b", providers, o.env, 300_000);
  const aiModel = o.models && "model" in o.models ? o.models.model ?? null : picked.model;
  const reviewModel = o.models && "reviewModel" in o.models ? o.models.reviewModel ?? null : pickedReview.model;
  const notes = [
    ...(aiModel ? [] : [`Explanations: ${picked.note ?? "no model"}.`]),
    ...(reviewModel ? [] : [`Code review: ${pickedReview.note ?? "no model"}; only the fixed checks run.`]),
  ];
  const aiSettings = (): AiSettings => ({ ...DEFAULT_AI_SETTINGS, ...(guard.store.getSetting<Partial<AiSettings>>("ai") ?? {}) });

  // One explanation at a time: a local model is busy enough.
  const queue: string[] = [];
  let working = false;
  const queueExplain = (id: string) => {
    if (!aiModel || queue.includes(id) || queue.length >= 20) return;
    queue.push(id);
    void work();
  };
  const work = async () => {
    if (working) return;
    working = true;
    while (queue.length) {
      const id = queue.shift()!;
      try {
        await explainIncident(guard, aiModel!, id, aiSettings().language);
      } catch (err) {
        log(`[Kipora Guard] the AI could not explain ${id}: ${err instanceof Error ? err.message : err}`);
      }
    }
    working = false;
  };

  const deliverDigest = async (d: Digest) => {
    const text = d.aiText ? `${d.text}\n\nIn short (${d.model}, an AI can be wrong): ${d.aiText}` : d.text;
    log(`\n[Kipora Guard] DAILY DIGEST\n${text}\n`);
    o.store.emit("security.digest", { id: d.id, createdAt: d.createdAt, since: d.since, text: d.text, aiText: d.aiText, model: d.model });
    if (alertUrl) {
      const host = new URL(alertUrl).hostname;
      const body = host === "hooks.slack.com" ? { text } : /(^|\.)discord(app)?\.com$/.test(host) ? { content: text.slice(0, 1900) } : { type: "security.digest", ...d };
      await fetch(alertUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) })
        .catch((err) => log(`[Kipora Guard] could not post the digest: ${err instanceof Error ? err.message : err}`));
    }
  };
  let digesting = false;
  const digestNow = async () => {
    digesting = true;
    try {
      const d = await makeDigest(guard, { ...(aiModel ? { model: aiModel } : {}), language: aiSettings().language });
      guard.store.setSetting("lastDigestDay", new Date().toLocaleDateString("sv-SE"));
      await deliverDigest(d);
      return d;
    } finally {
      digesting = false;
    }
  };
  // Once a day, at the chosen hour (this computer's clock).
  const digestTimer = setInterval(() => {
    const hour = aiSettings().digestHour;
    const now = new Date();
    if (hour === null || digesting || now.getHours() < hour) return;
    if (guard.store.getSetting<string>("lastDigestDay") === now.toLocaleDateString("sv-SE")) return;
    void digestNow().catch((err) => log(`[Kipora Guard] the daily digest failed: ${err instanceof Error ? err.message : err}`));
  }, 60_000);
  digestTimer.unref();

  const reviewRoots = [
    ...(o.env.KIPORA_GUARD_REVIEW_ROOTS ?? "").split(";").map((x) => x.trim()).filter(Boolean),
    ...(o.env.KIPORA_FORGE_ROOT ? [o.env.KIPORA_FORGE_ROOT] : []),
    ...(o.reviewRoots ?? []),
  ].map((r) => resolve(r));
  let reviewing = 0;

  const ai: GuardAi = {
    model: aiModel,
    reviewModel,
    notes,
    reviewRoots,
    settings: aiSettings,
    setSettings(next) {
      if (!(next.language in AI_LANGUAGES)) throw new Error("Unknown language");
      guard.store.setSetting("ai", next);
      return aiSettings();
    },
    async explain(id) {
      if (!aiModel) throw new Error(notes[0] ?? "No model for explanations");
      const n = await explainIncident(guard, aiModel, id, aiSettings().language);
      return { text: n.text, model: n.model, createdAt: n.createdAt, checks: n.checks };
    },
    digestNow,
    startReview(path, useAi) {
      if (!path.trim() || !insideRoots(path, reviewRoots)) {
        throw new Error(`Studio may only review folders inside: ${reviewRoots.join("; ") || "(none: set KIPORA_GUARD_REVIEW_ROOTS)"}. For any other folder use "npx kipora guard review <folder>".`);
      }
      if (reviewing >= 2) throw new Error("Two reviews are already running: wait for one to finish");
      reviewing++;
      const run = runReview(guard, resolve(path), { ...(useAi && reviewModel ? { model: reviewModel } : {}), language: aiSettings().language });
      void run.finally(() => { reviewing--; });
      // The review row exists from the first moment ("running").
      return guard.store.reviews(1)[0]!;
    },
  };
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
    handle("GET", "alerts");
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
    ai,
    async stop() {
      clearInterval(flushTimer);
      clearInterval(digestTimer);
      for (const w of watchers) w.stop();
      await flush();
      await guard.stop();
      guard.close();
    },
  };
}
