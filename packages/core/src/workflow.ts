/**
 * Durable workflows: a plain async function whose progress is saved in the ledger.
 *
 *   const seguimiento = workflow({
 *     name: "seguimiento",
 *     run: async (ctx, input) => {
 *       const pedido = await ctx.step("consultar", () => db.pedido(input.id));   // runs once, result saved
 *       await ctx.sleep("esperar", "3d");                                         // the process may stop meanwhile
 *       const r = await ctx.agent("redactar", "soporte", `Escribe al cliente de ${pedido.id}`);
 *       const ok = await ctx.waitForSignal("confirmacion", { timeout: "2d" });    // kipora.signal(runId, "confirmacion", data)
 *       return { enviado: r.status === "completed", ok };
 *     },
 *   });
 *
 * How it works: every time the run continues (after a sleep, a signal, a crash...), the function runs
 * again FROM THE TOP. Steps that already finished do not run again: they return the value saved in the
 * ledger. So the code outside ctx.* must be deterministic: no Date.now(), Math.random() or I/O outside a step.
 */
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import type { EventType, KiporaEvent } from "@kipora/ledger";
import type { Effect } from "./tool.ts";

export interface StepOptions {
  /**
   * Like tools: "unsafe" steps left half-done by a crash are not repeated without a human
   * (the run pauses, resume with { unsafe: "retry" | "skip" }). Default "idempotent".
   */
  effect?: Effect;
  /** Extra attempts after an error. Default 0. */
  retries?: number;
}

export interface StepInfo {
  /** Same value on every attempt of this step: pass it to external APIs so they don't duplicate. */
  idempotencyKey: string;
  attempt: number;
}

/** Result of ctx.agent(): the child run. */
export interface ChildResult {
  id: string;
  status: "completed" | "failed";
  output: unknown;
  error?: string;
  costUsd: number;
}

export interface WorkflowContext {
  readonly runId: string;
  /** Runs fn once and saves its result (JSON). On replay, returns the saved result. */
  step<T>(name: string, fn: (info: StepInfo) => T | Promise<T>, opts?: StepOptions): Promise<T>;
  /** Waits a duration: "30s", "15m", "2h", "3d" or milliseconds. Survives restarts. */
  sleep(name: string, duration: string | number): Promise<void>;
  /** Waits until a date. */
  sleepUntil(name: string, at: Date | string): Promise<void>;
  /**
   * Waits for kipora.signal(runId, name, data) and returns data. With a timeout, returns null when it expires.
   * A signal that arrives before the workflow gets here is kept and used when it does.
   */
  waitForSignal<T = unknown>(name: string, opts?: { timeout?: string | number }): Promise<T | null>;
  /** Runs an agent as a child run. If the child pauses (for example, for approval), the workflow waits for it. */
  agent(name: string, agentName: string, input: unknown): Promise<ChildResult>;
}

export interface WorkflowDef<I = any, O = unknown> {
  name: string;
  description?: string;
  /** Optional Zod schema: the input is validated before the run is created. */
  input?: z.ZodType<I>;
  run: (ctx: WorkflowContext, input: I) => Promise<O>;
}

const NAME = /^[a-zA-Z0-9_-]{1,64}$/;

export function workflow<I = any, O = unknown>(def: WorkflowDef<I, O>): WorkflowDef<I, O> {
  if (!NAME.test(def.name)) throw new Error(`Invalid workflow name "${def.name}": use letters, digits, _ or - (max 64)`);
  return def;
}

/** Thrown inside the workflow when a step failed for good. Catch it to handle the failure. */
export class StepError extends Error {
  constructor(readonly step: string, message: string) {
    super(`Step "${step}" failed: ${message}`);
    this.name = "StepError";
  }
}

/** Thrown by kipora.signal() when a signal cannot be delivered. */
export class SignalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SignalError";
  }
}

const UNITS: Record<string, number> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** "90s", "15m", "2h", "3d", "500ms" or a number of milliseconds. */
export function parseDuration(d: string | number): number {
  if (typeof d === "number" && Number.isFinite(d) && d >= 0) return d;
  const m = typeof d === "string" ? /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)\s*$/i.exec(d) : null;
  if (!m) throw new Error(`Invalid duration ${JSON.stringify(d)}: use "30s", "15m", "2h", "3d" or milliseconds`);
  return Number(m[1]) * UNITS[m[2]!.toLowerCase()]!;
}

