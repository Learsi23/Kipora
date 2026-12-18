/**
 * Studio's engine: turns stored specs into running agents.
 *  - publish(id): checks the draft, compiles it, loads its documents and registers it in Kipora as "<id>".
 *    From then on the widget, the API and the channels can talk to it.
 *  - tryDraft(id): the same with the draft, as "<id>--draft", so you can try changes before publishing.
 *  - What the agents collect or pass to the team goes to the inbox.
 */
import { createHash } from "node:crypto";
import { traceTools, type Kipora } from "@kipora/core";
import type { VectorStore } from "@kipora/ledger";
import type { Embedder, RouterConfig } from "@kipora/models";
import {
  compileSpec, creatorAgent, creatorContext, diffSpecs, parseSpec, slug, CREATOR_AGENT,
  type AgentSpec, type CompileHost, type CreatorProposal, type CreatorSession, type CreatorWarning, type SpecChange,
} from "@kipora/spec";
import type { StudioStore } from "./store.ts";

export const TRY_SUFFIX = "--draft";

export interface StudioRuntimeOptions {
  kipora: Kipora;
  store: StudioStore;
  model: RouterConfig;
  embedder?: Embedder;
  vectors?: VectorStore;
  /** The model of the creator assistant (default: the same as the agents). A capable model writes better specs. */
  creatorModel?: RouterConfig;
}

export type AssistResult =
  | { ok: true; id: string; created: boolean; reply: string | null; warnings: CreatorWarning[]; questions: string[]; changes: SpecChange[]; previous?: unknown; runId: string }
  | { ok: false; errors: string[]; reply?: string | null; runId?: string };

export type Checked = { ok: true } | { ok: false; errors: string[] };

const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const reference = (key: string) => "REQ-" + createHash("sha256").update(key).digest("hex").slice(0, 6).toUpperCase();

export class StudioRuntime {
  /** Which draft (by hash) is registered as "<id>--draft", so it is not compiled again on every message. */
  private tried = new Map<string, string>();

  /** Creator conversations (by threadId): which agent each one is working on. */
  private sessions = new Map<string, CreatorSession>();
  /** The proposal of each creator run, until assist() takes it. */
  private proposals = new Map<string, CreatorProposal>();

  constructor(private o: StudioRuntimeOptions) {
    o.kipora.registerAgent(creatorAgent({
      model: o.creatorModel ?? o.model,
      session: (threadId) => this.sessions.get(threadId ?? ""),
      onProposal: (runId, proposal) => this.proposals.set(runId, proposal),
    }), { replace: true });
  }

  get store(): StudioStore {
    return this.o.store;
  }

  private host(test: boolean): CompileHost {
    const agentOf = (name: string) => name.endsWith(TRY_SUFFIX) ? name.slice(0, -TRY_SUFFIX.length) : name;
    return {
      model: this.o.model,
      ...(this.o.embedder ? { embedder: this.o.embedder } : {}),
      ...(this.o.vectors ? { vectors: this.o.vectors } : {}),
      onCollect: (r) => {
        const ref = reference(r.key);
        this.o.store.addInbox({
          agent: agentOf(r.agent), kind: "request", title: r.title, data: { reference: ref, ...r.values }, test, threadId: r.threadId ?? null,
        }, r.key);
        return { reference: ref };
      },
      onHandoff: (h) => {
        this.o.store.addInbox({
          agent: agentOf(h.agent), kind: "handoff", title: h.title, data: { summary: h.summary }, test, threadId: h.threadId ?? null,
        }, h.key);
      },
    };
  }

  /** At start: every published agent answers again. A spec that no longer compiles is reported and skipped. */
  async loadPublished(onError: (id: string, err: unknown) => void = (id, err) => console.error(`Agent "${id}" could not be loaded:`, err)): Promise<string[]> {
    const loaded: string[] = [];
    for (const row of this.o.store.list()) {
      if (!row.published) continue;
      try {
        const compiled = compileSpec(row.published as never, this.host(false));
        await compiled.ingest();
        this.o.kipora.registerAgent(compiled.agent, { replace: true });
        loaded.push(row.id);
      } catch (err) {
        onError(row.id, err);
      }
    }
    return loaded;
  }

  /** Checks a spec without saving or running it. */
  check(spec: unknown): Checked {
    const r = parseSpec(spec);
    return r.ok ? { ok: true } : { ok: false, errors: r.errors };
  }

  async publish(id: string): Promise<Checked & { version?: number }> {
    const row = this.o.store.get(id);
    if (!row) return { ok: false, errors: [`There is no agent "${id}"`] };
    const parsed = parseSpec(row.draft);
    if (!parsed.ok) return { ok: false, errors: parsed.errors };
    if (parsed.spec.id !== id) return { ok: false, errors: [`id: it must stay "${id}" (create a new agent to use another id)`] };
    try {
      const compiled = compileSpec(parsed.spec, this.host(false));
      await compiled.ingest();
      this.o.kipora.registerAgent(compiled.agent, { replace: true });
    } catch (err) {
      return { ok: false, errors: [`It could not be started: ${err instanceof Error ? err.message : String(err)}`] };
    }
    // The draft becomes the checked spec (with its defaults filled in), so "draft == published" until the next edit.
    this.o.store.saveDraft(id, parsed.spec);
    return { ok: true, version: this.o.store.publish(id, parsed.spec) };
  }

