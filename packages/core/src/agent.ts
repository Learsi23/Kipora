import type { Privacy, RouterConfig } from "@kipora/models";
import type { Tool } from "./tool.ts";
import type { KnowledgeBase } from "./knowledge.ts";

export interface MemoryConfig {
  /** Previous turns of the same thread (completed runs) given to the model. Default 10; 0 = none. */
  lastMessages?: number;
  /**
   * Automatic recall: before the first model call, search this knowledge base with the user's message
   * and add the best passages to the instructions. Recorded in the ledger, so a replay sees the same.
   */
  recall?: {
    kb: KnowledgeBase;
    /** Default 3. */
    k?: number;
    /** Default 0.3. */
    minScore?: number;
    /** Search the run's resourceId sub-namespace (memories of that person). Default false. */
    perResource?: boolean;
    /** Search the run's tenant documents (subjectSpace({ tenantId }, "tenant")). Default false. */
    perTenant?: boolean;
  };
}

export interface Budget {
  /** Maximum spend per run, in USD (estimated before each call, settled with the real usage after). */
  maxUsd?: number;
  /** Maximum number of model calls per run. Default 10. */
  maxSteps?: number;
  /** Maximum tokens the model may write in each call (thinking included). Default 4096. */
  maxTokensPerCall?: number;
}

/** Another agent this one can use. A plain string is the agent's name. */
export interface SubAgentRef {
  agent: string;
  /** Name of the tool the model sees. Default "ask_<agent>" (agents) or "transfer_to_<agent>" (handoffs). */
  tool?: string;
  /** When to use it, for the model. Say what that agent knows or can do. */
  description?: string;
}

export interface AgentDef {
  name: string;
  instructions: string;
  tools?: Tool[];
  model: RouterConfig;
  budget?: Budget;
  /** "local-only": data never goes to a cloud model. */
  privacy?: Privacy;
  /**
   * The input comes from someone you don't control (a public chat, an incoming email).
   * The run starts tainted: see `Tool.trust` and `ToolPolicy.whenTainted`.
   */
  untrustedInput?: boolean;
  /** Conversation history and automatic recall (Phase 3). */
  memory?: MemoryConfig;
  /**
   * Supervisor (Phase 5): agents this one can ask for help, as tools ("ask_facturacion" with { task }).
   * Each call is a child run with its own ledger, linked to this run; its answer comes back as the tool result.
   */
  agents?: Array<string | SubAgentRef>;
  /**
   * Handoff (Phase 5): pass the conversation to another agent ("transfer_to_ventas"). That agent gets the
   * conversation so far, and its answer is the answer of this run. Typical: a receptionist that routes.
   */
  handoffs?: Array<string | SubAgentRef>;
  /**
   * The run must end by calling this tool (for example "responder", which sends the answer after approval).
   * Small models sometimes write the answer as plain text instead: then Kipora reminds them (at most twice)
   * and the run goes on. `unless`: final texts that are fine without the tool (for example /^SPAM$/).
   */
  finishWith?: { tool: string; unless?: RegExp; reminder?: string };
  /**
   * Checks the final answer against what the tools returned in this run, in code. `check` returns a reason when the
   * answer is not acceptable (a price no tool gave, an order nobody looked up...): Kipora gives the reason back to the
   * model (at most twice), and if the answer is still not acceptable, the run ends with `fallback` instead.
   * Decided only from recorded responses and tool results, so a replay or a resume decides the same.
   */
  answerGuard?: {
    check: (answer: string, calls: GuardCall[], run: GuardContext) => string | undefined;
    fallback: string;
  };
}

/**
 * What answerGuard knows about the run besides the tool calls. `input` is the message of this run, as it was given
 * (for a chat, the visitor's words): use it to require a tool ("a question about prices needs the price tool").
 */
export interface GuardContext {
  input: unknown;
}

/** A tool call of the current run, as answerGuard sees it. `content` is what the model got back (a JSON string, usually). */
export interface GuardCall {
  tool: string;
  args: unknown;
  ok: boolean;
  content: string;
}

export interface Delegate {
  kind: "agent" | "handoff";
  agent: string;
  tool: string;
  description: string;
}

/** The tools an agent gets from its `agents` and `handoffs`. */
export function delegatesOf(def: AgentDef): Delegate[] {
  const norm = (kind: Delegate["kind"]) => (ref: string | SubAgentRef): Delegate => {
    const r = typeof ref === "string" ? { agent: ref } : ref;
    if (typeof r?.agent !== "string") {
      const got = (ref as { name?: unknown })?.name;
      throw new Error(`Agent "${def.name}": ${kind === "agent" ? "agents" : "handoffs"} takes agent NAMES ("analyst") or { agent: "analyst" }` +
        (typeof got === "string" ? `, not the agent itself: write "${got}" instead` : ""));
    }
    const slug = r.agent.replace(/[^a-zA-Z0-9_-]/g, "_");
    return {
      kind, agent: r.agent,
      tool: r.tool ?? (kind === "agent" ? `ask_${slug}` : `transfer_to_${slug}`).slice(0, 64),
      description: r.description ?? (kind === "agent"
        ? `Ask the agent "${r.agent}" to do a task and get its answer. Write the whole task, with every detail it needs: it does not see this conversation.`
        : `Pass the conversation to the agent "${r.agent}", who will answer the user from here. Use it when the request is that agent's job.`),
    };
  };
  return [...(def.agents ?? []).map(norm("agent")), ...(def.handoffs ?? []).map(norm("handoff"))];
}

export function agent(def: AgentDef): AgentDef {
  const names = new Set<string>();
  for (const t of def.tools ?? []) {
    if (names.has(t.name)) throw new Error(`Agent "${def.name}" has two tools named "${t.name}"`);
    names.add(t.name);
  }
  for (const d of delegatesOf(def)) {
    if (d.agent === def.name) throw new Error(`Agent "${def.name}" cannot delegate to itself`);
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(d.tool)) throw new Error(`Agent "${def.name}": invalid tool name "${d.tool}"`);
    if (names.has(d.tool)) throw new Error(`Agent "${def.name}" has two tools named "${d.tool}"`);
    names.add(d.tool);
  }
  return def;
}
