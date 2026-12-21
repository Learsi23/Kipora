/**
 * Kipora Forge inside Studio: projects (forge.json) you describe to an assistant, review, and
 * generate into a folder of your computer.
 *
 * Safety:
 *  - Studio only writes inside ONE folder you choose (KIPORA_FORGE_ROOT): each project goes to
 *    <root>/<project id>, and the id is checked (letters, digits and dashes).
 *  - The boilerplates are the ones you configure (KIPORA_FORGE_BASES); nobody can point Studio
 *    at another folder through the API.
 *  - Studio never deletes a folder: forgetting a project only removes it from the list.
 */
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Kipora } from "@kipora/core";
import {
  bundledBase, checkForge, forgeAssistant, forgeContext, kebab, runForge, FORGE_ASSISTANT, PACKS,
  type ForgeDiff, type ForgeInput, type ForgeIssue, type ForgeProject, type ForgeProposal, type ForgeRunResult, type ForgeSession, type Runner,
} from "@kipora/forge";
import type { RouterConfig } from "@kipora/models";
import type { ProjectRow, StudioStore } from "./store.ts";

export interface ForgeStudioOptions {
  kipora: Kipora;
  store: StudioStore;
  model: RouterConfig;
  /** The only folder Studio writes projects into. */
  root: string;
  /**
   * Template pack name -> its boilerplate folder ("lear-api" -> C:/Source/MyProjects/Kundkollen).
   * A pack that is not here uses the template that comes with Forge, if it has one.
   */
  bases: Record<string, string>;
  /** Runs dotnet: replaceable in tests. */
  runner?: Runner;
}

/** What a person sees of a resolved project: the entities and their columns. */
export interface ProjectSummary {
  namespace: string;
  roles: string[];
  entities: Array<{
    name: string;
    module: string;
    route: string;
    personalData: boolean;
    fields: Array<{ name: string; kind: string; type: string; required: boolean; unique: boolean }>;
    relations: Array<{ name: string; target: string; required: boolean; onDelete: string }>;
    access: { read: string; write: string; delete: string };
  }>;
}

export interface ProjectCheck {
  ok: boolean;
  issues: ForgeIssue[];
  summary: ProjectSummary | null;
}

export type ProjectAssistResult =
  | { ok: true; id: string; created: boolean; reply: string | null; warnings: ForgeIssue[]; questions: string[]; changes: ForgeDiff[]; previous?: unknown; runId: string }
  | { ok: false; errors: string[]; reply?: string | null; runId?: string };

export interface RunState {
  running: boolean;
  startedAt: string;
  log: string[];
  verify: boolean;
  result?: ForgeRunResult;
  finishedAt?: string;
}

function summarize(p: ForgeProject): ProjectSummary {
  const who = (a: ForgeProject["entities"][number]["access"]["read"]) => a.kind === "policy" ? a.roles.join(", ") : a.kind;
  return {
    namespace: p.namespace,
    roles: p.roles.map((r) => r.name),
    entities: p.entities.map((e) => ({
      name: e.name,
      module: e.module,
      route: e.route,
      personalData: e.personalData,
      fields: e.fields.map((f) => ({ name: f.name, kind: f.kind, type: f.csType + (f.nullable ? "?" : ""), required: f.required, unique: f.unique })),
      relations: e.relations.map((r) => ({ name: r.foreignKey, target: r.target, required: r.required, onDelete: r.onDelete })),
      access: { read: who(e.access.read), write: who(e.access.write), delete: who(e.access.delete) },
    })),
  };
}

export class ForgeStudio {
  private sessions = new Map<string, ForgeSession & { id?: string }>();
  private proposals = new Map<string, ForgeProposal>();
  private runs = new Map<string, RunState>();

  constructor(private o: ForgeStudioOptions) {
    o.kipora.registerAgent(forgeAssistant({
      model: o.model,
      session: (threadId) => this.sessions.get(threadId ?? ""),
      onProposal: (runId, proposal) => this.proposals.set(runId, proposal),
    }), { replace: true });
  }

  get root(): string {
    return resolve(this.o.root);
  }

  /** The packs a project can be created with: your boilerplates, and the ones with a template that comes with Forge. */
  get bases(): string[] {
    const builtIn = Object.values(PACKS).filter((pack) => bundledBase(pack)).map((pack) => pack.name);
    return [...new Set([...Object.keys(this.o.bases), ...builtIn])];
  }

  /** The project's folder: always <root>/<id>. */
  folder(id: string): string {
    return join(this.root, id);
  }

