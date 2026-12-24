import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { ApprovalError, ForkError, QuotaError, RunLockedError, SignalError, type Kipora, type MetricsCollector, type RunResult, type StreamChunk } from "@kipora/core";
import { findApiKey, type ApiKey, type Scope } from "./auth.ts";
import { ChannelAuthError, DEFAULT_TEXTS, type Channel } from "./channels.ts";
import { PANEL_CSP, PANEL_CSS, PANEL_HTML, PANEL_JS } from "./panel.ts";
import { RateLimiter, parseLimit } from "./ratelimit.ts";
import { WIDGET_JS } from "./widget.ts";

export interface ApiOptions {
  kipora: Kipora;
  keys: ApiKey[];
  /** Maximum request body size in bytes. Default 1 MB. */
  maxBodyBytes?: number;
  /** Where unexpected errors are reported. Default: console.error. */
  onError?: (err: unknown) => void;
  /**
   * Behind reverse proxies (Caddy, nginx): how many of yours there are (true = 1). The visitor's IP is the
   * X-Forwarded-For entry the outermost one added. Turn it on only if they set that header. Default false.
   */
  trustProxy?: boolean | number;
  /** Public chat widget: messages allowed per visitor (IP) and widget key. Default ["10/minute", "200/day"]. */
  widgetLimits?: string[];
  /** Requests allowed per API key (a key's own rateLimit wins). Default ["600/minute"]. false: no limit. */
  rateLimit?: string[] | false;
  /** Serve GET /metrics (scope metrics:read) and count HTTP requests in it. */
  metrics?: MetricsCollector;
  /** While true, GET /ready answers 503 so the load balancer stops sending traffic (set by startServer on shutdown). */
  draining?: () => boolean;
  /** Telegram, WhatsApp, Slack, email...: POST /channels/<id> (see channels.ts). */
  channels?: Channel[];
  /**
   * Your own routes on the same server (Kipora Studio uses it). `public`: before the API key check (static pages,
   * like /panel). `private`: after it, so every request already has a valid key: use `need(scope)` to require a scope,
   * and `c.get("apiKey")` to see which key it was.
   */
  /**
   * A security guard (Kipora Guard). `blocked` is asked before every request except /health and /guard/* and answers
   * 403 for an address the admin (or Guard, with the admin's permission) blocked; `observe` hears every answer, so
   * attacks against this server are noticed too.
   */
  guard?: {
    blocked(req: { ip: string; path: string }): { reason: string; until: string | null } | undefined;
    observe?(req: { ip: string; method: string; path: string; status: number }): void;
  };
  routes?: {
    public?: (app: Hono<ApiEnv>) => void;
    private?: (app: Hono<ApiEnv>, helpers: { need: (scope: Scope) => MiddlewareHandler<ApiEnv> }) => void;
  };
}

type Env = { Variables: { apiKey: ApiKey }; Bindings: { incoming?: { socket?: { remoteAddress?: string } } } };
/** The Hono environment of Kipora's API: c.get("apiKey") is the key of the request. */
export type ApiEnv = Env;

// `agent` is the name of an agent OR a workflow (`workflow` is accepted as an alias).
const id = z.string().regex(/^[A-Za-z0-9_.@:-]{1,200}$/, "letters, digits and _ . @ : - (max 200)");
const runBody = z.object({
  agent: z.string().min(1).optional(), workflow: z.string().min(1).optional(), input: z.unknown(),
  threadId: id.optional(), resourceId: id.optional(),
  /** Only platform keys (without a tenant) may choose it; a tenant key always uses its own. */
  tenantId: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/).optional(),
  /** Instructions for this run only (a chatbot's tone and rules). Needs the runs:context scope. */
  context: z.string().max(8000).optional(),
})
  .refine((b) => b.input !== undefined, { message: "input is required", path: ["input"] })
  .refine((b) => !!(b.agent ?? b.workflow), { message: "agent (or workflow) is required", path: ["agent"] });
