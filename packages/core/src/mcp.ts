/**
 * MCP client (Model Context Protocol): use the tools of any MCP server (GitHub, Postgres, a filesystem, Linear...)
 * as Kipora tools, with the same ledger, policies, approvals and taint as your own tools.
 *
 *   const gh = McpClient.stdio({ command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], env: { GITHUB_TOKEN } });
 *   const tools = await mcpTools(gh, { prefix: "gh", include: ["search_issues", "create_issue"] });
 *   agent({ ..., tools })
 *
 * Safe defaults, because an MCP server is third-party code:
 *  - stdio servers get a minimal environment (PATH and a few system variables), never your whole .env.
 *  - results are "untrusted" (they may carry prompt injection) unless you say otherwise.
 *  - a tool is "unsafe" (approval when the run is tainted, a human after a crash) unless the server marks it
 *    read-only or you override its effect.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { z } from "zod";
import type { Effect, Tool, ToolPolicy } from "./tool.ts";

export const MCP_PROTOCOL_VERSION = "2025-06-18";

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
}

export interface McpContent {
  type: string;
  text?: string;
  mimeType?: string;
  resource?: { uri?: string; text?: string; mimeType?: string };
}

export interface McpCallResult {
  content: McpContent[];
  isError?: boolean;
  structuredContent?: unknown;
}

export class McpError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
    this.name = "McpError";
  }
}

interface Transport {
  send(message: Record<string, unknown>): Promise<void>;
  /** For transports where the answer comes back on the same request (HTTP). */
  request?(message: Record<string, unknown>): Promise<Record<string, unknown> | undefined>;
  onMessage(handler: (m: Record<string, unknown>) => void): void;
  close(): Promise<void>;
}

/** Variables a stdio server inherits by default: enough to start, no secrets. */
const SAFE_ENV = process.platform === "win32"
  ? ["APPDATA", "HOMEDRIVE", "HOMEPATH", "LOCALAPPDATA", "PATH", "PATHEXT", "PROCESSOR_ARCHITECTURE", "SYSTEMDRIVE", "SYSTEMROOT", "TEMP", "TMP", "USERNAME", "USERPROFILE", "COMSPEC", "PROGRAMFILES"]
  : ["HOME", "LOGNAME", "PATH", "SHELL", "TERM", "USER", "LANG", "TMPDIR"];

class StdioTransport implements Transport {
  private child: ChildProcess;
  private handler: (m: Record<string, unknown>) => void = () => {};
  private stderr: string[] = [];
  private exited?: string;

  constructor(opts: { command: string; args?: string[]; env?: Record<string, string>; cwd?: string }) {
    const env: Record<string, string> = {};
    for (const k of SAFE_ENV) if (process.env[k] !== undefined) env[k] = process.env[k]!;
    Object.assign(env, opts.env);
    this.child = spawn(opts.command, opts.args ?? [], {
      env, cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
      shell: process.platform === "win32" && !/\.(exe|com)$/i.test(opts.command) && !/[\\/]/.test(opts.command), // npx.cmd on Windows
    });
    createInterface({ input: this.child.stdout! }).on("line", (line) => {
      if (!line.trim()) return;
      try {
        this.handler(JSON.parse(line));
      } catch { /* not JSON-RPC: a server writing logs to stdout, ignore */ }
    });
    this.child.stderr!.on("data", (d: Buffer) => {
      this.stderr.push(d.toString());
      if (this.stderr.length > 20) this.stderr.shift();
    });
    this.child.on("exit", (code, signal) => {
      this.exited = `MCP server exited (${signal ?? code})${this.stderr.length ? `: ${this.stderr.join("").trim().slice(-500)}` : ""}`;
      this.handler({ jsonrpc: "2.0", id: null, error: { code: -32000, message: this.exited }, _closed: true });
    });
    this.child.on("error", (err) => {
      this.exited = `Cannot start MCP server "${opts.command}": ${err.message}`;
      this.handler({ jsonrpc: "2.0", id: null, error: { code: -32000, message: this.exited }, _closed: true });
    });
  }

  async send(message: Record<string, unknown>) {
    if (this.exited) throw new McpError(this.exited);
    this.child.stdin!.write(`${JSON.stringify(message)}\n`);
  }

  onMessage(handler: (m: Record<string, unknown>) => void) {
    this.handler = handler;
  }

  async close() {
    if (this.exited) return;
    this.child.stdin!.end();
    const done = new Promise((r) => this.child.once("exit", r));
    const t = setTimeout(() => this.child.kill(), 2_000);
    await done;
    clearTimeout(t);
  }
}

class HttpTransport implements Transport {
  private session?: string;
  private handler: (m: Record<string, unknown>) => void = () => {};

