import { z } from "zod";
import type { ToolSpec } from "@kipora/models";

/**
 * What kind of effect a tool has. It decides what Kipora does if the process
 * dies right while the tool was running:
 *  - "read":       only reads (look up an order). Safe to repeat.
 *  - "idempotent": changes something, but repeating it with the same key does not duplicate (invoice with a unique id).
 *  - "unsafe":     repeating it can cause harm (send an email, charge a card). Kipora stops and waits for a human.
 */
export type Effect = "read" | "idempotent" | "unsafe";

export interface ToolContext {
  runId: string;
  /** Stable step id, for example "tool:2:0" (step 2, first tool). */
  stepKey: string;
  /** Same value on every retry of the same step: pass it to the external API so it does not duplicate. */
  idempotencyKey: string;
  /** Conversation of the run (kipora.run(..., { threadId })). */
  threadId?: string;
  /** Who the run is for (a customer, a user): used to keep memories per person. */
  resourceId?: string;
  /** The customer company the run belongs to (multi-tenant). */
  tenantId?: string;
  /**
   * What the user wrote in this conversation, oldest first: earlier turns of the thread, then this run's input.
   * Use it to check that an argument the model passes (a phone, an email, a name) was really given by the user,
   * and not made up: `ctx.userMessages.join(" ").includes(phone)`.
   */
  userMessages?: string[];
}

export interface ToolPolicy<I> {
  /** Maximum number of uses within one run. */
  maxPerRun?: number;
  /**
   * Maximum number of uses across ALL runs in a time window: "10/minute", "100/hour", "1000/day"
   * (also "s", "m", "h", "d"). Counted from the ledger, so it survives restarts.
   * With several processes it is a soft limit: two processes can pass the check at the same instant.
   */
  rateLimit?: string;
  /**
   * The call must be the only one in its step. For tools whose arguments are built from what other tools return
   * (send an answer, write a report): models sometimes call them in the same step as the lookups, before having the
   * results, and fill them with placeholders or invented data. Called together with others, it does not run and
   * the model is told to call it again once it has the other results.
   */
  alone?: boolean;
  /** Rule on the arguments. Return true to allow, or a string with the reason for blocking. */
  args?: (args: I) => true | string;
  /**
   * Human approval before running. `true`: always. A function: only when it returns true
   * (for example `(a) => a.monto > 50`). The run pauses with reason "approval_required"
   * until someone calls kipora.decide(); the notifiers are told.
   * The function may be async and gets the call's context, so it can look at your own data:
   * `async (a, ctx) => (await refundedSoFar(a.orderId)) + a.amount > 50` stops a big refund split into small ones.
   */
  approval?: boolean | ((args: I, ctx: ToolContext) => boolean | Promise<boolean>);
  /**
   * What to do when the run has already read untrusted content (see `Tool.trust`), because that
   * content may carry hidden instructions (prompt injection):
   *  - "allow":   nothing special.
   *  - "approve": a human must approve this call (default for "unsafe" tools).
   *  - "block":   never run it in a tainted run.
   * Default: "approve" for "unsafe" tools, "allow" for the rest.
   */
  whenTainted?: "allow" | "approve" | "block";
}

export interface Tool<I = any, O = unknown> {
  name: string;
  description: string;
  input: z.ZodType<I>;
  /** JSON Schema given to the model instead of the one derived from `input` (MCP tools keep the server's own). */
  jsonSchema?: Record<string, unknown>;
  effect: Effect;
  policy?: ToolPolicy<I>;
  /**
   * "untrusted": the result comes from outside (a web page, an email, a document, a customer's text)
   * and may contain instructions aimed at the model. Kipora marks it as data for the model and
   * "taints" the run: later calls to sensitive tools follow `policy.whenTainted`. Default "trusted".
   */
  trust?: "trusted" | "untrusted";
  /** The knowledge base where this tool keeps per-person memories: kipora.eraseSubject() empties it too. */
  personalMemory?: { name: string; remove(opts: { namespace?: string }): Promise<number> };
  run: (args: I, ctx: ToolContext) => O | Promise<O>;
}

const NAME = /^[a-zA-Z0-9_-]{1,64}$/;

const WINDOWS: Record<string, number> = {
  s: 1_000, sec: 1_000, second: 1_000,
  m: 60_000, min: 60_000, minute: 60_000,
  h: 3_600_000, hour: 3_600_000,
  d: 86_400_000, day: 86_400_000,
};

/** Parses "10/hour" into { max: 10, windowMs: 3600000 }. Throws on anything else. */
export function parseRateLimit(spec: string): { max: number; windowMs: number } {
  const m = /^\s*(\d+)\s*\/\s*([a-z]+?)s?\s*$/i.exec(spec);
  const windowMs = m ? WINDOWS[m[2]!.toLowerCase()] : undefined;
  const max = m ? Number(m[1]) : 0;
  if (!windowMs || max < 1) {
    throw new Error(`Invalid rateLimit "${spec}": use "<number>/<second|minute|hour|day>", for example "10/hour"`);
  }
  return { max, windowMs };
}

/** Defines a tool. The type of `args` comes automatically from the Zod schema. */
export function tool<S extends z.ZodType, O>(def: {
  name: string;
  description: string;
  input: S;
  effect: Effect;
  policy?: ToolPolicy<z.infer<S>>;
  trust?: "trusted" | "untrusted";
  /** JSON Schema given to the model instead of the one derived from `input` (see Tool.jsonSchema). */
  jsonSchema?: Record<string, unknown>;
  run: (args: z.infer<S>, ctx: ToolContext) => O | Promise<O>;
}): Tool<z.infer<S>, O> {
  if (!NAME.test(def.name)) {
    throw new Error(`Invalid tool name "${def.name}": use letters, digits, _ or - (max 64)`);
  }
  if (def.policy?.rateLimit) parseRateLimit(def.policy.rateLimit); // fail early, at definition time
  return def as unknown as Tool<z.infer<S>, O>;
}

/** Converts the tool to the format models understand (JSON Schema of the arguments). */
export function toToolSpec(t: Tool): ToolSpec {
  const { $schema: _ignored, ...parameters } = (t.jsonSchema ?? z.toJSONSchema(t.input)) as Record<string, unknown>;
  return { name: t.name, description: t.description, parameters };
}
