/**
 * Code sandbox: lets an agent run JavaScript it wrote (calculations, parsing, transforming data) without giving it
 * your machine. Each call is a NEW process that dies at the end; nothing is shared between calls.
 *
 * "process" runtime (default, no dependencies), layers:
 *  1. Node's permission model (--permission): no files, no child processes, no workers, no native addons.
 *  2. --disallow-code-generation-from-strings: no eval/new Function anywhere, which closes the classic vm escapes.
 *  3. The code runs in a vm context with only the JavaScript built-ins: no require, no process, no fetch.
 *  4. Network: the runner blocks net/http/dns/... modules and removes fetch/WebSocket before running the code
 *     (Node 24's permission model does not cover the network).
 *  5. Limits: time (killed), memory (V8 heap), output size, and a minimal environment (no secrets).
 *
 * "docker" runtime: the same runner inside a container with --network none, read-only filesystem, no capabilities,
 * memory/CPU/pids limits and an unprivileged user. Use it when the code may come from people you don't trust
 * (multi-tenant), because a kernel boundary is stronger than any in-process one.
 */
import { spawn } from "node:child_process";
import { z } from "zod";
import { tool, type Tool } from "./tool.ts";

export interface SandboxOptions {
  /** Default "process". */
  runtime?: "process" | "docker";
  /** Wall-clock limit. Default 5 000 ms. */
  timeoutMs?: number;
  /** V8 heap limit (docker: container memory). Default 64 MB. */
  memoryMb?: number;
  /** Longest output (logs + result) kept. Default 10 000 characters. */
  maxOutputChars?: number;
  /** Docker image (runtime "docker"). Default "node:24-alpine". */
  image?: string;
  /** Node binary (runtime "process"). Default: the one running Kipora. */
  nodePath?: string;
}

export interface SandboxResult {
  ok: boolean;
  /** What the code returned (must be JSON-serializable). */
  result?: unknown;
  /** console.log / console.error output. */
  logs: string[];
  error?: string;
  timedOut?: boolean;
  outputTruncated?: boolean;
  durationMs: number;
}

/**
 * The program that runs inside the sandbox process. It reads {code, input, timeoutMs} from stdin and writes one JSON line.
 * Exported only for tests and for building your own image.
 */
export const RUNNER = String.raw`
"use strict";
const vm = require("node:vm");
const Module = require("node:module");
const BLOCKED = /^(node:)?(net|tls|http|https|http2|dgram|dns|dns\/promises|undici|inspector|cluster|repl|child_process|worker_threads|fs|fs\/promises|vm|module|wasi)$/;
if (Module.registerHooks) Module.registerHooks({ resolve(spec, ctx, next) { if (BLOCKED.test(spec)) throw new Error("blocked module " + spec); return next(spec, ctx); } });
const write = process.stdout.write.bind(process.stdout);
for (const k of ["fetch", "WebSocket", "EventSource", "XMLHttpRequest", "Request", "Response", "Headers", "FormData", "require", "module", "exports", "__filename", "__dirname"]) {
  try { delete globalThis[k]; } catch {}
}
try { process.getBuiltinModule = undefined; } catch {}
let src = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { src += d; });
process.stdin.on("end", () => {
  const job = JSON.parse(src);
  const ctx = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  const body = "(async (input) => {\n" +
    "const __logs = []; let __size = 0; const __max = " + Number(job.maxOutputChars) + ";\n" +
    "const __fmt = (v) => typeof v === 'string' ? v : (() => { try { return JSON.stringify(v); } catch { return String(v); } })();\n" +
    "const __log = (...a) => { const s = a.map(__fmt).join(' '); __size += s.length; if (__size <= __max) __logs.push(s); };\n" +
    "const console = { log: __log, info: __log, warn: __log, error: __log, debug: __log };\n" +
    "try { const __r = await (async () => {\n" + job.code + "\n})();\n" +
    "  return JSON.stringify({ ok: true, result: __r === undefined ? null : __r, logs: __logs, truncated: __size > __max });\n" +
    "} catch (e) { return JSON.stringify({ ok: false, error: String(e && e.stack ? e.stack.split('\\n').slice(0, 3).join('\\n') : e), logs: __logs, truncated: __size > __max }); }\n" +
    "})";
  let fn;
  try {
    fn = new vm.Script(body, { filename: "agent-code.js" }).runInContext(ctx, { timeout: job.timeoutMs });
  } catch (e) {
    write(JSON.stringify({ ok: false, error: "SyntaxError: " + (e && e.message), logs: [] }) + "\n");
    return;
  }
  const inputJson = JSON.stringify(job.input === undefined ? null : job.input);
  vm.runInContext("(f, s) => f(JSON.parse(s))", ctx, { timeout: job.timeoutMs })(fn, inputJson).then(
    (out) => write((typeof out === "string" ? out : JSON.stringify({ ok: false, error: "invalid result", logs: [] })) + "\n"),
    (e) => write(JSON.stringify({ ok: false, error: String(e && e.message || e), logs: [] }) + "\n"),
  ).catch(() => {});
});
`;