  constructor(private opts: { url: string; headers?: Record<string, string>; fetch?: typeof fetch; timeoutMs?: number }) {
    const u = new URL(opts.url);
    if (u.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) {
      throw new McpError(`MCP over plain http is only allowed to localhost (got ${u.host}): use https`);
    }
  }

  async request(message: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
    const res = await (this.opts.fetch ?? fetch)(this.opts.url, {
      method: "POST",
      headers: {
        "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": MCP_PROTOCOL_VERSION,
        ...(this.session ? { "mcp-session-id": this.session } : {}), ...this.opts.headers,
      },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 60_000),
    });
    const session = res.headers.get("mcp-session-id");
    if (session) this.session = session;
    if (res.status === 202 || res.status === 204) return undefined; // notification accepted
    if (!res.ok) throw new McpError(`MCP server answered HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const type = res.headers.get("content-type") ?? "";
    const body = await res.text();
    if (!type.includes("text/event-stream")) return body.trim() ? JSON.parse(body) : undefined;
    // Server-sent events: the answer is the "data:" message with our id; the rest are notifications.
    let answer: Record<string, unknown> | undefined;
    for (const block of body.split(/\r?\n\r?\n/)) {
      const data = block.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
      if (!data) continue;
      const m = JSON.parse(data) as Record<string, unknown>;
      if (m.id !== undefined && m.id === message.id) answer = m;
      else this.handler(m);
    }
    return answer;
  }

  async send(message: Record<string, unknown>) {
    await this.request(message);
  }

  onMessage(handler: (m: Record<string, unknown>) => void) {
    this.handler = handler;
  }

  async close() {
    if (!this.session) return;
    await (this.opts.fetch ?? fetch)(this.opts.url, { method: "DELETE", headers: { "mcp-session-id": this.session, ...this.opts.headers } }).catch(() => {});
  }
}

export class McpClient {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private ready?: Promise<void>;
  /** What the server said about itself in initialize. */
  serverInfo?: { name?: string; version?: string };
  instructions?: string;

  private constructor(readonly name: string, private transport: Transport, private timeoutMs = 60_000) {
    transport.onMessage((m) => this.receive(m));
  }

  /** A server started as a local process (most MCP servers). It only gets `env` plus PATH and system variables. */
  static stdio(opts: { command: string; args?: string[]; env?: Record<string, string>; cwd?: string; name?: string; timeoutMs?: number }): McpClient {
    return new McpClient(opts.name ?? opts.command, new StdioTransport(opts), opts.timeoutMs);
  }

  /** A remote server (Streamable HTTP). Put its token in `headers` (for example `{ authorization: "Bearer ..." }`). */
  static http(opts: { url: string; headers?: Record<string, string>; name?: string; timeoutMs?: number; fetch?: typeof fetch }): McpClient {
    return new McpClient(opts.name ?? new URL(opts.url).host, new HttpTransport(opts), opts.timeoutMs);
  }

  /** The MCP handshake. Called automatically by the first request. */
  connect(): Promise<void> {
    this.ready ??= (async () => {
      const r = await this.rpc("initialize", {
        protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "kipora", version: "0.1.0" },
      }, true);
      this.serverInfo = r?.serverInfo;
      if (typeof r?.instructions === "string") this.instructions = r.instructions;
      await this.notify("notifications/initialized");
    })();
    return this.ready;
  }

  async listTools(): Promise<McpToolInfo[]> {
    await this.connect();
    const tools: McpToolInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const r = await this.rpc("tools/list", cursor ? { cursor } : {});
      tools.push(...((r?.tools ?? []) as McpToolInfo[]));
      cursor = r?.nextCursor;
      if (!cursor) break;
    }
    return tools;
  }

  async callTool(name: string, args: unknown): Promise<McpCallResult> {
    await this.connect();
    return (await this.rpc("tools/call", { name, arguments: args ?? {} })) as McpCallResult;
  }

  async close(): Promise<void> {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new McpError("MCP client closed"));
    }
    this.pending.clear();
    await this.transport.close();
  }

  private async notify(method: string, params?: unknown) {
    await this.transport.send({ jsonrpc: "2.0", method, ...(params ? { params } : {}) });
  }

  private async rpc(method: string, params: unknown, handshake = false): Promise<any> {
    if (!handshake) await this.connect();
    const id = this.nextId++;
    const message = { jsonrpc: "2.0", id, method, params };
    if (this.transport.request) {
      const r = await this.transport.request(message);
      if (!r) throw new McpError(`MCP server sent no answer to ${method}`);
      return this.unwrap(r, method);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new McpError(`MCP ${method} timed out after ${this.timeoutMs} ms`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve: (m) => { try { resolve(this.unwrap(m, method)); } catch (e) { reject(e); } }, reject, timer });
      this.transport.send(message).catch((err) => {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      });
    });
  }

  private unwrap(m: Record<string, any>, method: string) {
    if (m.error) throw new McpError(`MCP ${method}: ${m.error.message ?? "error"}`, m.error.code);
    return m.result;
  }

  private receive(m: Record<string, any>) {
    if (m._closed) {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new McpError(m.error.message));
      }
      this.pending.clear();
      return;
    }
    if (typeof m.id === "number" && ("result" in m || "error" in m)) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      p.resolve(m);
      return;
    }
    // A request from the server (ping, sampling, roots...): answer ping, refuse the rest. Notifications are ignored.
    if (m.id !== undefined && typeof m.method === "string") {
      const reply = m.method === "ping" ? { jsonrpc: "2.0", id: m.id, result: {} }
        : { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `Kipora does not support ${m.method}` } };
      this.transport.send(reply).catch(() => {});
    }
  }
}

export interface McpToolsOptions {
  /** Prefix for the tool names ("gh" → "gh_create_issue"), so two servers cannot collide. Default: none. */
  prefix?: string;
  /** Only these tools (names as the server gives them). Recommended: give the agent only what it needs. */
  include?: string[];
  exclude?: string[];
  /** Override the effect per tool. Default: "read" if the server marks it readOnlyHint, otherwise "unsafe". */
  effects?: Record<string, Effect>;
  /** Default "untrusted": results come from a third party and may carry instructions aimed at the model. */
  trust?: "trusted" | "untrusted";
  /** Policies per tool (approval, maxPerRun, rateLimit...). */
  policies?: Record<string, ToolPolicy<Record<string, unknown>>>;
  /** Longest result given to the model, in characters. Default 20 000. */
  maxResultChars?: number;
}

const NAME = /[^a-zA-Z0-9_-]/g;

/** Turns the tools of an MCP server into Kipora tools. */
export async function mcpTools(client: McpClient, opts: McpToolsOptions = {}): Promise<Tool<Record<string, unknown>, string>[]> {
  const list = await client.listTools();
  const known = new Set(list.map((t) => t.name));
  for (const n of [...(opts.include ?? []), ...Object.keys(opts.effects ?? {}), ...Object.keys(opts.policies ?? {})]) {
    if (!known.has(n)) throw new McpError(`MCP server "${client.name}" has no tool "${n}" (it has: ${[...known].join(", ")})`);
  }
  const max = opts.maxResultChars ?? 20_000;
  return list
    .filter((t) => (!opts.include || opts.include.includes(t.name)) && !opts.exclude?.includes(t.name))
    .map((t): Tool<Record<string, unknown>, string> => {
      const name = `${opts.prefix ? `${opts.prefix}_` : ""}${t.name}`.replace(NAME, "_").slice(0, 64);
      const schema = { type: "object", ...(t.inputSchema ?? {}) } as Record<string, unknown>;
      let input: z.ZodType<Record<string, unknown>>;
      try {
        input = z.fromJSONSchema(schema) as z.ZodType<Record<string, unknown>>;
      } catch {
        input = z.record(z.string(), z.unknown()); // a schema Zod cannot read: the server will validate
      }
      const a = t.annotations ?? {};
      const effect: Effect = opts.effects?.[t.name] ?? (a.readOnlyHint ? "read" : a.idempotentHint && !a.destructiveHint ? "idempotent" : "unsafe");
      return {
        name, effect,
        description: (t.description ?? a.title ?? t.name).slice(0, 1_000),
        input, jsonSchema: schema,
        trust: opts.trust ?? "untrusted",
        ...(opts.policies?.[t.name] ? { policy: opts.policies[t.name] } : {}),
        run: async (args) => {
          const r = await client.callTool(t.name, args);
          const text = contentText(r);
          if (r.isError) throw new Error(text || "the MCP tool reported an error");
          return text.length > max ? `${text.slice(0, max)}\n… (cut: ${text.length - max} more characters)` : text;
        },
      };
    });
}

function contentText(r: McpCallResult): string {
  const parts = (r.content ?? []).map((c) => {
    if (c.type === "text") return c.text ?? "";
    if (c.type === "resource") return c.resource?.text ?? `[resource ${c.resource?.uri ?? ""}]`;
    if (c.type === "resource_link") return `[resource ${(c as { uri?: string }).uri ?? ""}]`;
    return `[${c.type}${c.mimeType ? ` ${c.mimeType}` : ""}]`;
  });
  if (!parts.length && r.structuredContent !== undefined) return JSON.stringify(r.structuredContent);
  return parts.join("\n");
}
