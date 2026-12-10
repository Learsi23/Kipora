/** HTTP API tests through app.request(): no port is opened. */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MemoryStore } from "@kipora/ledger";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { Kipora, agent, tool, workflow } from "@kipora/core";
import { createApi, findApiKey, generateApiKey, parseApiKeys } from "../src/index.ts";

const admin = generateApiKey("admin");
const reader = generateApiKey("dashboard", ["runs:read"]);
const ana = generateApiKey("ana", ["runs:read", "approvals:decide"]);

function setup(script: Parameters<typeof mockProvider>[0]["script"]) {
  const pagos: number[] = [];
  const reembolsar = tool({
    name: "reembolsar",
    description: "Devuelve dinero",
    input: z.object({ monto: z.number() }),
    effect: "unsafe",
    policy: { approval: true },
    run: ({ monto }) => void pagos.push(monto),
  });
  const kipora = new Kipora({
    store: new MemoryStore(),
    providers: [mockProvider({ id: "m", script })],
    agents: [agent({ name: "soporte", instructions: "", tools: [reembolsar], model: router({ tiers: ["m/x"] }) })],
    workflows: [workflow({
      name: "confirmar",
      input: z.object({ pedido: z.string() }),
      run: async (ctx, input) => ({ pedido: input.pedido, respuesta: await ctx.waitForSignal("respuesta") }),
    })],
  });
  const app = createApi({ kipora, keys: [admin.entry, reader.entry, ana.entry], onError: () => {} });
  const call = async (method: string, path: string, key?: string, body?: unknown) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (key) headers.authorization = `Bearer ${key}`;
    const res = await app.request(path, { method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
    return { status: res.status, body: await res.json() as any, headers: res.headers };
  };
  return { call, pagos, kipora };
}

describe("HTTP API: auth", () => {
  it("/health is public; everything else needs a valid Bearer key", async () => {
    const { call } = setup([]);
    expect((await call("GET", "/health")).status).toBe(200);
    expect((await call("GET", "/runs")).status).toBe(401);
    const bad = await call("GET", "/runs", "kip_not-a-real-key");
    expect(bad).toMatchObject({ status: 401, body: { error: "unauthorized" } });
    expect((await call("GET", "/runs", admin.key)).status).toBe(200);
  });

  it("scopes are enforced (403)", async () => {
    const { call } = setup([say("hola")]);
    const r = await call("POST", "/runs", reader.key, { agent: "soporte", input: "hola" });
    expect(r).toMatchObject({ status: 403, body: { error: "forbidden" } });
    expect(r.body.message).toMatch(/runs:write/);
  });

  it("operator context needs runs:context (a website key may not rewrite the agent's instructions)", async () => {
    const web = generateApiKey("web", ["runs:write"]);
    const chat = generateApiKey("chat", ["runs:write", "runs:context"]);
    const kipora = setup([say("hola"), say("hola")]).kipora;
    const app = createApi({ kipora, keys: [web.entry, chat.entry], onError: () => {} });
    const post = (key: string) => app.request("/runs", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ agent: "soporte", input: "hola", context: "Habla de tú." }),
    });
    const refused = await post(web.key);
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as any).message).toMatch(/runs:context/);
    expect((await post(chat.key)).status).toBe(201);
  });

  it("sends security headers", async () => {
    const { call } = setup([]);
    const r = await call("GET", "/health");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
  });
});

