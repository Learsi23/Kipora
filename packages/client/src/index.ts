/**
 * Client for Kipora's HTTP API. No dependencies: works in Node 18+, browsers, Deno and Bun (it only needs fetch).
 *
 *   const kipora = new KiporaClient({ baseUrl: "https://kipora.example.com", apiKey: process.env.KIPORA_API_KEY! });
 *   const r = await kipora.run("soporte", "¿Dónde está mi pedido 1234?", { resourceId: "cliente-42" });
 *
 *   // The answer as it is written:
 *   const final = await kipora.runStreaming("soporte", "Hola", { onText: (t) => process.stdout.write(t) });
 *
 * Never put a normal API key in a web page: in browsers use the chat widget (a public widget key) or your own backend.
 */

export type RunStatus = "running" | "completed" | "failed" | "paused" | "waiting";

export interface RunResult {
  id: string;
  status: RunStatus;
  output: unknown;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  error?: string;
  pause?: { reason: string; tool: string; stepKey: string; args?: unknown; taintedBy?: string };
  wait?: unknown;
  threadId?: string;
  tenantId?: string;
}

export interface RunOptions {
  threadId?: string;
  resourceId?: string;
  /** Only with a platform key; a tenant key always uses its own tenant. */
  tenantId?: string;
  /** Instructions for this run only (a chatbot's tone and rules). The key needs the runs:context scope. */
  context?: string;
}

/** What /runs/stream sends while the run works. */
export type StreamMessage =
  | { event: "text"; data: { runId: string; stepKey: string; delta: string } }
  | { event: "event"; data: { runId: string; seq: number; event: string; at: string; data: Record<string, unknown> } }
  | { event: "done"; data: RunResult }
  | { event: "error"; data: { error: string; message: string } };

export interface StreamingOptions extends RunOptions {
  /** Each piece of the answer as the model writes it. A retried model call starts again: see stepKey. */
  onText?: (delta: string, stepKey: string) => void;
  /** Each ledger event (tool called, approval requested...). */
  onEvent?: (event: { seq: number; event: string; data: Record<string, unknown> }) => void;
  signal?: AbortSignal;
}

export interface ApprovalRequest {
  runId: string;
  agent: string;
  stepKey: string;
  tool: string;
  args: unknown;
  requestedAt: string;
  taintedBy?: string;
}

export interface CostRow {
  key: string;
  costUsd: number;
  count: number;
  tokensIn: number;
  tokensOut: number;
}

/** An error answered by the API: status 400-599, a code ("not_found", "quota_exceeded"...) and a message. */
export class KiporaApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "KiporaApiError";
  }
}

export interface KiporaClientOptions {
  /** "http://127.0.0.1:4320" or your HTTPS address. */
  baseUrl: string;
  apiKey: string;
  /** Another fetch (for tests, proxies...). Default: the global one. */
  fetch?: typeof fetch;
  /** Per request, except streams. Default 300 000 ms (an agent can take minutes). */
  timeoutMs?: number;
}

export class KiporaClient {
  private readonly base: string;
  private readonly doFetch: typeof fetch;