/** Minimal environment: the sandbox never sees your API keys. */
function minimalEnv(): Record<string, string> {
  const keep = process.platform === "win32" ? ["SYSTEMROOT", "TEMP", "TMP"] : ["TMPDIR"];
  const env: Record<string, string> = { NODE_OPTIONS: "" };
  for (const k of keep) if (process.env[k]) env[k] = process.env[k]!;
  return env;
}

/** Command line for each runtime (exported for tests). */
export function sandboxCommand(opts: SandboxOptions = {}): { command: string; args: string[] } {
  const memoryMb = Math.max(16, Math.min(opts.memoryMb ?? 64, 4_096));
  const nodeFlags = ["--permission", "--disallow-code-generation-from-strings", `--max-old-space-size=${memoryMb}`, "--max-semi-space-size=2", "--no-warnings", "-e", RUNNER];
  if ((opts.runtime ?? "process") === "process") return { command: opts.nodePath ?? process.execPath, args: nodeFlags };
  return {
    command: "docker",
    args: [
      "run", "--rm", "-i", "--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
      "--pids-limit", "64", "--memory", `${memoryMb + 32}m`, "--cpus", "0.5", "--user", "65534:65534", "--tmpfs", "/tmp:rw,size=8m",
      opts.image ?? "node:24-alpine", "node", ...nodeFlags,
    ],
  };
}

/** Runs JavaScript in a throwaway sandbox. `return x` gives the result; console.log goes to `logs`. `input` is available as `input`. */
export function runCode(code: string, input?: unknown, opts: SandboxOptions = {}): Promise<SandboxResult> {
  const timeoutMs = opts.timeoutMs ?? 5_000;
  const maxOutputChars = opts.maxOutputChars ?? 10_000;
  const { command, args } = sandboxCommand(opts);
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, { env: minimalEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let out = "";
    let err = "";
    let timedOut = false;
    let tooBig = false;
    const limit = maxOutputChars * 2 + 4_096; // JSON escaping + the result
    const finish = (r: Omit<SandboxResult, "durationMs">) => resolve({ ...r, durationMs: Date.now() - started });
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs + 500);
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString();
      if (out.length > limit) { tooBig = true; child.kill("SIGKILL"); }
    });
    child.stderr.on("data", (d: Buffer) => { if (err.length < 4_000) err += d.toString(); });
    child.on("error", (e) => { clearTimeout(timer); finish({ ok: false, logs: [], error: `Cannot start the sandbox: ${e.message}` }); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return finish({ ok: false, logs: [], timedOut: true, error: `Timed out after ${timeoutMs} ms` });
      if (tooBig) return finish({ ok: false, logs: [], outputTruncated: true, error: `Output larger than ${maxOutputChars} characters` });
      const line = out.trim().split("\n").at(-1) ?? "";
      if (code === 0 && !line) return finish({ ok: false, logs: [], error: "The code never finished: it awaited something that never resolves" });
      try {
        const r = JSON.parse(line) as { ok: boolean; result?: unknown; logs: string[]; error?: string; truncated?: boolean };
        const result = r.ok ? r.result : undefined;
        if (result !== undefined && JSON.stringify(result).length > maxOutputChars) {
          return finish({ ok: false, logs: r.logs, outputTruncated: true, error: `Result larger than ${maxOutputChars} characters` });
        }
        return finish({ ok: r.ok, logs: r.logs ?? [], ...(r.ok ? { result } : { error: r.error }), ...(r.truncated ? { outputTruncated: true } : {}) });
      } catch {
        const oom = /heap out of memory|Allocation failed/i.test(err);
        const vmTimeout = /Script execution timed out/i.test(err);
        return finish({
          ok: false, logs: [], ...(vmTimeout ? { timedOut: true } : {}),
          error: oom ? "Out of memory" : vmTimeout ? `Timed out after ${timeoutMs} ms` : `Sandbox exited with code ${code}${err ? `: ${err.trim().split("\n").slice(-2).join(" ")}` : ""}`,
        });
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ code, input, timeoutMs, maxOutputChars }));
  });
}

/**
 * A tool that lets the agent run JavaScript (for exact arithmetic, dates, parsing CSV/JSON, statistics...).
 * The code only computes: no network, no files. Effect "read": repeating it changes nothing.
 */
export function codeTool(opts: SandboxOptions & { name?: string; description?: string; maxCodeChars?: number } = {}): Tool<{ code: string }, string> {
  return tool({
    name: opts.name ?? "run_code",
    description: opts.description ??
      "Runs JavaScript in an isolated sandbox and returns its result. Use it for exact calculations, dates, parsing and data transformations. " +
      "Write the body of an async function: `return` the result (JSON-serializable); console.log output is also returned. " +
      "There is no network, no files and no require. Each call starts from scratch.",
    input: z.object({ code: z.string().min(1).max(opts.maxCodeChars ?? 20_000).describe("JavaScript: the body of an async function that returns the result") }),
    effect: "read",
    run: async ({ code }) => {
      const r = await runCode(code, undefined, opts);
      const logs = r.logs.length ? `\nlogs:\n${r.logs.join("\n")}` : "";
      if (!r.ok) throw new Error(`${r.error ?? "failed"}${logs}`);
      return `result: ${JSON.stringify(r.result)}${logs}${r.outputTruncated ? "\n(output cut)" : ""}`;
    },
  });
}