// ---------------------------------------------------------------------------
//  Engine (used by Kipora; not part of the public API)
// ---------------------------------------------------------------------------

export interface WaitInfo {
  reason: "sleep" | "signal" | "child";
  name: string;
  /** When the run wakes up by itself (sleep, or signal with timeout). */
  until?: string | null;
  childRunId?: string;
}

/** The workflow has to wait: not an error. */
export class WaitSignal {
  constructor(readonly wait: WaitInfo) {}
}

/** An "unsafe" step was left half-done: a human must decide. */
export class StepInterrupted {
  constructor(readonly step: string) {}
}

export interface WorkflowHost {
  append(type: EventType, payload: Record<string, unknown>): Promise<KiporaEvent>;
  /** Creates (or continues) a child agent run and returns its state. */
  runChild(childRunId: string, agentName: string, input: unknown, step: string): Promise<{ status: string; output: unknown; error?: string; costUsd: number }>;
  unsafe?: "retry" | "skip";
  now(): number;
}

interface WorkflowState {
  steps: Map<string, { ok: boolean; output?: unknown; error?: string }>;
  open: Set<string>;
  attempts: Map<string, number>;
  sleeps: Map<string, { until: string; finished: boolean }>;
  received: Map<string, unknown>;
  waiting: Map<string, string | null>;
  timeouts: Set<string>;
  children: Map<string, { childRunId: string; result?: ChildResult }>;
}

export function workflowState(events: KiporaEvent[]): WorkflowState {
  const s: WorkflowState = {
    steps: new Map(), open: new Set(), attempts: new Map(), sleeps: new Map(),
    received: new Map(), waiting: new Map(), timeouts: new Set(), children: new Map(),
  };
  for (const e of events) {
    const p = e.payload;
    const name = String(p.name ?? "");
    switch (e.type) {
      case "step.started": s.open.add(name); s.attempts.set(name, (s.attempts.get(name) ?? 0) + 1); break;
      case "step.completed": s.open.delete(name); s.steps.set(name, { ok: true, output: p.output }); break;
      case "step.failed":
        s.open.delete(name);
        if (p.final) s.steps.set(name, { ok: false, error: String(p.error) });
        break;
      case "sleep.started": s.sleeps.set(name, { until: String(p.until), finished: false }); break;
      case "sleep.finished": { const z = s.sleeps.get(name); if (z) z.finished = true; break; }
      case "signal.waiting": s.waiting.set(name, (p.until as string | null) ?? null); break;
      case "signal.received": s.received.set(name, p.data ?? null); break;
      case "signal.timeout": s.timeouts.add(name); break;
      case "child.started": s.children.set(name, { childRunId: String(p.childRunId) }); break;
      case "child.finished": {
        const c = s.children.get(name);
        if (c) c.result = {
          id: c.childRunId, status: p.status as ChildResult["status"], output: p.output ?? null,
          costUsd: Number(p.costUsd ?? 0), ...(p.error ? { error: String(p.error) } : {}),
        };
        break;
      }
    }
  }
  return s;
}

/**
 * Builds the ctx object for one execution of a workflow run. `control()` returns the wait or interruption
 * that was signalled, even if the workflow code caught it by mistake (a bare try/catch around ctx calls).
 */
