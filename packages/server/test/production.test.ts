import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MemoryStore } from "@kipora/ledger";
import { Kipora, MetricsCollector, agent, otlpTraces, tool, workflow } from "@kipora/core";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { createApi, generateApiKey, startServer } from "../src/index.ts";

const look_up = tool({ name: "look_up_order", description: "x", input: z.object({ id: z.string() }), effect: "read", run: async () => "shipped" });
const many = (n = 20) => Array.from({ length: n }, (_, i) => (i % 2 ? say("Your order has shipped.") : callTool("look_up_order", { id: "1" })));

function setup(observers: Array<(e: any) => void> = [], store = new MemoryStore()) {
  return new Kipora({
    store, observers,
    providers: [mockProvider({ id: "m", script: many(), pricing: { default: { input: 1, output: 2 } } })],
    agents: [agent({ name: "support", instructions: "", tools: [look_up], model: router({ tiers: ["m/x"] }) })],
    workflows: [workflow({ name: "wf", run: async (ctx) => (await ctx.agent("child", "support", "hello")).output })],
  });
}
const admin = generateApiKey("admin");
const auth = (k: string) => ({ authorization: `Bearer ${k}`, "content-type": "application/json" });

describe("production: readiness, metrics, rate limits", () => {
  it("/ready checks the database and says 503 while draining", async () => {
    let draining = false;
    const app = createApi({ kipora: setup(), keys: [admin.entry], draining: () => draining });
    expect((await app.request("/ready")).status).toBe(200);
    draining = true;
    expect(await (await app.request("/ready")).json()).toEqual({ ok: false, reason: "shutting down" });
    const broken = new MemoryStore();
    broken.getRun = async () => { throw new Error("connection refused"); };
    const down = createApi({ kipora: setup([], broken), keys: [admin.entry] });
    expect((await down.request("/ready")).status).toBe(503);
    expect((await down.request("/health")).status).toBe(200); // the process itself is alive
  });

  it("behind proxies, takes the visitor's address the proxy added, not the one the visitor wrote", async () => {
    const seen: string[] = [];
    const ask = async (trustProxy: boolean | number, forwarded: string) => {
      const app = createApi({
        kipora: setup(), keys: [admin.entry], trustProxy,
        guard: { blocked: ({ ip }) => { seen.push(ip); return ip === "203.0.113.66" ? { reason: "x", until: null } : undefined; } },
      });
      return (await app.request("/ready", { headers: { "x-forwarded-for": forwarded } })).status;
    };
    expect(await ask(true, "198.51.100.9, 203.0.113.66")).toBe(403);
    expect(await ask(2, "198.51.100.9, 203.0.113.66, 10.0.0.2")).toBe(403);
    expect(await ask(false, "203.0.113.66")).toBe(200);
    expect(await ask(2, "203.0.113.66")).toBe(200); // fewer entries than proxies: it did not come through them
    expect(seen).toEqual(["203.0.113.66", "203.0.113.66", "unknown", "unknown"]);
  });

  it("/metrics: runs, model calls, tokens, cost, tools and HTTP routes, only for metrics:read", async () => {
    const metrics = new MetricsCollector();
    const kipora = setup([metrics.observe]);
    const monitor = generateApiKey("prometheus", ["metrics:read"]);
    const app = createApi({ kipora, keys: [admin.entry, monitor.entry], metrics, onError: () => {} });
    const r = await (await app.request("/runs", { method: "POST", headers: auth(admin.key), body: JSON.stringify({ agent: "support", input: "hello" }) })).json();
    await app.request(`/runs/${r.id}`, { headers: auth(admin.key) });
    expect((await app.request("/metrics", { headers: auth(admin.key) })).status).toBe(403);
    const res = await app.request("/metrics", { headers: auth(monitor.key) });
    expect(res.headers.get("content-type")).toMatch(/text\/plain; version=0.0.4/);
    const text = await res.text();
    expect(text).toContain('kipora_runs_started_total{agent="support"} 1');
    expect(text).toContain('kipora_runs_finished_total{agent="support",status="completed",code=""} 1');
    expect(text).toContain('kipora_model_calls_total{model="m/x",outcome="ok"} 2');
    expect(text).toContain('kipora_model_tokens_total{model="m/x",direction="input"} 200');
    expect(text).toContain('kipora_tool_calls_total{tool="look_up_order",outcome="completed"} 1');
    expect(text).toMatch(/kipora_model_latency_seconds_bucket\{model="m\/x",le="\+Inf"\} 2/);
    // The route pattern, never the run id.
    expect(text).toContain('kipora_http_requests_total{method="GET",route="/runs/:id",status="200"} 1');
    expect(text).not.toContain(r.id);
    expect(text).not.toContain("hello");
  });

  it("rate limit per API key (a key's own limit wins), with Retry-After", async () => {
    const slow = generateApiKey("lento");
    const app = createApi({ kipora: setup(), keys: [admin.entry, { ...slow.entry, rateLimit: "2/minute" }] });
    for (let i = 0; i < 2; i++) expect((await app.request("/agents", { headers: auth(slow.key) })).status).toBe(200);
    const blocked = await app.request("/agents", { headers: auth(slow.key) });
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({ error: "rate_limited" });
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await app.request("/agents", { headers: auth(admin.key) })).status).toBe(200); // other keys are not affected
  });

  it("orderly shutdown: /ready goes 503, the run in progress finishes, then onClose", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const kipora = new Kipora({
      providers: [mockProvider({ id: "m", script: [async () => { await gate; return say("terminado"); }] })],
      agents: [agent({ name: "lento", instructions: "", model: router({ tiers: ["m/x"] }) })],
    });
    const closed: string[] = [];
    const server = await startServer({ kipora, keys: [admin.entry], port: 0, scheduler: false, shutdown: { exit: false, timeoutMs: 5000, onClose: () => { closed.push("db"); } } });
    const base = `http://127.0.0.1:${server.kipora!.port}`;
    const inFlight = fetch(`${base}/runs`, { method: "POST", headers: auth(admin.key), body: JSON.stringify({ agent: "lento", input: "x" }) });
    await new Promise((r) => setTimeout(r, 100));
    const stopping = server.kipora!.shutdown();
    expect(closed).toEqual([]);
    release();
    const res = await inFlight;
    expect(res.status).toBe(201);
    expect((await res.json()).output).toBe("terminado");
    await stopping;
    expect(closed).toEqual(["db"]);
  });
});