const widgetBody = z.object({
  message: z.string().trim().min(1).max(2000),
  thread: z.string().max(200).optional(),
  agent: z.string().max(64).optional(),
});
const signalBody = z.object({ data: z.unknown().optional() });
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/, "use YYYY-MM-DD or an ISO date");
const costQuery = z.object({
  groupBy: z.enum(["day", "agent", "model", "tenant"]).default("day"), from: isoDate.optional(), to: isoDate.optional(), tenantId: z.string().optional(),
});
const resumeBody = z.object({ unsafe: z.enum(["retry", "skip"]).optional() });
const forkBody = z.object({
  atSeq: z.number().int().min(1).optional(),
  model: z.string().regex(/^[A-Za-z0-9_.-]+\/[^\s]{1,200}$/, 'use "provider/model"').optional(),
  instructions: z.string().max(20_000).optional(),
  label: z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/, "letters, digits and _ . - (max 40)").optional(),
});
const decideBody = z.object({
  approved: z.boolean(),
  note: z.string().max(2000).optional(),
  // A back office deciding for one of its users ("ana@shop.se"). The key stays accountable: it is recorded as "key (for ana@shop.se)".
  onBehalfOf: z.string().min(1).max(200).optional(),
});
const listQuery = z.object({
  status: z.enum(["running", "completed", "failed", "paused", "waiting"]).optional(),
  agent: z.string().optional(),
  threadId: z.string().optional(),
  tenantId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

/** Throw it from a route to answer { error, message } with that status (also from routes added with `routes`). */
export class HttpError extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 409 | 429 | 501, message: string) {
    super(message);
  }
}

/**
 * Kipora's HTTP API (Hono). Every route except /health needs `Authorization: Bearer <key>`,
 * and each route checks the key's scopes. Errors are always JSON: { error, message }.
 */