describe("HTTP API: runs and approvals", () => {
  it("full flow: run → paused → pending approval → decide (by = key name) → completed", async () => {
    const { call, pagos } = setup([callTool("reembolsar", { monto: 30 }), say("Reembolso hecho")]);

    const started = await call("POST", "/runs", admin.key, { agent: "soporte", input: "devuélveme 30" });
    expect(started.status).toBe(201);
    expect(started.body).toMatchObject({ status: "paused", pause: { reason: "approval_required", stepKey: "tool:0:0" } });
    const id = started.body.id as string;

    const pending = await call("GET", "/approvals", reader.key);
    expect(pending.body).toEqual([expect.objectContaining({ runId: id, tool: "reembolsar", args: { monto: 30 } })]);

    const decided = await call("POST", `/runs/${id}/approvals/${encodeURIComponent("tool:0:0")}`, ana.key, { approved: true, note: "ok, cliente VIP" });
    expect(decided).toMatchObject({ status: 200, body: { status: "completed", output: "Reembolso hecho" } });
    expect(pagos).toEqual([30]);

    const events = await call("GET", `/runs/${id}/events`, reader.key);
    expect(events.body.find((e: any) => e.type === "approval.granted").payload).toEqual({ stepKey: "tool:0:0", by: "ana", note: "ok, cliente VIP" });
    expect((await call("GET", `/runs/${id}/verify`, reader.key)).body).toMatchObject({ ok: true });
    expect((await call("GET", "/runs?status=completed", reader.key)).body.map((r: any) => r.id)).toEqual([id]);
  });

  it("a back office can decide on behalf of one of its users: the key stays accountable", async () => {
    const { call } = setup([callTool("reembolsar", { monto: 30 }), say("ok")]);
    const { body } = await call("POST", "/runs", admin.key, { agent: "soporte", input: "x" });
    const decided = await call("POST", `/runs/${body.id}/approvals/tool:0:0`, ana.key, { approved: true, onBehalfOf: "lena@shop.se" });
    expect(decided.status).toBe(200);
    const events = await call("GET", `/runs/${body.id}/events`, admin.key);
    expect(events.body.find((e: any) => e.type === "approval.granted").payload.by).toBe("ana (for lena@shop.se)");
  });

  it("deciding twice is a 409; the `by` field in the body is ignored", async () => {
    const { call, kipora } = setup([callTool("reembolsar", { monto: 30 }), say("ok")]);
    const { body } = await call("POST", "/runs", admin.key, { agent: "soporte", input: "x" });
    const path = `/runs/${body.id}/approvals/tool:0:0`;
    expect((await call("POST", path, ana.key, { approved: false, by: "someone-else" })).status).toBe(200);
    expect((await call("POST", path, ana.key, { approved: true })).status).toBe(409);
    const denied = (await kipora.events(body.id)).find((e) => e.type === "approval.denied");
    expect(denied?.payload.by).toBe("ana");
  });

  it("validation and not-found errors are clear JSON", async () => {
    const { call } = setup([]);
    expect(await call("POST", "/runs", admin.key, "{not json")).toMatchObject({ status: 400, body: { error: "bad_request" } });
    expect((await call("POST", "/runs", admin.key, { agent: "soporte" })).body.message).toMatch(/input/);
    expect((await call("POST", "/runs", admin.key, { agent: "nadie", input: "x" })).status).toBe(404);
    expect((await call("GET", "/runs/run_nope", admin.key)).status).toBe(404);
    expect((await call("POST", "/runs/run_nope/approvals/tool:0:0", admin.key, { approved: true })).status).toBe(404);
    expect((await call("GET", "/runs?limit=9999", admin.key)).status).toBe(400);
    expect((await call("GET", "/nothing-here", admin.key)).status).toBe(404);
  });
});

