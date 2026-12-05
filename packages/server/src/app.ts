import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import { ApprovalError, RunLockedError, type Kipora } from "@kipora/core";
import { findApiKey, type ApiKey, type Scope } from "./auth.ts";

export interface ApiOptions {
  kipora: Kipora;
  keys: ApiKey[];
  /** Maximum request body size in bytes. Default 1 MB. */
  maxBodyBytes?: number;
  /** Where unexpected errors are reported. Default: console.error. */
  onError?: (err: unknown) => void;
}

type Env = { Variables: { apiKey: ApiKey } };

const runBody = z.object({ agent: z.string().min(1), input: z.unknown() }).refine((b) => b.input !== undefined, { message: "input is required", path: ["input"] });
const resumeBody = z.object({ unsafe: z.enum(["retry", "skip"]).optional() });
const decideBody = z.object({ approved: z.boolean(), note: z.string().max(2000).optional() });
const listQuery = z.object({
  status: z.enum(["running", "completed", "failed", "paused"]).optional(),
  agent: z.string().optional(),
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
    if (!kipora.agentNames().includes(body.agent)) throw new HttpError(404, `Agent "${body.agent}" not found`);
    return c.json(await kipora.run(body.agent, body.input), 201);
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

  app.post("/runs/:id/resume", need("runs:write"), async (c) => {
    await runOr404(c.req.param("id"));
    const body = await parse(c, resumeBody, true);
    return c.json(await kipora.resume(c.req.param("id"), body));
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
    if (err instanceof ApprovalError) return c.json({ error: "conflict", message: err.message }, 409);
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