describe("OpenTelemetry traces", () => {
  it("a run is a trace: root span, model and tool spans; child runs join the parent's trace; no content", async () => {
    const received: any[] = [];
    const sink = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => { received.push({ headers: req.headers, json: JSON.parse(body) }); res.end("{}"); });
    });
    await new Promise<void>((r) => sink.listen(0, "127.0.0.1", () => r()));
    const endpoint = `http://127.0.0.1:${(sink.address() as AddressInfo).port}/v1/traces`;
    const traces = otlpTraces({ endpoint, headers: { authorization: "Bearer backend-key" }, serviceName: "shop", flushMs: 60_000 });
    const kipora = setup([traces.observe]);
    const r = await kipora.run("wf", "my ID is 12345678Z");
    await traces.shutdown();
    sink.close();

    expect(received[0].headers.authorization).toBe("Bearer backend-key");
    const resource = received[0].json.resourceSpans[0];
    expect(resource.resource.attributes).toContainEqual({ key: "service.name", value: { stringValue: "shop" } });
    const spans = received.flatMap((x) => x.json.resourceSpans[0].scopeSpans[0].spans);
    const byName = (n: string) => spans.filter((s: any) => s.name === n);
    const wfRoot = byName("invoke_agent wf")[0];
    const childRoot = byName("invoke_agent support")[0];
    expect(wfRoot.traceId).toBe(createHash("sha256").update(r.id).digest("hex").slice(0, 32));
    expect(childRoot.traceId).toBe(wfRoot.traceId);
    expect(childRoot.parentSpanId).toBe(wfRoot.spanId);
    const chat = byName("chat x");
    expect(chat).toHaveLength(2);
    expect(chat[0].parentSpanId).toBe(childRoot.spanId);
    expect(chat[0].attributes).toContainEqual({ key: "gen_ai.usage.input_tokens", value: { intValue: "100" } });
    const toolSpan = byName("execute_tool look_up_order")[0];
    expect(toolSpan).toMatchObject({ parentSpanId: childRoot.spanId, status: { code: 1 } });
    expect(BigInt(toolSpan.endTimeUnixNano)).toBeGreaterThanOrEqual(BigInt(toolSpan.startTimeUnixNano));
    expect(JSON.stringify(received)).not.toContain("12345678Z");
  });

  it("a backend that is down never breaks a run", async () => {
    const errors: unknown[] = [];
    const traces = otlpTraces({ endpoint: "http://127.0.0.1:9/v1/traces", onError: (e) => errors.push(e), flushMs: 60_000 });
    const kipora = setup([traces.observe, () => { throw new Error("buggy observer"); }]);
    expect((await kipora.run("support", "hello")).status).toBe("completed");
    await traces.shutdown();
    expect(errors.length).toBeGreaterThan(0);
  });
});