  /** One message to the DRAFT, in a test conversation. Requests it saves are marked as tests in the inbox. */
  async tryDraft(id: string, message: string, thread: string) {
    const row = this.o.store.get(id);
    if (!row) return { ok: false as const, errors: [`There is no agent "${id}"`] };
    const parsed = parseSpec(row.draft);
    if (!parsed.ok) return { ok: false as const, errors: parsed.errors };
    const name = id + TRY_SUFFIX;
    const h = hash(parsed.spec);
    if (this.tried.get(id) !== h) {
      try {
        const compiled = compileSpec(parsed.spec, this.host(true), { name });
        await compiled.ingest();
        this.o.kipora.registerAgent(compiled.agent, { replace: true });
        this.tried.set(id, h);
      } catch (err) {
        return { ok: false as const, errors: [`It could not be started: ${err instanceof Error ? err.message : String(err)}`] };
      }
    }
    const r = await this.o.kipora.run(name, message, { threadId: `studio-try:${thread}` });
    const tools = traceTools(await this.o.kipora.events(r.id)).map((t) => ({ tool: t.tool, outcome: t.outcome }));
    return {
      ok: true as const,
      status: r.status,
      text: r.status === "completed" && typeof r.output === "string" ? r.output : null,
      error: r.error ? explainModelError(r.error) : null,
      runId: r.id,
      tools,
    };
  }

  /**
   * The creator assistant. Without `agent`: creates a new agent (as a draft) from what the owner wrote.
   * With `agent`: changes that agent's draft as asked. Nothing is published: the owner reviews, tries and publishes.
   * The same `thread` keeps the conversation ("and have it ask for the email too").
   */
  async assist(o: { message: string; thread: string; agent?: string }): Promise<AssistResult> {
    const threadId = `studio-creator:${o.thread}`;
    let base: AgentSpec | undefined;
    let previous: unknown;
    if (o.agent) {
      const row = this.o.store.get(o.agent);
      if (!row) return { ok: false, errors: [`There is no agent "${o.agent}"`] };
      const parsed = parseSpec(row.draft);
      if (!parsed.ok) return { ok: false, errors: parsed.errors };
      base = parsed.spec;
      previous = row.draft;
    }
    let context: string;
    try {
      context = creatorContext(base, o.message);
    } catch (err) {
      return { ok: false, errors: [err instanceof Error ? err.message : String(err)] };
    }
    if (this.sessions.size > 500) this.sessions.clear();
    this.sessions.set(threadId, { id: o.agent ?? "new-agent", ...(base ? { base } : {}) });

    const r = await this.o.kipora.run(CREATOR_AGENT, o.message, { threadId, context });
    const proposal = this.proposals.get(r.id);
    this.proposals.delete(r.id);
    const reply = r.status === "completed" && typeof r.output === "string" ? r.output : null;
    if (!proposal) {
      return { ok: false, errors: [r.status === "completed" ? "The assistant did not propose anything" : `The assistant could not finish (${r.status}): ${r.error ? explainModelError(r.error) : "see the run in the Panel"}`], reply, runId: r.id };
    }
    let id = o.agent;
    if (!id) {
      id = this.freeId(slug(proposal.spec.name, "-", "agent"));
      this.o.store.create(id, { ...proposal.spec, id });
    } else {
      this.o.store.saveDraft(id, proposal.spec);
    }
    // The next message of this conversation changes the agent just made.
    this.sessions.set(threadId, { id, base: { ...proposal.spec, id } });
    return {
      ok: true, id, created: !o.agent, reply, warnings: proposal.warnings, questions: proposal.questions,
      // What changed, computed in code: the owner reviews it (and can undo) instead of trusting the model's summary.
      changes: base ? diffSpecs(base, proposal.spec) : [],
      ...(o.agent ? { previous } : {}), runId: r.id,
    };
  }

  private freeId(want: string): string {
    const base = want.slice(0, 36).replace(/-+$/, "");
    let id = base;
    for (let n = 2; this.o.store.get(id) || id === CREATOR_AGENT; n++) id = `${base}-${n}`;
    return id;
  }

  remove(id: string): void {
    this.o.kipora.unregisterAgent(id);
    this.o.kipora.unregisterAgent(id + TRY_SUFFIX);
    this.tried.delete(id);
    this.o.store.remove(id);
  }
}

/** Adds what to do to the two model errors a new user meets first: a model not downloaded, Ollama not running. */
export function explainModelError(error: string): string {
  const missing = /model '([^']+)' not found/.exec(error);
  if (missing) return `${error.trim()}\nThe model ${missing[1]} is not downloaded in Ollama. Run: ollama pull ${missing[1]}`;
  if (/Could not reach ollama/.test(error)) {
    return `${error.trim()}\nOllama is not running on this computer: open it (https://ollama.com), or use Gemini in .env.`;
  }
  return error;
}