  check(form: unknown): ProjectCheck {
    const c = checkForge(form);
    if (c.project && !this.o.bases[c.project.template] && !(c.pack && bundledBase(c.pack))) {
      c.issues.push({ code: "no_boilerplate", severity: "error", path: "template", message: `This server has no boilerplate for "${c.project.template}". Configured: ${this.bases.join(", ") || "none"} (KIPORA_FORGE_BASES).` });
      c.ok = false;
    }
    return { ok: c.ok, issues: c.issues, summary: c.project ? summarize(c.project) : null };
  }

  /** Whether the project's folder already has something in it (it was generated before). */
  generated(id: string): boolean {
    const dir = this.folder(id);
    return existsSync(dir) && readdirSync(dir).length > 0;
  }

  run(id: string): RunState | undefined {
    return this.runs.get(id);
  }

  private freeId(want: string): string {
    const base = (want || "project").slice(0, 36).replace(/-+$/, "");
    let id = base;
    for (let n = 2; this.o.store.project(id) || existsSync(this.folder(id)); n++) id = `${base}-${n}`;
    return id;
  }

  /** The assistant: without `project` it creates one from the description; with it, changes it. */
  async assist(o: { message: string; thread: string; project?: string }): Promise<ProjectAssistResult> {
    const threadId = `studio-forge:${o.thread}`;
    let base: ForgeInput | undefined;
    let previous: unknown;
    if (o.project) {
      const row = this.o.store.project(o.project);
      if (!row) return { ok: false, errors: [`There is no project "${o.project}"`] };
      if (checkForge(row.form).project) base = row.form as ForgeInput;
      previous = row.form;
    }
    let context: string;
    try {
      context = forgeContext(base);
    } catch (err) {
      return { ok: false, errors: [(err as Error).message] };
    }
    if (this.sessions.size > 500) this.sessions.clear();
    this.sessions.set(threadId, { ...(base ? { base } : {}), ...(o.project ? { id: o.project } : {}) });

    const r = await this.o.kipora.run(FORGE_ASSISTANT, o.message, { threadId, context });
    const proposal = this.proposals.get(r.id);
    this.proposals.delete(r.id);
    const reply = r.status === "completed" && typeof r.output === "string" ? r.output : null;
    if (!proposal) {
      return { ok: false, errors: [r.status === "completed" ? "The assistant did not propose a schema" : `The assistant could not finish (${r.status}): ${r.error ?? "see the run in the Panel"}`], reply, runId: r.id };
    }
    let id = o.project;
    if (!id) {
      id = this.freeId(kebab(proposal.input.project));
      this.o.store.createProject(id, proposal.input, proposal.input.template ?? "lear-api");
    } else {
      this.o.store.saveProject(id, proposal.input);
    }
    // the next message of this conversation changes the project just made
    this.sessions.set(threadId, { base: proposal.input, id });
    return {
      ok: true, id, created: !o.project, reply, warnings: proposal.warnings, questions: proposal.questions,
      changes: proposal.changes, ...(o.project ? { previous } : {}), runId: r.id,
    };
  }

  private options(row: ProjectRow) {
    const c = checkForge(row.form);
    const template = c.project?.template ?? row.base;
    return { input: row.form, outDir: this.folder(row.id), baseDir: this.o.bases[template], ...(this.o.runner ? { run: this.o.runner } : {}) };
  }

  /** What generating would change, writing nothing. */
  async plan(id: string): Promise<ForgeRunResult> {
    const row = this.o.store.project(id)!;
    return runForge({ ...this.options(row), dryRun: true });
  }

  /** Starts generating in the background. False when it is already running. */
  start(id: string, verify: boolean): boolean {
    if (this.runs.get(id)?.running) return false;
    const row = this.o.store.project(id)!;
    const state: RunState = { running: true, startedAt: new Date().toISOString(), log: [], verify };
    this.runs.set(id, state);
    void runForge({ ...this.options(row), verify, log: (line) => state.log.push(line) })
      .catch((err): ForgeRunResult => ({ ok: false, stage: "done", issues: [], created: false, changes: [], conflicts: 0, message: (err as Error).message }))
      .then((result) => {
        Object.assign(state, { running: false, result, finishedAt: new Date().toISOString() });
        this.o.store.setProjectRun(id, { at: state.finishedAt, verify, ok: result.ok, stage: result.stage, message: result.message ?? null,
          changes: result.changes.filter((c) => c.action !== "unchanged").length, conflicts: result.conflicts, migration: result.migration?.file ?? null,
          tests: result.verify ? (result.verify.ok ? "passed" : "failed") : null });
      });
    return true;
  }

  /** Waits for a running generation (for tests and the CLI). */
  async settled(id: string): Promise<RunState | undefined> {
    while (this.runs.get(id)?.running) await new Promise((r) => setTimeout(r, 20));
    return this.runs.get(id);
  }
}
