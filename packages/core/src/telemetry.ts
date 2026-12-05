/**
 * Observability (Phase 5): metrics for Prometheus/Grafana and traces for any OpenTelemetry backend
 * (Jaeger, Grafana Tempo, Honeycomb, Datadog, Langfuse...). Both are built from the ledger events, so they cost
 * nothing extra and can never disagree with what the ledger says. No dependencies.
 *
 *   const metrics = new MetricsCollector();
 *   const traces = otlpTraces({ endpoint: "http://localhost:4318/v1/traces" });
 *   new Kipora({ ..., observers: [metrics.observe, traces.observe] });
 *   startServer({ kipora, keys, metrics });              // GET /metrics (scope metrics:read)
 *
 * Privacy: neither sends what people wrote or what the model answered. Only names, numbers and outcomes.
 */
import { createHash, randomBytes } from "node:crypto";
import type { KiporaEvent } from "@kipora/ledger";

/** Told about every ledger event of every run (in this process). Must be fast and must not throw. */
export type Observer = (event: KiporaEvent) => void;

// =====================================================================
//  Metrics (Prometheus text format)
// =====================================================================

type Labels = Record<string, string>;

const DEFAULT_BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120];

class Counter {
  readonly values = new Map<string, { labels: Labels; value: number }>();
  constructor(readonly name: string, readonly help: string) {}
  inc(labels: Labels, by = 1) {
    const k = labelKey(labels);
    const v = this.values.get(k);
    if (v) v.value += by;
    else this.values.set(k, { labels, value: by });
  }
}

class Histogram {
  readonly values = new Map<string, { labels: Labels; buckets: number[]; sum: number; count: number }>();
  constructor(readonly name: string, readonly help: string, readonly bounds = DEFAULT_BUCKETS) {}
  observe(labels: Labels, value: number) {
    const k = labelKey(labels);
    let v = this.values.get(k);
    if (!v) this.values.set(k, (v = { labels, buckets: this.bounds.map(() => 0), sum: 0, count: 0 }));
    this.bounds.forEach((b, i) => {
      if (value <= b) v!.buckets[i]!++;
    });
    v.sum += value;
    v.count++;
  }
}

function labelKey(l: Labels): string {
  return Object.keys(l).sort().map((k) => `${k}=${l[k]}`).join(",");
}

function fmtLabels(l: Labels, extra?: [string, string]): string {
  const parts = Object.entries(l).map(([k, v]) => `${k}="${escapeLabel(v)}"`);
  if (extra) parts.push(`${extra[0]}="${extra[1]}"`);
  return parts.length ? `{${parts.join(",")}}` : "";
}