  constructor(private readonly opts: KiporaClientOptions) {
    if (!/^https?:\/\//.test(opts.baseUrl)) throw new Error('baseUrl must start with "http://" or "https://"');
    if (!opts.apiKey) throw new Error("apiKey is required");
    this.base = opts.baseUrl.replace(/\/+$/, "");
    this.doFetch = opts.fetch ?? ((...a) => fetch(...a));
  }

  // ---------- runs ----------
  run(agent: string, input: unknown, opts: RunOptions = {}): Promise<RunResult> {
    return this.request("POST", "/runs", { agent, input, ...opts });
  }

  /** Runs and yields what happens as it happens; the last message is "done" (or "error"). */
  async *stream(agent: string, input: unknown, opts: RunOptions & { signal?: AbortSignal } = {}): AsyncGenerator<StreamMessage> {
    const { signal, ...rest } = opts;
    const res = await this.doFetch(this.base + "/runs/stream", {
      method: "POST", headers: this.headers(), body: JSON.stringify({ agent, input, ...rest }), ...(signal ? { signal } : {}),
    });
    if (!res.ok || !res.body) throw await toError(res);
    for await (const m of readSse(res.body)) yield { event: m.event, data: JSON.parse(m.data) } as StreamMessage;
  }

  /** Like run(), but calls onText / onEvent while it works. Resolves with the final result. */
  async runStreaming(agent: string, input: unknown, opts: StreamingOptions = {}): Promise<RunResult> {
    const { onText, onEvent, ...rest } = opts;
    for await (const m of this.stream(agent, input, rest)) {
      if (m.event === "text") onText?.(m.data.delta, m.data.stepKey);
      else if (m.event === "event") onEvent?.(m.data);
      else if (m.event === "done") return m.data;
      else if (m.event === "error") throw new KiporaApiError(m.data.error === "quota_exceeded" ? 429 : 500, m.data.error, m.data.message);
    }
    throw new KiporaApiError(502, "stream_cut", "The stream ended before the run finished (the run goes on: check getRun later)");
  }

  getRun(id: string): Promise<RunResult> {
    return this.request("GET", `/runs/${encodeURIComponent(id)}`);
  }

  listRuns(filter: { status?: RunStatus; agent?: string; threadId?: string; tenantId?: string; limit?: number } = {}): Promise<Array<Record<string, unknown>>> {
    return this.request("GET", "/runs" + query(filter));
  }

  events(id: string): Promise<Array<Record<string, unknown>>> {
    return this.request("GET", `/runs/${encodeURIComponent(id)}/events`);
  }

  verify(id: string): Promise<{ ok: boolean; events: number; brokenAt?: number; reason?: string; erased?: number; signatures?: unknown }> {
    return this.request("GET", `/runs/${encodeURIComponent(id)}/verify`);
  }

  timeline(id: string): Promise<{ steps: Array<Record<string, unknown>> }> {
    return this.request("GET", `/runs/${encodeURIComponent(id)}/timeline`);
  }

  exportRun(id: string): Promise<Record<string, unknown>> {
    return this.request("GET", `/runs/${encodeURIComponent(id)}/export`);
  }

  resume(id: string, opts: { unsafe?: "retry" | "skip" } = {}): Promise<RunResult> {
    return this.request("POST", `/runs/${encodeURIComponent(id)}/resume`, opts);
  }

  fork(id: string, opts: { atSeq?: number; model?: string; instructions?: string; label?: string } = {}): Promise<RunResult> {
    return this.request("POST", `/runs/${encodeURIComponent(id)}/fork`, opts);
  }

  signal(id: string, name: string, data?: unknown): Promise<RunResult> {
    return this.request("POST", `/runs/${encodeURIComponent(id)}/signals/${encodeURIComponent(name)}`, { data });
  }

  // ---------- approvals, costs, agents, GDPR ----------
  approvals(filter: { agent?: string; tenantId?: string } = {}): Promise<ApprovalRequest[]> {
    return this.request("GET", "/approvals" + query(filter));
  }

  decide(runId: string, stepKey: string, decision: { approved: boolean; note?: string; onBehalfOf?: string }): Promise<RunResult> {
    return this.request("POST", `/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(stepKey)}`, decision);
  }

  costs(q: { groupBy?: "day" | "agent" | "model" | "tenant"; from?: string; to?: string; tenantId?: string } = {}): Promise<CostRow[]> {
    return this.request("GET", "/costs" + query(q));
  }

  agents(): Promise<{ agents: string[]; workflows: string[] }> {
    return this.request("GET", "/agents");
  }

  /** GDPR right to erasure (key with scope subjects:erase). Irreversible. */
  eraseSubject(resourceId: string, opts: { tenantId?: string } = {}): Promise<{ ref: string; keyDeleted: boolean; knowledgeBases: Array<{ name: string; removed: number }>; auditRunId: string }> {
    return this.request("DELETE", `/subjects/${encodeURIComponent(resourceId)}` + query(opts));
  }

  // ---------- plumbing ----------
  private headers(): Record<string, string> {
    return { authorization: `Bearer ${this.opts.apiKey}`, "content-type": "application/json" };
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.doFetch(this.base + path, {
      method, headers: this.headers(), ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 300_000),
    });
    if (!res.ok) throw await toError(res);
    return (await res.json()) as T;
  }
}

async function toError(res: Response): Promise<KiporaApiError> {
  const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  return new KiporaApiError(res.status, body.error ?? "error", body.message ?? `HTTP ${res.status}`);
}

function query(q: Record<string, unknown>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

const NL = String.fromCharCode(10);

/** Parses a Server-Sent Events body into { event, data } messages. */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const parse = (block: string) => {
    let event = "message";
    const data: string[] = [];
    for (const line of block.split(NL)) {
      if (line.startsWith(":")) continue;
      const i = line.indexOf(":");
      const field = i === -1 ? line : line.slice(0, i);
      const value = i === -1 ? "" : line.slice(i + 1).replace(/^ /, "");
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
    }
    return data.length ? { event, data: data.join(NL) } : undefined;
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    buffer = buffer.split(String.fromCharCode(13)).join("");
    let end: number;
    while ((end = buffer.indexOf(NL + NL)) !== -1) {
      const msg = parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 2);
      if (msg) yield msg;
    }
  }
  const last = parse(buffer + decoder.decode());
  if (last) yield last;
}

export { KiporaWidgetChat, type WidgetChatOptions, type WidgetReply } from "./widget-chat.ts";
export { verifyWebhook, readWebhook, type KiporaWebhookEvent } from "./webhooks.ts";
