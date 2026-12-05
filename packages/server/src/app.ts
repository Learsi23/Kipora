import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import { ApprovalError, ForkError, RunLockedError, SignalError, type Kipora } from "@kipora/core";
import { findApiKey, type ApiKey, type Scope } from "./auth.ts";
import { PANEL_CSP, PANEL_CSS, PANEL_HTML, PANEL_JS } from "./panel.ts";

export interface ApiOptions {
  kipora: Kipora;
  keys: ApiKey[];
  /** Maximum request body size in bytes. Default 1 MB. */
  maxBodyBytes?: number;
  /** Where unexpected errors are reported. Default: console.error. */
  onError?: (err: unknown) => void;
}

type Env = { Variables: { apiKey: ApiKey } };

// `agent` is the name of an agent OR a workflow (`workflow` is accepted as an alias).
const id = z.string().regex(/^[A-Za-z0-9_.@:-]{1,200}$/, "letters, digits and _ . @ : - (max 200)");
const runBody = z.object({
  agent: z.string().min(1).optional(), workflow: z.string().min(1).optional(), input: z.unknown(),
  threadId: id.optional(), resourceId: id.optional(),
})
  .refine((b) => b.input !== undefined, { message: "input is required", path: ["input"] })
  .refine((b) => !!(b.agent ?? b.workflow), { message: "agent (or workflow) is required", path: ["agent"] });