export function createContext(runId: string, events: KiporaEvent[], host: WorkflowHost): { ctx: WorkflowContext; control: () => WaitSignal | StepInterrupted | undefined } {
  const st = workflowState(events);
  let control: WaitSignal | StepInterrupted | undefined;
  const stop = <T extends WaitSignal | StepInterrupted>(signal: T): T => (control ??= signal, signal);
  const used = new Set<string>();
  // Appends are serialized, so steps can run in parallel (Promise.all) without breaking the chain.
  let queue: Promise<unknown> = Promise.resolve();
  const append = (type: EventType, payload: Record<string, unknown>) => {
    const next = queue.then(() => host.append(type, payload));
    queue = next.catch(() => {});
    return next;
  };
  const claim = (name: string) => {
    if (!NAME.test(name)) throw new Error(`Invalid step name "${name}": use letters, digits, _ or - (max 64)`);
    if (used.has(name)) throw new Error(`Step name "${name}" is used twice in this workflow: names must be unique`);
    used.add(name);
  };
  const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

  const ctx: WorkflowContext = {
    runId,

    async step(name, fn, opts = {}) {
      claim(name);
      const done = st.steps.get(name);
      if (done) {
        if (done.ok) return done.output as any;
        throw new StepError(name, done.error ?? "unknown error");
      }
      const effect = opts.effect ?? "idempotent";
      if (st.open.has(name) && effect === "unsafe") {
        if (host.unsafe === "skip") {
          await append("step.failed", { name, error: "not repeated after an interruption, by human decision", final: true, skippedByHuman: true });
          throw new StepError(name, "not repeated after an interruption, by human decision");
        }
        if (host.unsafe !== "retry") throw stop(new StepInterrupted(name));
      }
      const retries = Math.max(0, Math.trunc(opts.retries ?? 0));
      for (let attempt = (st.attempts.get(name) ?? 0) + 1; ; attempt++) {
        await append("step.started", { name, effect, attempt });
        try {
          const out = await fn({ idempotencyKey: `${runId}:${name}`, attempt });
          // Saved as JSON, and returned as JSON: the first run and the replays see the same value.
          const value = out === undefined ? null : JSON.parse(JSON.stringify(out));
          await append("step.completed", { name, output: value });
          return value;
        } catch (err) {
          const final = attempt > retries;
          await append("step.failed", { name, error: errorText(err), attempt, ...(final ? { final: true } : {}) });
          if (final) throw new StepError(name, errorText(err));
        }
      }
    },

    async sleep(name, duration) {
      const ms = parseDuration(duration);
      const started = st.sleeps.get(name);
      return ctx.sleepUntil(name, started ? started.until : new Date(host.now() + ms));
    },

    async sleepUntil(name, at) {
      claim(name);
      const s = st.sleeps.get(name);
      if (s?.finished) return;
      let until = s?.until;
      if (!until) {
        const d = new Date(at);
        if (Number.isNaN(d.getTime())) throw new Error(`sleepUntil("${name}"): invalid date`);
        until = d.toISOString();
        await append("sleep.started", { name, until });
      }
      if (host.now() >= Date.parse(until)) {
        await append("sleep.finished", { name });
        return;
      }
      throw stop(new WaitSignal({ reason: "sleep", name, until }));
    },

    async waitForSignal(name, opts = {}) {
      claim(name);
      if (st.timeouts.has(name)) return null;
      if (st.received.has(name)) return st.received.get(name) as any;
      let until = st.waiting.get(name);
      if (until === undefined) {
        until = opts.timeout !== undefined ? new Date(host.now() + parseDuration(opts.timeout)).toISOString() : null;
        await append("signal.waiting", { name, until });
      }
      if (until && host.now() >= Date.parse(until)) {
        await append("signal.timeout", { name });
        return null;
      }
      throw stop(new WaitSignal({ reason: "signal", name, until }));
    },

    async agent(name, agentName, input) {
      claim(name);
      const c = st.children.get(name);
      if (c?.result) return c.result;
      let childRunId = c?.childRunId;
      if (!childRunId) {
        childRunId = `run_${randomUUID()}`;
        await append("child.started", { name, agent: agentName, childRunId });
      }
      const r = await host.runChild(childRunId, agentName, input, name);
      if (r.status === "completed" || r.status === "failed") {
        const result: ChildResult = {
          id: childRunId, status: r.status, output: r.output ?? null, costUsd: r.costUsd, ...(r.error ? { error: r.error } : {}),
        };
        await append("child.finished", { name, childRunId, status: r.status, output: result.output, costUsd: r.costUsd, ...(r.error ? { error: r.error } : {}) });
        return result;
      }
      throw stop(new WaitSignal({ reason: "child", name, childRunId }));
    },
  };
  return { ctx, control: () => control };
}