describe("API keys", () => {
  it("only the hash is stored, and the key matches it", () => {
    const k = generateApiKey("x");
    expect(k.key).toMatch(/^kip_[A-Za-z0-9_-]{43}$/);
    expect(k.entry.hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(JSON.stringify(k.entry)).not.toContain(k.key);
    expect(findApiKey([k.entry], k.key)?.name).toBe("x");
    expect(findApiKey([k.entry], k.key + "x")).toBeUndefined();
  });

  it("parseApiKeys validates the configuration", () => {
    expect(parseApiKeys(JSON.stringify([admin.entry]))).toEqual([admin.entry]);
    expect(() => parseApiKeys("")).toThrow(/No API keys/);
    expect(() => parseApiKeys("[{")).toThrow(/not valid JSON/);
    expect(() => parseApiKeys(JSON.stringify([{ ...admin.entry, scopes: ["root"] }]))).toThrow(/scopes/);
    expect(() => parseApiKeys(JSON.stringify([admin.entry, admin.entry]))).toThrow(/duplicate/);
  });
});

describe("HTTP API: workflows, costs and panel", () => {
  it("starts a workflow, delivers a signal, and refuses a second one (409)", async () => {
    const { call } = setup([]);
    expect((await call("POST", "/runs", admin.key, { workflow: "confirmar", input: { pedido: 1 } })).status).toBe(400);
    const started = await call("POST", "/runs", admin.key, { agent: "confirmar", input: { pedido: "1234" } });
    expect(started).toMatchObject({ status: 201, body: { status: "waiting", wait: { reason: "signal", name: "respuesta" } } });
    const path = `/runs/${started.body.id}/signals/respuesta`;
    expect((await call("POST", path, reader.key, { data: "sí" })).status).toBe(403);
    expect(await call("POST", path, admin.key, { data: "sí" })).toMatchObject({
      status: 200, body: { status: "completed", output: { pedido: "1234", respuesta: "sí" } },
    });
    expect((await call("POST", path, admin.key, { data: "otra" })).status).toBe(409);
    expect((await call("GET", "/runs?status=waiting", reader.key)).body).toEqual([]);
  });

  it("runs in a thread see the previous turns; GET /runs filters by threadId", async () => {
    const { call } = setup([say("Hola Ana"), say("Te llamas Ana")]);
    await call("POST", "/runs", admin.key, { agent: "soporte", input: "Soy Ana", threadId: "chat-9" });
    const r2 = await call("POST", "/runs", admin.key, { agent: "soporte", input: "¿Cómo me llamo?", threadId: "chat-9" });
    expect(r2.body).toMatchObject({ output: "Te llamas Ana", threadId: "chat-9" });
    expect((await call("GET", "/runs?threadId=chat-9", reader.key)).body).toHaveLength(2);
    expect((await call("POST", "/runs", admin.key, { agent: "soporte", input: "x", threadId: "con espacios" })).status).toBe(400);
  });

  it("reports costs by agent and model", async () => {
    const { call } = setup([callTool("reembolsar", { monto: 30 }), say("ok")]);
    await call("POST", "/runs", admin.key, { agent: "soporte", input: "x" });
    const byAgent = await call("GET", "/costs?groupBy=agent", reader.key);
    expect(byAgent.body).toEqual([expect.objectContaining({ key: "soporte", count: 1, tokensIn: 100 })]);
    const byModel = await call("GET", "/costs?groupBy=model&from=2000-01-01", reader.key);
    expect(byModel.body).toEqual([expect.objectContaining({ key: "m/x", count: 1, tokensIn: 100, tokensOut: 20 })]);
    expect((await call("GET", "/costs?groupBy=planeta", reader.key)).status).toBe(400);
    expect((await call("GET", "/costs")).status).toBe(401);
  });

  it("serves the panel without a key, with a strict CSP and no data inside", async () => {
    const { call } = setup([]);
    const app = createApi({ kipora: new Kipora({ agents: [], providers: [] }), keys: [admin.entry] });
    for (const path of ["/panel", "/panel/app.js", "/panel/app.css"]) {
      const res = await app.request(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-security-policy")).toMatch(/script-src 'self'/);
    }
    const html = await (await app.request("/panel")).text();
    expect(html).not.toMatch(/<script>|onclick=/); // no inline scripts
    expect((await call("GET", "/runs")).status).toBe(401); // the data still needs a key
  });
});

describe("HTTP API: time travel, fork and export", () => {
  it("serves the timeline, forks from a step and exports a verifiable bundle", async () => {
    const { call, pagos } = setup([say("hola"), say("hola otra vez")]);
    const run = await call("POST", "/runs", admin.key, { agent: "soporte", input: "hola" });
    const id = run.body.id as string;

    const t = await call("GET", `/runs/${id}/timeline`, reader.key);
    expect(t.status).toBe(200);
    expect(t.body.steps[0]).toMatchObject({ kind: "start", forkable: true, message: { role: "user", content: "hola" } });

    expect((await call("POST", `/runs/${id}/fork`, reader.key, {})).status).toBe(403);
    expect((await call("POST", `/runs/${id}/fork`, admin.key, { atSeq: 2 })).body).toMatchObject({ error: "bad_request" });
    expect((await call("POST", `/runs/${id}/fork`, admin.key, { model: "no slash" })).status).toBe(400);
    expect((await call("POST", `/runs/${id}/fork`, admin.key, { model: "zz/x" })).status).toBe(400); // unknown provider
    const f = await call("POST", `/runs/${id}/fork`, admin.key, { label: "otra", instructions: "Sé breve." });
    expect(f).toMatchObject({ status: 201, body: { status: "completed", output: "hola otra vez" } });
    expect((await call("GET", `/runs/${f.body.id}`, admin.key)).body.status).toBe("completed");

    const ex = await call("GET", `/runs/${id}/export`, reader.key);
    expect(ex.headers.get("content-disposition")).toMatch(/attachment; filename="run_/);
    expect(ex.body).toMatchObject({ format: "kipora-run/1", run: { id } });
    const v = await call("GET", `/runs/${id}/verify`, reader.key);
    expect(v.body).toMatchObject({ ok: true, signatures: { count: 0, valid: true } });
    expect(pagos).toEqual([]);
  });
});

describe("HTTP API: tenants and erasure", () => {
  const acme = generateApiKey("acme-app", undefined, { tenant: "acme" });
  const beta = generateApiKey("beta-app", undefined, { tenant: "beta" });
  const dpo = generateApiKey("dpo", ["subjects:erase"], { tenant: "acme" });

  function tenantSetup(store = new MemoryStore() as import("@kipora/ledger").Store) {
    const kipora = new Kipora({
      store, providers: [mockProvider({ id: "m", script: Array.from({ length: 20 }, () => say("hola")) })],
      agents: [agent({ name: "soporte", instructions: "", model: router({ tiers: ["m/x"] }) })],
      tenants: { quota: (t) => (t === "beta" ? { maxRunsPerDay: 1 } : undefined) },
    });
    const app = createApi({ kipora, keys: [admin.entry, acme.entry, beta.entry, dpo.entry], onError: () => {} });
    const call = async (method: string, path: string, key: string, body?: unknown) => {
      const res = await app.request(path, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, body: await res.json() as any };
    };
    return { call, kipora };
  }

  it("a tenant key creates runs in its tenant and never sees another tenant's runs", async () => {
    const { call } = tenantSetup();
    const a = await call("POST", "/runs", acme.key, { agent: "soporte", input: "hola" });
    expect(a).toMatchObject({ status: 201, body: { tenantId: "acme" } });
    expect((await call("POST", "/runs", acme.key, { agent: "soporte", input: "hola", tenantId: "beta" })).status).toBe(403);
    const b = await call("POST", "/runs", beta.key, { agent: "soporte", input: "hola" });

    expect((await call("GET", `/runs/${a.body.id}`, beta.key)).status).toBe(404);
    expect((await call("GET", `/runs/${a.body.id}/events`, beta.key)).status).toBe(404);
    expect((await call("POST", `/runs/${a.body.id}/fork`, beta.key, {})).status).toBe(404);
    expect((await call("GET", "/runs", acme.key)).body.map((r: any) => r.id)).toEqual([a.body.id]);
    expect((await call("GET", "/runs?tenantId=beta", acme.key)).status).toBe(403);
    // The platform key sees everyone and can group spend by tenant.
    expect((await call("GET", "/runs", admin.key)).body).toHaveLength(2);
    const costs = await call("GET", "/costs?groupBy=tenant", admin.key);
    expect(costs.body.map((r: any) => r.key).sort()).toEqual(["acme", "beta"]);
    expect((await call("GET", "/costs?groupBy=tenant", acme.key)).body.map((r: any) => r.key)).toEqual(["acme"]);
    void b;
  });

  it("answers 429 when a tenant reached its quota", async () => {
    const { call } = tenantSetup();
    expect((await call("POST", "/runs", beta.key, { agent: "soporte", input: "1" })).status).toBe(201);
    expect(await call("POST", "/runs", beta.key, { agent: "soporte", input: "2" })).toMatchObject({ status: 429, body: { error: "quota_exceeded" } });
  });

  it("DELETE /subjects/:id needs subjects:erase and per-person keys", async () => {
    const { MemorySubjectKeyStore, encryptedStore, generateEncryptionKey, parseEncryptionKeys } = await import("@kipora/ledger");
    // Without per-person keys: 501 with what to configure.
    expect((await tenantSetup().call("DELETE", "/subjects/cliente-42", dpo.key)).status).toBe(501);

    const store = encryptedStore(new MemoryStore(), parseEncryptionKeys(generateEncryptionKey()), { subjects: new MemorySubjectKeyStore() });
    const { call } = tenantSetup(store);
    const r = await call("POST", "/runs", acme.key, { agent: "soporte", input: "mi DNI 12345678Z", resourceId: "cliente-42" });
    expect((await call("DELETE", "/subjects/cliente-42", acme.key)).status).toBe(403); // no erase scope
    const del = await call("DELETE", "/subjects/cliente-42", dpo.key);
    expect(del).toMatchObject({ status: 200, body: { keyDeleted: true } });
    expect((await call("GET", `/runs/${r.body.id}`, acme.key)).body.output).toEqual({ _erased: true });
    expect((await call("GET", `/runs/${r.body.id}/verify`, acme.key)).body).toMatchObject({ ok: true });
    // The audit run belongs to the tenant and records who asked (the API key).
    const audit = await call("GET", `/runs/${del.body.auditRunId}/events`, acme.key);
    expect(audit.body[0]).toMatchObject({ type: "subject.erased", payload: { by: "dpo" } });
  });

  it("keys: erase is never a default scope; tenant ids are validated", () => {
    expect(generateApiKey("x").entry.scopes).not.toContain("subjects:erase");
    expect(() => generateApiKey("x", undefined, { tenant: "a b" })).toThrow();
    expect(parseApiKeys(JSON.stringify([acme.entry]))[0]!.tenant).toBe("acme");
  });
});

describe("routes hook", () => {
  it("adds public routes before the key check and private routes after it, with scopes", async () => {
    const { HttpError } = await import("../src/index.ts");
    const studio = generateApiKey("studio", ["studio"]);
    const kipora = new Kipora({ store: new MemoryStore(), providers: [mockProvider({ id: "m", script: [] })], agents: [] });
    const app = createApi({
      kipora, keys: [admin.entry, studio.entry], onError: () => {},
      routes: {
        public: (a) => { a.get("/hello", (c) => c.text("hi")); },
        private: (a, { need }) => {
          a.get("/secret", need("studio"), (c) => c.json({ who: c.get("apiKey").name }));
          a.get("/teapot", () => { throw new HttpError(409, "busy"); });
        },
      },
    });
    const get = (path: string, key?: string) => app.request(path, { headers: key ? { authorization: `Bearer ${key}` } : {} });
    expect(await (await get("/hello")).text()).toBe("hi");
    expect((await get("/secret")).status).toBe(401);
    expect((await get("/secret", admin.key)).status).toBe(403);
    expect(await (await get("/secret", studio.key)).json()).toEqual({ who: "studio" });
    expect((await get("/teapot", studio.key)).status).toBe(409);
  });

  it("unregisterAgent removes an agent", () => {
    const kipora = new Kipora({ store: new MemoryStore(), providers: [mockProvider({ id: "m", script: [] })], agents: [agent({ name: "a", instructions: "", model: router({ tiers: ["m/x"] }) })] });
    expect(kipora.unregisterAgent("a")).toBe(true);
    expect(kipora.agentNames()).toEqual([]);
  });
});