export function createApi(opts: ApiOptions): Hono<Env> {
  if (!opts.keys.length) throw new Error("createApi(): at least one API key is required");
  const { kipora } = opts;
  const app = new Hono<Env>();

  // The widget is loaded by OTHER web sites: it needs other headers (CORS, cross-origin resources).
  const strict = secureHeaders();
  const widgetHeaders = secureHeaders({ crossOriginResourcePolicy: "cross-origin", crossOriginOpenerPolicy: false });
  app.use("*", (c, next) => (c.req.path === "/widget.js" || c.req.path === "/widget/chat" ? widgetHeaders(c, next) : strict(c, next)));
  if (opts.guard) {
    const guard = opts.guard;
    app.use("*", async (c, next) => {
      if (c.req.path === "/health" || c.req.path.startsWith("/guard/")) return next();
      const ip = clientIp(c, opts.trustProxy);
      const b = guard.blocked({ ip, path: c.req.path });
      if (b) return c.json({ error: "blocked", message: "This address is blocked. If you think it is a mistake, contact the site's owner." }, 403);
      await next();
      if (guard.observe) {
        const url = new URL(c.req.url);
        try {
          guard.observe({ ip, method: c.req.method, path: url.pathname + url.search, status: c.res.status });
        } catch {
          // Watching must never break an answer.
        }
      }
    });
  }
  app.use("*", bodyLimit({
    maxSize: opts.maxBodyBytes ?? 1024 * 1024,
    onError: (c) => c.json({ error: "payload_too_large", message: "Request body is too large" }, 413),
  }));

  // HTTP metrics: the route pattern ("/runs/:id"), never the real path (ids would make endless series).
  if (opts.metrics) {
    const m = opts.metrics;
    app.use("*", async (c, next) => {
      const start = performance.now();
      try {
        await next();
      } finally {
        m.recordHttp(c.req.method, c.req.routePath || "unmatched", c.res.status, (performance.now() - start) / 1000);
      }
    });
  }

  // Liveness: the process answers. Readiness: it can also reach its database, and it is not shutting down.
  app.get("/health", (c) => c.json({ ok: true }));
  app.get("/ready", async (c) => {
    if (opts.draining?.()) return c.json({ ok: false, reason: "shutting down" }, 503);
    try {
      await kipora.store.getRun("_ready_probe");
      return c.json({ ok: true });
    } catch {
      return c.json({ ok: false, reason: "database unreachable" }, 503);
    }
  });

  // ---------- web panel (public files, no data: the page asks for an API key) ----------
  const asset = (body: string, type: string) => (c: Context) => {
    c.header("Content-Security-Policy", PANEL_CSP);
    c.header("Cache-Control", "no-cache");
    return c.body(body, 200, { "Content-Type": `${type}; charset=utf-8` });
  };
  app.get("/panel", asset(PANEL_HTML, "text/html"));
  app.get("/panel/app.css", asset(PANEL_CSS, "text/css"));
  app.get("/panel/app.js", asset(PANEL_JS, "text/javascript"));

  // ---------- public chat widget (the script is public; chatting needs a widget key) ----------
  app.get("/widget.js", (c) => {
    c.header("Cache-Control", "public, max-age=300");
    return c.body(WIDGET_JS, 200, { "Content-Type": "text/javascript; charset=utf-8" });
  });
  const widgetOrigins = new Set(opts.keys.flatMap((k) => (k.scopes.includes("widget") ? k.origins ?? [] : [])));
  const cors = (c: Context, origin: string) => {
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Vary", "Origin");
  };
  // The browser asks first (preflight) without the key: answer for any origin that some widget key allows.
  app.options("/widget/chat", (c) => {
    const origin = c.req.header("origin") ?? "";
    if (!widgetOrigins.has(origin)) return c.body(null, 403);
    cors(c, origin);
    c.header("Access-Control-Allow-Methods", "POST");
    c.header("Access-Control-Allow-Headers", "authorization, content-type");
    c.header("Access-Control-Max-Age", "600");
    return c.body(null, 204);
  });

  mountChannels(app, opts);
  opts.routes?.public?.(app);

  const defaultLimiter = new RateLimiter((opts.rateLimit || ["600/minute"]).map(parseLimit));
  const keyLimiters = new Map(opts.keys.filter((k) => k.rateLimit).map((k) => [k.name, new RateLimiter([parseLimit(k.rateLimit!)])]));
  const limiterFor = (k: ApiKey) => keyLimiters.get(k.name) ?? defaultLimiter;

  app.use("*", async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    const key = match ? findApiKey(opts.keys, match[1]!) : undefined;
    if (!key) {
      c.header("WWW-Authenticate", 'Bearer realm="kipora"');
      throw new HttpError(401, "Missing or invalid API key");
    }
    c.set("apiKey", key);
    // Per-key limit (widget keys have their own, per visitor).
    if (opts.rateLimit !== false && !key.scopes.includes("widget")) {
      const wait = limiterFor(key).take(key.name);
      if (wait) {
        c.header("Retry-After", String(wait));
        throw new HttpError(429, "Too many requests for this API key: slow down");
      }
    }
    await next();
  });

  const need = (scope: Scope): MiddlewareHandler<Env> => async (c, next) => {
    if (!c.get("apiKey").scopes.includes(scope)) throw new HttpError(403, `This API key lacks the "${scope}" scope`);
    await next();
  };

  // A tenant key only sees its tenant: another tenant's run is "not found", never "forbidden" (that would confirm it exists).
  const tenantOf = (c: Context<Env>) => c.get("apiKey").tenant;
  const scopeTenant = (c: Context<Env>, asked?: string) => {
    const own = tenantOf(c);
    if (own && asked && asked !== own) throw new HttpError(403, `This API key belongs to tenant "${own}"`);
    return own ?? asked;
  };
  const runOr404 = async (id: string, c?: Context<Env>) => {
    const run = await kipora.getRun(id);
    const own = c ? tenantOf(c) : undefined;
    if (!run || (own && run.tenantId !== own)) throw new HttpError(404, `Run ${id} not found`);
    return run;
  };

  /** The agent/workflow a run request names, checked against what exists and what this key may run. */
  const runnable = (c: Context<Env>, name: string) => {
    if (!kipora.agentNames().includes(name) && !kipora.workflowNames().includes(name)) throw new HttpError(404, `Agent or workflow "${name}" not found`);
    const allowed = c.get("apiKey").agents;
    if (allowed && !allowed.includes(name)) throw new HttpError(403, `This API key cannot run "${name}"`);
    return name;
  };

  // ---------- metrics (Prometheus) ----------
  if (opts.metrics) {
    const m = opts.metrics;
    app.get("/metrics", need("metrics:read"), (c) => c.body(m.render(), 200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" }));
  }

  // ---------- agents ----------
  app.get("/agents", need("runs:read"), (c) => {
    const allowed = c.get("apiKey").agents;
    const keep = (n: string) => !allowed || allowed.includes(n);
    return c.json({ agents: kipora.agentNames().filter(keep), workflows: kipora.workflowNames().filter(keep) });
  });

  /** A run's own instructions: only a key with runs:context (the operator's server) may give them. */
  const contextOf = (c: { get(k: "apiKey"): ApiKey }, body: { context?: string }): { context?: string } => {
    if (body.context === undefined) return {};
    if (!c.get("apiKey").scopes.includes("runs:context")) throw new HttpError(403, "context needs the runs:context scope");
    return { context: body.context };
  };

  // ---------- runs ----------
  app.post("/runs", need("runs:write"), async (c) => {
    const body = await parse(c, runBody);
    const name = runnable(c, (body.agent ?? body.workflow)!);
    try {
      const tenantId = scopeTenant(c, body.tenantId);
      return c.json(await kipora.run(name, body.input, { threadId: body.threadId, resourceId: body.resourceId, ...(tenantId ? { tenantId } : {}), ...contextOf(c, body) }), 201);
    } catch (err) {
      if (err instanceof z.ZodError) throw new HttpError(400, issues(err)); // workflow input schema
      throw err;
    }
  });

  // The same, answered as Server-Sent Events while it runs: "text" (the answer as it is written), "event" (each
  // ledger event), and at the end "done" (the same JSON POST /runs returns) or "error" ({ error, message }).
  app.post("/runs/stream", need("runs:write"), async (c) => {
    const body = await parse(c, runBody);
    const name = runnable(c, (body.agent ?? body.workflow)!);
    const tenantId = scopeTenant(c, body.tenantId);
    return sseRun(c, (stream) => kipora.run(name, body.input, {
      threadId: body.threadId, resourceId: body.resourceId, ...(tenantId ? { tenantId } : {}), ...contextOf(c, body), stream,
    }), (chunk) => ({ event: chunk.type, data: chunk }), (r) => r, opts.onError);
  });

  app.get("/runs", need("runs:read"), async (c) => {
    if (!kipora.store.listRuns) throw new HttpError(501, "This store cannot list runs");
    const q = listQuery.safeParse(c.req.query());
    if (!q.success) throw new HttpError(400, issues(q.error));
    const tenantId = scopeTenant(c, q.data.tenantId);
    return c.json(await kipora.store.listRuns({ ...q.data, ...(tenantId ? { tenantId } : {}) }));
  });

  app.get("/runs/:id", need("runs:read"), async (c) => c.json(await runOr404(c.req.param("id"), c)));

  app.get("/runs/:id/events", need("runs:read"), async (c) => {
    await runOr404(c.req.param("id"), c);
    return c.json(await kipora.events(c.req.param("id")));
  });

  app.get("/runs/:id/verify", need("runs:read"), async (c) => {
    await runOr404(c.req.param("id"), c);
    return c.json(await kipora.verify(c.req.param("id")));
  });

  // ---------- time travel ----------
  app.get("/runs/:id/timeline", need("runs:read"), async (c) => {
    await runOr404(c.req.param("id"), c);
    return c.json(await kipora.timeline(c.req.param("id")));
  });

  app.post("/runs/:id/fork", need("runs:write"), async (c) => {
    await runOr404(c.req.param("id"), c);
    const body = await parse(c, forkBody, true);
    return c.json(await kipora.fork(c.req.param("id"), body), 201);
  });

  // A self-contained copy to archive or give to an auditor: `pnpm ledger:verify run.json`.
  app.get("/runs/:id/export", need("runs:read"), async (c) => {
    const id = c.req.param("id");
    await runOr404(id, c);
    c.header("Content-Disposition", `attachment; filename="${id.replace(/[^\w.-]/g, "_")}.json"`);
    return c.json(await kipora.exportRun(id));
  });

  app.post("/runs/:id/resume", need("runs:write"), async (c) => {
    await runOr404(c.req.param("id"), c);
    const body = await parse(c, resumeBody, true);
    return c.json(await kipora.resume(c.req.param("id"), body));
  });

  app.post("/runs/:id/signals/:name", need("runs:write"), async (c) => {
    await runOr404(c.req.param("id"), c);
    const body = await parse(c, signalBody, true);
    return c.json(await kipora.signal(c.req.param("id"), c.req.param("name"), body.data ?? null));
  });

  // ---------- costs ----------
  app.get("/costs", need("runs:read"), async (c) => {
    if (!kipora.store.costReport) throw new HttpError(501, "This store cannot report costs");
    const q = costQuery.safeParse(c.req.query());
    if (!q.success) throw new HttpError(400, issues(q.error));
    const tenantId = scopeTenant(c, q.data.tenantId);
    return c.json(await kipora.costReport({ ...q.data, ...(tenantId ? { tenantId } : {}) }));
  });

  // ---------- approvals ----------
  app.get("/approvals", need("runs:read"), async (c) => {
    if (!kipora.store.listRuns) throw new HttpError(501, "This store cannot list runs");
    const tenantId = scopeTenant(c, c.req.query("tenantId"));
    return c.json(await kipora.pendingApprovals({ agent: c.req.query("agent"), ...(tenantId ? { tenantId } : {}) }));
  });

  app.post("/runs/:id/approvals/:stepKey", need("approvals:decide"), async (c) => {
    await runOr404(c.req.param("id"), c);
    const body = await parse(c, decideBody);
    // Who decided comes from the API key, never from the request body alone: onBehalfOf only adds the person the key acts for.
    const key = c.get("apiKey").name;
    const by = body.onBehalfOf ? `${key} (for ${body.onBehalfOf})` : key;
    const decision = { approved: body.approved, by, ...(body.note ? { note: body.note } : {}) };
    return c.json(await kipora.decide(c.req.param("id"), c.req.param("stepKey"), decision));
  });

  // ---------- GDPR: right to erasure ----------
  // Deletes the person's memories and key (their runs become unreadable) and records it in the ledger.
  // Who asked is the API key; a tenant key can only erase people of its own tenant.
  app.delete("/subjects/:resourceId", need("subjects:erase"), async (c) => {
    const resourceId = id.safeParse(c.req.param("resourceId"));
    if (!resourceId.success) throw new HttpError(400, `resourceId: ${issues(resourceId.error)}`);
    const tenantId = scopeTenant(c, c.req.query("tenantId"));
    try {
      return c.json(await kipora.eraseSubject(resourceId.data, { by: c.get("apiKey").name, ...(tenantId ? { tenantId } : {}) }));
    } catch (err) {
      if (err instanceof Error && /needs per-person keys/.test(err.message)) throw new HttpError(501, err.message);
      throw err;
    }
  });

  // ---------- public chat widget ----------
  const widgetLimiter = new RateLimiter((opts.widgetLimits ?? ["10/minute", "200/day"]).map(parseLimit));
  // The conversation id is chosen by the server and signed with the key's hash: a visitor cannot jump into another thread.
  const signThread = (k: ApiKey, id: string) => createHmac("sha256", k.hash).update(`widget-thread:${id}`).digest("base64url").slice(0, 22);
  const threadOf = (k: ApiKey, token?: string) => {
    if (token) {
      const [id, sig] = token.split(".");
      const good = id && sig && /^[0-9a-f-]{36}$/.test(id) ? signThread(k, id) : "";
      if (good && sig!.length === good.length && timingSafeEqual(Buffer.from(sig!), Buffer.from(good))) return { id: id!, token };
    }
    const id = randomUUID();
    return { id, token: `${id}.${signThread(k, id)}` };
  };
  app.post("/widget/chat", need("widget"), async (c) => {
    const key = c.get("apiKey");
    const origin = c.req.header("origin") ?? "";
    if (!key.origins?.includes(origin)) throw new HttpError(403, "This widget key is not allowed on this web site");
    cors(c, origin);
    const body = await parse(c, widgetBody);
    const agentName = body.agent ?? key.agents![0]!;
    if (!key.agents!.includes(agentName)) throw new HttpError(403, `This widget key cannot chat with "${agentName}"`);
    const wait = widgetLimiter.take(`${key.name}|${clientIp(c, opts.trustProxy)}`);
    if (wait) {
      c.header("Retry-After", String(wait));
      throw new HttpError(429, "Too many messages: try again in a moment");
    }
    const thread = threadOf(key, body.thread);
    return sseRun(c, (stream) => kipora.run(runnable(c, agentName), body.message, {
      threadId: `w_${thread.id}`, ...(key.tenant ? { tenantId: key.tenant } : {}), stream,
    }), (chunk) => (chunk.type === "text" ? { event: "text", data: { stepKey: chunk.stepKey, delta: chunk.delta } }
      // A visitor sees that the agent is working, never what its tools do or receive.
      : chunk.event === "tool.called" ? { event: "busy", data: {} } : undefined),
    (r) => ({
      thread: thread.token, status: r.status,
      text: r.status === "completed" && typeof r.output === "string" ? r.output
        : r.status === "paused" ? "Someone on the team will review your request and get back to you."
        : "I cannot answer right now. Please try again in a few minutes.",
    }), opts.onError);
  });

  opts.routes?.private?.(app, { need });

  // ---------- errors ----------
  app.notFound((c) => c.json({ error: "not_found", message: "Route not found" }, 404));
  app.onError((err, c) => {
    if (err instanceof HttpError) {
      // 429 from the widget limiter is "too many requests", not a tenant quota.
      const error = err.status === 429 && /^Too many/.test(err.message) ? "rate_limited" : codeFor(err.status);
      return c.json({ error, message: err.message }, err.status);
    }
    if (err instanceof RunLockedError) return c.json({ error: "conflict", message: err.message }, 409);
    if (err instanceof ApprovalError || err instanceof SignalError) return c.json({ error: "conflict", message: err.message }, 409);
    if (err instanceof ForkError) return c.json({ error: "bad_request", message: err.message }, 400);
    if (err instanceof QuotaError) return c.json({ error: "quota_exceeded", message: err.message }, 429);
    (opts.onError ?? console.error)(err);
    return c.json({ error: "internal", message: "Internal error" }, 500);
  });

  return app;
}

const CHANNEL_THREAD = "channel:";
const b64 = (s: string) => Buffer.from(s).toString("base64url");

/**
 * Channel webhooks. They have no API key: each platform proves itself with its own signature. The answer to the
 * platform is immediate; the agent runs afterwards, and its answer (or "waiting for a person", or "it failed") is sent
 * when the run gets there, also if that happens later, after a human approval.
 */
function mountChannels(app: Hono<Env>, opts: ApiOptions): void {
  const { kipora } = opts;
  const report = opts.onError ?? console.error;
  const channels = new Map<string, Channel>();
  for (const ch of opts.channels ?? []) {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(ch.id)) throw new Error(`Channel id "${ch.id}": letters, digits, - and _`);
    if (channels.has(ch.id)) throw new Error(`Two channels with id "${ch.id}"`);
    if (!kipora.agentNames().includes(ch.agent) && !kipora.workflowNames().includes(ch.agent)) throw new Error(`Channel "${ch.id}": agent "${ch.agent}" does not exist`);
    if (kipora.agentNames().includes(ch.agent) && !kipora.agentDef(ch.agent).untrustedInput) {
      console.warn(`Channel "${ch.id}": the agent "${ch.agent}" does not have untrustedInput: true. Anyone can write to it: consider turning it on.`);
    }
    channels.set(ch.id, ch);
  }
  if (!channels.size) return;

  const limiters = new Map([...channels.values()].map((ch) => [ch.id, new RateLimiter((ch.limits ?? ["20/minute", "300/day"]).map(parseLimit))]));
  // Platforms retry a webhook they think failed: the same message id is handled once.
  const seen = new Set<string>();
  const firstTime = (key: string) => {
    if (seen.has(key)) return false;
    if (seen.size >= 20_000) seen.delete(seen.values().next().value!);
    seen.add(key);
    return true;
  };
  const text = (ch: Channel, k: keyof typeof DEFAULT_TEXTS) => ch.texts?.[k] ?? DEFAULT_TEXTS[k];
  const deliver = (ch: Channel, conversation: string, body: string) => {
    ch.send(conversation, body).catch((err) => report(new Error(`Channel "${ch.id}": could not send the answer: ${err instanceof Error ? err.message : err}`)));
  };

  // Answers go out when the run reaches them: now, or after an approval hours later.
  kipora.observe((e) => {
    if (e.type !== "run.completed" && e.type !== "run.failed" && e.type !== "run.paused") return;
    if (e.type === "run.paused" && !["approval_required", "waiting_child"].includes(String(e.payload.reason))) return;
    void (async () => {
      const run = await kipora.getRun(e.runId);
      const t = run?.threadId;
      if (!t?.startsWith(CHANNEL_THREAD)) return;
      const [, id, conv] = t.split(":");
      const ch = channels.get(id!);
      if (!ch || !conv) return;
      const to = Buffer.from(conv, "base64url").toString();
      if (e.type === "run.completed") {
        // From the event: the run record is updated just after it.
        const out = e.payload.output;
        const body = typeof out === "string" ? out : JSON.stringify(out);
        if (body?.trim()) deliver(ch, to, body);
      } else {
        deliver(ch, to, text(ch, e.type === "run.failed" ? "failed" : "waiting"));
      }
    })().catch(report);
  });

  const handle = async (c: Context<Env>) => {
    const ch = channels.get(c.req.param("id") ?? "");
    if (!ch) throw new HttpError(404, "Channel not found");
    if (c.req.method === "GET") {
      const res = ch.verify?.(new URL(c.req.url));
      if (!res) throw new HttpError(404, "Nothing here");
      return res;
    }
    const raw = await c.req.text();
    let got;
    try {
      got = await ch.receive(raw, c.req.raw.headers);
    } catch (err) {
      if (err instanceof ChannelAuthError) throw new HttpError(401, "Invalid signature");
      if (err instanceof SyntaxError) throw new HttpError(400, "Invalid JSON");
      throw err;
    }
    for (const u of got.unsupported ?? []) {
      if (firstTime(`${ch.id}|${u.id}`)) deliver(ch, u.conversation, text(ch, "notText"));
    }
    for (const m of got.messages) {
      if (!firstTime(`${ch.id}|${m.id}`)) continue;
      if (ch.allow && !ch.allow(m.from)) continue;
      const threadId = `${CHANNEL_THREAD}${ch.id}:${b64(m.conversation)}`;
      if (threadId.length > 200) continue;
      if (limiters.get(ch.id)!.take(m.from)) {
        deliver(ch, m.conversation, text(ch, "limited"));
        continue;
      }
      const resourceId = `${ch.id}:${m.from.replace(/[^A-Za-z0-9_.@-]/g, "_")}`.slice(0, 200);
      kipora.run(ch.agent, m.text.slice(0, 4000), { threadId, resourceId, ...(ch.tenant ? { tenantId: ch.tenant } : {}) })
        .catch((err) => {
          report(err);
          deliver(ch, m.conversation, text(ch, "failed"));
        });
    }
    return got.response;
  };
  app.get("/channels/:id", handle);
  app.post("/channels/:id", handle);
}

