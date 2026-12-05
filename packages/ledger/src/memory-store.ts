import { LocalRunLocks, clampLimit, type ListRunsFilter, type KiporaEvent, type RunLock, type RunRecord, type Store } from "./types.ts";

/** In-memory store: for tests and prototypes. Everything is lost when the process exits. */
export class MemoryStore implements Store {
  private runs = new Map<string, RunRecord>();
  private events = new Map<string, KiporaEvent[]>();
  private locks = new LocalRunLocks();

  async acquireRunLock(runId: string): Promise<RunLock | null> {
    return this.locks.acquire(runId);
  }

  async createRun(run: RunRecord): Promise<void> {
    if (this.runs.has(run.id)) throw new Error(`Run ${run.id} already exists`);
    this.runs.set(run.id, structuredClone(run));
  }

  async updateRun(id: string, patch: Partial<Omit<RunRecord, "id">>): Promise<void> {
    const run = this.runs.get(id);
    if (!run) throw new Error(`Run ${id} does not exist`);
    Object.assign(run, structuredClone(patch), { updatedAt: new Date().toISOString() });
  }

  async getRun(id: string): Promise<RunRecord | undefined> {
    const run = this.runs.get(id);
    return run ? structuredClone(run) : undefined;
  }

  async appendEvent(event: KiporaEvent): Promise<void> {
    const list = this.events.get(event.runId) ?? [];
    if (list.some((e) => e.seq === event.seq)) {
      throw new Error(`Event ${event.seq} of run ${event.runId} already exists (the ledger is append-only)`);
    }
    list.push(structuredClone(event));
    this.events.set(event.runId, list);
  }

  async listEvents(runId: string): Promise<KiporaEvent[]> {
    return structuredClone(this.events.get(runId) ?? []).sort((a, b) => a.seq - b.seq);
  }

  async countToolCalls(tool: string, since: string): Promise<number> {
    let n = 0;
    for (const list of this.events.values()) {
      for (const e of list) if (e.type === "tool.called" && e.payload.tool === tool && e.at >= since) n++;
    }
    return n;
  }

  async listRuns(filter: ListRunsFilter = {}): Promise<RunRecord[]> {
    return [...this.runs.values()]
      .filter((r) => (!filter.status || r.status === filter.status) && (!filter.agent || r.agent === filter.agent))
      .reverse()
      .slice(0, clampLimit(filter.limit))
      .map((r) => structuredClone(r));
  }

  /** Ids of every stored run (in creation order). */
  runIds(): string[] {
    return [...this.runs.keys()];
  }

  /** TESTS ONLY: modifies a stored event to check that verify() detects it. */
  tamperForTests(runId: string, seq: number, payload: Record<string, unknown>): void {
    const e = this.events.get(runId)?.find((x) => x.seq === seq);
    if (e) e.payload = payload;
  }
}