const signalBody = z.object({ data: z.unknown().optional() });
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/, "use YYYY-MM-DD or an ISO date");
const costQuery = z.object({ groupBy: z.enum(["day", "agent", "model"]).default("day"), from: isoDate.optional(), to: isoDate.optional() });
const resumeBody = z.object({ unsafe: z.enum(["retry", "skip"]).optional() });
const forkBody = z.object({
  atSeq: z.number().int().min(1).optional(),
  model: z.string().regex(/^[A-Za-z0-9_.-]+\/[^\s]{1,200}$/, 'use "provider/model"').optional(),
  instructions: z.string().max(20_000).optional(),
  label: z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/, "letters, digits and _ . - (max 40)").optional(),
});
const decideBody = z.object({ approved: z.boolean(), note: z.string().max(2000).optional() });
const listQuery = z.object({
  status: z.enum(["running", "completed", "failed", "paused", "waiting"]).optional(),
  agent: z.string().optional(),
  threadId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

class HttpError extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 409 | 501, message: string) {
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

  app.use("*", secureHeaders());
  app.use("*", bodyLimit({
    maxSize: opts.maxBodyBytes ?? 1024 * 1024,
    onError: (c) => c.json({ error: "payload_too_large", message: "Request body is too large" }, 413),
  }));

  app.get("/health", (c) => c.json({ ok: true }));

  // ---------- web panel (public files, no data: the page asks for an API key) ----------
  const asset = (body: string, type: string) => (c: Context) => {
    c.header("Content-Security-Policy", PANEL_CSP);
    c.header("Cache-Control", "no-cache");
    return c.body(body, 200, { "Content-Type": `${type}; charset=utf-8` });
  };
  app.get("/panel", asset(PANEL_HTML, "text/html"));
  app.get("/panel/app.css", asset(PANEL_CSS, "text/css"));
  app.get("/panel/app.js", asset(PANEL_JS, "text/javascript"));

  app.use("*", async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    const key = match ? findApiKey(opts.keys, match[1]!) : undefined;
    if (!key) {
      c.header("WWW-Authenticate", 'Bearer realm="kipora"');
      throw new HttpError(401, "Missing or invalid API key");
    }
    c.set("apiKey", key);
    await next();
  });

  const need = (scope: Scope): MiddlewareHandler<Env> => async (c, next) => {
    if (!c.get("apiKey").scopes.includes(scope)) throw new HttpError(403, `This API key lacks the "${scope}" scope`);
    await next();
  };

  const runOr404 = async (id: string) => {
    const run = await kipora.getRun(id);
    if (!run) throw new HttpError(404, `Run ${id} not found`);
    return run;
  };

  // ---------- runs ----------
  app.post("/runs", need("runs:write"), async (c) => {
    const body = await parse(c, runBody);
    const name = (body.agent ?? body.workflow)!;
    if (!kipora.agentNames().includes(name) && !kipora.workflowNames().includes(name)) throw new HttpError(404, `Agent or workflow "${name}" not found`);
    try {
      return c.json(await kipora.run(name, body.input, { threadId: body.threadId, resourceId: body.resourceId }), 201);
    } catch (err) {
      if (err instanceof z.ZodError) throw new HttpError(400, issues(err)); // workflow input schema
      throw err;
    }
  });

  app.get("/runs", need("runs:read"), async (c) => {
    if (!kipora.store.listRuns) throw new HttpError(501, "This store cannot list runs");
    const q = listQuery.safeParse(c.req.query());
    if (!q.success) throw new HttpError(400, issues(q.error));
    return c.json(await kipora.store.listRuns(q.data));
  });

  app.get("/runs/:id", need("runs:read"), async (c) => c.json(await runOr404(c.req.param("id"))));

  app.get("/runs/:id/events", need("runs:read"), async (c) => {
    await runOr404(c.req.param("id"));
    return c.json(await kipora.events(c.req.param("id")));
  });

  app.get("/runs/:id/verify", need("runs:read"), async (c) => {
    await runOr404(c.req.param("id"));
    return c.json(await kipora.verify(c.req.param("id")));
  });

  // ---------- time travel ----------
  app.get("/runs/:id/timeline", need("runs:read"), async (c) => {
    await runOr404(c.req.param("id"));
    return c.json(await kipora.timeline(c.req.param("id")));
  });

  app.post("/runs/:id/fork", need("runs:write"), async (c) => {
    await runOr404(c.req.param("id"));
    const body = await parse(c, forkBody, true);
    return c.json(await kipora.fork(c.req.param("id"), body), 201);
  });

  // A self-contained copy to archive or give to an auditor: `pnpm ledger:verify run.json`.
  app.get("/runs/:id/export", need("runs:read"), async (c) => {
    const id = c.req.param("id");
    await runOr404(id);
    c.header("Content-Disposition", `attachment; filename="${id.replace(/[^\w.-]/g, "_")}.json"`);
    return c.json(await kipora.exportRun(id));
  });

  app.post("/runs/:id/resume", need("runs:write"), async (c) => {
    await runOr404(c.req.param("id"));
    const body = await parse(c, resumeBody, true);
    return c.json(await kipora.resume(c.req.param("id"), body));
  });

  app.post("/runs/:id/signals/:name", need("runs:write"), async (c) => {
    await runOr404(c.req.param("id"));
    const body = await parse(c, signalBody, true);
    return c.json(await kipora.signal(c.req.param("id"), c.req.param("name"), body.data ?? null));
  });

  // ---------- costs ----------
  app.get("/costs", need("runs:read"), async (c) => {
    if (!kipora.store.costReport) throw new HttpError(501, "This store cannot report costs");
    const q = costQuery.safeParse(c.req.query());
    if (!q.success) throw new HttpError(400, issues(q.error));
    return c.json(await kipora.costReport(q.data));
  });

  // ---------- approvals ----------
  app.get("/approvals", need("runs:read"), async (c) => {
    if (!kipora.store.listRuns) throw new HttpError(501, "This store cannot list runs");
    return c.json(await kipora.pendingApprovals({ agent: c.req.query("agent") }));
  });

  app.post("/runs/:id/approvals/:stepKey", need("approvals:decide"), async (c) => {
    await runOr404(c.req.param("id"));
    const body = await parse(c, decideBody);
    // Who decided comes from the API key, never from the request body.
    const decision = { approved: body.approved, by: c.get("apiKey").name, ...(body.note ? { note: body.note } : {}) };
    return c.json(await kipora.decide(c.req.param("id"), c.req.param("stepKey"), decision));
  });

  // ---------- errors ----------
  app.notFound((c) => c.json({ error: "not_found", message: "Route not found" }, 404));
  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: codeFor(err.status), message: err.message }, err.status);
    if (err instanceof RunLockedError) return c.json({ error: "conflict", message: err.message }, 409);
    if (err instanceof ApprovalError || err instanceof SignalError) return c.json({ error: "conflict", message: err.message }, 409);
    if (err instanceof ForkError) return c.json({ error: "bad_request", message: err.message }, 400);
    (opts.onError ?? console.error)(err);
    return c.json({ error: "internal", message: "Internal error" }, 500);
  });

  return app;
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
  return ({ 400: "bad_request", 401: "unauthorized", 403: "forbidden", 404: "not_found", 409: "conflict", 501: "not_implemented" } as Record<number, string>)[status] ?? "error";
}