/**
 * Visitor IP: the socket's, or behind trusted proxies the X-Forwarded-For entry the outermost of them added. It is
 * counted from the right (true = 1 proxy): what is further to the left was written by the visitor and can be a lie.
 */
function clientIp(c: Context<Env>, trustProxy?: boolean | number): string {
  const hops = trustProxy === true ? 1 : Number(trustProxy || 0);
  if (hops > 0) {
    const chain = (c.req.header("x-forwarded-for") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    const fwd = chain[chain.length - hops];
    if (fwd) return fwd;
  }
  return c.env?.incoming?.socket?.remoteAddress ?? "unknown";
}

/**
 * Runs something that reports StreamChunks and answers as Server-Sent Events. `map` decides what each chunk becomes
 * (undefined = not sent), `done` the final message. A comment every 15 s keeps proxies from closing the connection.
 * If the client goes away the run goes on: it is durable, and its result is in the ledger.
 */
function sseRun(
  c: Context<Env>,
  start: (stream: (chunk: StreamChunk) => void) => Promise<RunResult>,
  map: (chunk: StreamChunk) => { event: string; data: unknown } | undefined,
  done: (r: RunResult) => unknown,
  onError: (err: unknown) => void = console.error,
) {
  c.header("Cache-Control", "no-cache");
  c.header("X-Accel-Buffering", "no"); // nginx: do not buffer the stream
  return streamSSE(c, async (sse) => {
    let open = true;
    sse.onAbort(() => {
      open = false;
    });
    // Chunks arrive synchronously; writes are chained so they keep their order.
    let chain = Promise.resolve();
    const send = (event: string, data: unknown) => {
      if (!open) return;
      chain = chain.then(() => sse.writeSSE({ event, data: JSON.stringify(data) })).catch(() => {
        open = false;
      });
    };
    const ping = setInterval(() => {
      if (open) chain = chain.then(() => sse.write(": ping\n\n")).then(() => {}, () => {});
    }, 15_000);
    try {
      const result = await start((chunk) => {
        const m = map(chunk);
        if (m) send(m.event, m.data);
      });
      send("done", done(result));
    } catch (err) {
      const [error, message] = err instanceof QuotaError ? ["quota_exceeded", err.message]
        : err instanceof RunLockedError ? ["conflict", err.message]
        : err instanceof z.ZodError ? ["bad_request", issues(err)]
        : ["internal", "Internal error"];
      if (error === "internal") onError(err);
      send("error", { error, message });
    } finally {
      clearInterval(ping);
      await chain;
    }
  });
}

async function parse<T>(c: Context, schema: z.ZodType<T>, optional = false): Promise<T> {
  const text = await c.req.text();
  if (!text.trim() && optional) return schema.parse({});
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new HttpError(400, "Body must be valid JSON (UTF-8)");
  }
  const r = schema.safeParse(json);
  if (!r.success) throw new HttpError(400, issues(r.error));
  return r.data;
}

function issues(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.join(".") || "(body)"}: ${i.message}`).join("; ");
}

function codeFor(status: number): string {
  return ({ 400: "bad_request", 401: "unauthorized", 403: "forbidden", 404: "not_found", 409: "conflict", 429: "quota_exceeded", 501: "not_implemented" } as Record<number, string>)[status] ?? "error";
}