function escapeLabel(v: string): string {
  return v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

/**
 * Counts what Kipora does: runs, model calls, tokens, cost, latency, tools, approvals, and (with the API) HTTP
 * requests. Labels are agent, model, tool and outcome names, never ids or text (so the number of series stays small).
 */
export class MetricsCollector {
  private readonly started = Date.now();
  private readonly runAgent = new Map<string, string>();
  readonly runsStarted = new Counter("kipora_runs_started_total", "Runs started, by agent or workflow");
  readonly runsFinished = new Counter("kipora_runs_finished_total", "Runs that stopped, by agent and status (completed, failed, paused) and failure code");
  readonly modelCalls = new Counter("kipora_model_calls_total", "Model calls, by model and outcome (ok, rejected, error, timeout)");
  readonly tokens = new Counter("kipora_model_tokens_total", "Tokens, by model and direction (input, output)");
  readonly cost = new Counter("kipora_model_cost_usd_total", "Model spend in USD, by model");
  readonly modelLatency = new Histogram("kipora_model_latency_seconds", "Model call latency, by model");
  readonly escalations = new Counter("kipora_model_escalations_total", "Escalations to the next model, by reason");
  readonly toolCalls = new Counter("kipora_tool_calls_total", "Tool calls, by tool and outcome (completed, failed, blocked)");
  readonly approvals = new Counter("kipora_approvals_total", "Approvals, by tool and step (requested, granted, denied)");
  readonly httpRequests = new Counter("kipora_http_requests_total", "HTTP requests, by method, route and status");
  readonly httpLatency = new Histogram("kipora_http_request_duration_seconds", "HTTP request duration, by method and route");

  /** Pass it in KiporaOptions.observers. */
  readonly observe: Observer = (e) => {
    const p = e.payload;
    const agent = () => this.runAgent.get(e.runId) ?? "unknown";
    switch (e.type) {
      case "run.started": {
        const name = String(p.agent ?? p.workflow ?? "unknown");
        this.runAgent.set(e.runId, name);
        if (this.runAgent.size > 10_000) this.runAgent.delete(this.runAgent.keys().next().value!);
        this.runsStarted.inc({ agent: name });
        break;
      }
      case "run.completed": this.runsFinished.inc({ agent: agent(), status: "completed", code: "" }); break;
      case "run.failed": this.runsFinished.inc({ agent: agent(), status: "failed", code: String(p.code ?? "") }); break;
      case "run.paused": this.runsFinished.inc({ agent: agent(), status: "paused", code: String(p.reason ?? "") }); break;
      case "model.responded": {
        const model = String(p.model ?? "unknown");
        this.modelCalls.inc({ model, outcome: p.rejected ? "rejected" : "ok" });
        this.tokens.inc({ model, direction: "input" }, Number(p.tokensIn ?? 0));
        this.tokens.inc({ model, direction: "output" }, Number(p.tokensOut ?? 0));
        this.cost.inc({ model }, Number(p.costUsd ?? 0));
        if (typeof p.latencyMs === "number") this.modelLatency.observe({ model }, p.latencyMs / 1000);
        break;
      }
      case "model.failed":
        if (p.reason !== "invalid_output") this.modelCalls.inc({ model: String(p.model ?? "unknown"), outcome: String(p.reason ?? "error") });
        break;
      case "model.escalated": this.escalations.inc({ reason: String(p.reason ?? "") }); break;
      case "tool.completed": case "tool.failed": case "tool.blocked":
        this.toolCalls.inc({ tool: String(p.tool ?? "unknown"), outcome: e.type.slice(5) });
        break;
      case "approval.requested": case "approval.granted": case "approval.denied":
        this.approvals.inc({ tool: String(p.tool ?? ""), step: e.type.slice(9) });
        break;
    }
  };

  /** For the API: one finished HTTP request. */
  recordHttp(method: string, route: string, status: number, seconds: number): void {
    this.httpRequests.inc({ method, route, status: String(status) });
    this.httpLatency.observe({ method, route }, seconds);
  }

  /** The Prometheus text exposition format (what GET /metrics answers). */
  render(): string {
    const out: string[] = [];
    const counters = [this.runsStarted, this.runsFinished, this.modelCalls, this.tokens, this.cost, this.escalations, this.toolCalls, this.approvals, this.httpRequests];
    for (const c of counters) {
      out.push(`# HELP ${c.name} ${c.help}`, `# TYPE ${c.name} counter`);
      for (const v of c.values.values()) out.push(`${c.name}${fmtLabels(v.labels)} ${round(v.value)}`);
    }
    for (const h of [this.modelLatency, this.httpLatency]) {
      out.push(`# HELP ${h.name} ${h.help}`, `# TYPE ${h.name} histogram`);
      for (const v of h.values.values()) {
        h.bounds.forEach((b, i) => out.push(`${h.name}_bucket${fmtLabels(v.labels, ["le", String(b)])} ${v.buckets[i]}`));
        out.push(`${h.name}_bucket${fmtLabels(v.labels, ["le", "+Inf"])} ${v.count}`);
        out.push(`${h.name}_sum${fmtLabels(v.labels)} ${round(v.sum)}`, `${h.name}_count${fmtLabels(v.labels)} ${v.count}`);
      }
    }
    const mem = process.memoryUsage();
    out.push(
      "# HELP kipora_process_uptime_seconds Seconds since this process started collecting", "# TYPE kipora_process_uptime_seconds gauge",
      `kipora_process_uptime_seconds ${Math.round((Date.now() - this.started) / 1000)}`,
      "# HELP kipora_process_memory_bytes Memory of this process (rss, heap_used)", "# TYPE kipora_process_memory_bytes gauge",
      `kipora_process_memory_bytes{kind="rss"} ${mem.rss}`, `kipora_process_memory_bytes{kind="heap_used"} ${mem.heapUsed}`,
    );
    return out.join("\n") + "\n";
  }
}

const round = (n: number) => Math.round(n * 1e9) / 1e9;

// =====================================================================
//  Traces (OpenTelemetry, OTLP/HTTP JSON)
// =====================================================================

export interface OtlpTracesOptions {
  /** OTLP/HTTP traces endpoint, for example "http://localhost:4318/v1/traces" (Jaeger, Tempo, an OTel Collector...). */
  endpoint: string;
  /** Extra headers (for example the backend's API key: { authorization: "Bearer ..." }). */
  headers?: Record<string, string>;
  /** service.name of the traces. Default "kipora". */
  serviceName?: string;
  /** Send finished spans every flushMs. Default 5000. */
  flushMs?: number;
  /** Spans per request. Default 512. */
  maxBatch?: number;
  /** Sending failed (the backend is down): the spans are dropped, never retried forever. Default: console.warn. */
  onError?: (err: unknown) => void;
}

interface Span {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  start: string;
  end?: string;
  attributes: Record<string, string | number | boolean>;
  status?: { code: number; message?: string };
}

/**
 * Each run is a trace: a root span for the run, a child span for every model call and every tool call. Child runs of
 * a workflow join their parent's trace. The trace id is derived from the run id, so you can find a run's trace from
 * the run id (and the other way round: every span has kipora.run_id).
 */
export function otlpTraces(opts: OtlpTracesOptions): { observe: Observer; flush(): Promise<void>; shutdown(): Promise<void> } {
  const queue: Span[] = [];
  const runs = new Map<string, { traceId: string; root: Span; open: Map<string, Span>; cost: number }>();
  const max = opts.maxBatch ?? 512;
  let sending: Promise<void> = Promise.resolve();

  const finish = (s: Span, at: string, status?: Span["status"]) => {
    s.end = at;
    if (status) s.status = status;
    if (queue.length < 10_000) queue.push(s);
    if (queue.length >= max) void flush();
  };

  const observe: Observer = (e) => {
    const p = e.payload;
    let run = runs.get(e.runId);
    if (e.type === "run.started" || e.type === "run.resumed" || !run) {
      const parentRun = p.parent && typeof p.parent === "object" ? runs.get(String((p.parent as { runId?: unknown }).runId)) : undefined;
      const traceId = run?.traceId ?? parentRun?.traceId ?? traceIdOf(e.runId);
      const name = String(p.agent ?? p.workflow ?? run?.root.attributes["gen_ai.agent.name"] ?? "run");
      const root: Span = {
        traceId, spanId: spanId(), ...(parentRun ? { parentSpanId: parentRun.root.spanId } : {}),
        name: `invoke_agent ${name}`, kind: 1, start: e.at,
        attributes: {
          "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": name, "kipora.run_id": e.runId,
          ...(p.tenantId ? { "kipora.tenant_id": String(p.tenantId) } : {}),
          ...(e.type === "run.resumed" ? { "kipora.resumed": true } : {}),
        },
      };
      run = { traceId, root, open: new Map(), cost: 0 };
      runs.set(e.runId, run);
      if (runs.size > 10_000) runs.delete(runs.keys().next().value!);
      if (e.type === "run.started" || e.type === "run.resumed") return;
    }
    const child = (name: string, kind: number, attributes: Span["attributes"]): Span =>
      ({ traceId: run!.traceId, spanId: spanId(), parentSpanId: run!.root.spanId, name, kind, start: e.at, attributes: { "kipora.run_id": e.runId, ...attributes } });
    const step = String(p.stepKey ?? "");
    switch (e.type) {
      case "model.requested": {
        const [system, ...rest] = String(p.model ?? "").split("/");
        run.open.set(`model:${step}`, child(`chat ${rest.join("/")}`, 3, {
          "gen_ai.operation.name": "chat", "gen_ai.system": system ?? "", "gen_ai.request.model": rest.join("/"), "kipora.step_key": step, "kipora.tier": Number(p.tier ?? 0),
        }));
        break;
      }
      case "model.responded": case "model.failed": {
        const s = run.open.get(`model:${step}`);
        if (!s) break;
        run.open.delete(`model:${step}`);
        if (e.type === "model.responded") {
          Object.assign(s.attributes, {
            "gen_ai.usage.input_tokens": Number(p.tokensIn ?? 0), "gen_ai.usage.output_tokens": Number(p.tokensOut ?? 0), "kipora.cost_usd": Number(p.costUsd ?? 0),
          });
          run.cost += Number(p.costUsd ?? 0);
          finish(s, e.at, p.rejected ? { code: 2, message: "invalid output" } : { code: 1 });
        } else finish(s, e.at, { code: 2, message: String(p.reason ?? "error") });
        break;
      }
      case "tool.called":
        run.open.set(`tool:${step}`, child(`execute_tool ${p.tool}`, 1, {
          "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": String(p.tool ?? ""), "kipora.tool.effect": String(p.effect ?? ""), "kipora.step_key": step,
        }));
        break;
      case "tool.completed": case "tool.failed": {
        const s = run.open.get(`tool:${step}`);
        if (!s) break;
        run.open.delete(`tool:${step}`);
        finish(s, e.at, e.type === "tool.completed" ? { code: 1 } : { code: 2, message: "tool failed" });
        break;
      }
      case "run.completed": case "run.failed": case "run.paused": {
        // A step left open (a crash in the middle) ends with the run.
        for (const s of run.open.values()) finish(s, e.at, { code: 2, message: "interrupted" });
        run.open.clear();
        Object.assign(run.root.attributes, { "kipora.status": e.type.slice(4), "kipora.cost_usd": round(run.cost), ...(p.code ? { "kipora.failure_code": String(p.code) } : {}) });
        finish(run.root, e.at, e.type === "run.failed" ? { code: 2, message: String(p.code ?? "failed") } : { code: 1 });
        // A paused run that is resumed later starts a new root span in the same trace.
        run.root = { ...run.root, spanId: spanId(), start: e.at, attributes: { ...run.root.attributes } };
        run.cost = 0;
        break;
      }
    }
  };

  async function flush(): Promise<void> {
    sending = sending.then(async () => {
      while (queue.length) {
        const batch = queue.splice(0, max);
        try {
          const res = await fetch(opts.endpoint, {
            method: "POST", headers: { "content-type": "application/json", ...opts.headers }, body: JSON.stringify(toOtlp(batch, opts.serviceName ?? "kipora")),
            signal: AbortSignal.timeout(10_000),
          });
          if (!res.ok) throw new Error(`OTLP endpoint answered ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
        } catch (err) {
          (opts.onError ?? ((e) => console.warn(`Kipora traces not sent: ${e instanceof Error ? e.message : e}`)))(err);
        }
      }
    });
    return sending;
  }

  const timer = setInterval(() => void flush(), opts.flushMs ?? 5000);
  timer.unref();
  return {
    observe,
    flush,
    async shutdown() {
      clearInterval(timer);
      await flush();
    },
  };
}

function traceIdOf(runId: string): string {
  return createHash("sha256").update(runId).digest("hex").slice(0, 32);
}

function spanId(): string {
  return randomBytes(8).toString("hex");
}

const nanos = (iso: string) => (BigInt(Date.parse(iso)) * 1_000_000n).toString();

function toOtlp(spans: Span[], serviceName: string) {
  const attr = (k: string, v: string | number | boolean) => ({
    key: k,
    value: typeof v === "boolean" ? { boolValue: v } : typeof v === "number" ? (Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v }) : { stringValue: v },
  });
  return {
    resourceSpans: [{
      resource: { attributes: [attr("service.name", serviceName), attr("telemetry.sdk.name", "kipora")] },
      scopeSpans: [{
        scope: { name: "kipora" },
        spans: spans.map((s) => ({
          traceId: s.traceId, spanId: s.spanId, ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
          name: s.name, kind: s.kind, startTimeUnixNano: nanos(s.start), endTimeUnixNano: nanos(s.end ?? s.start),
          attributes: Object.entries(s.attributes).map(([k, v]) => attr(k, v)),
          ...(s.status ? { status: s.status } : {}),
        })),
      }],
    }],
  };
}
