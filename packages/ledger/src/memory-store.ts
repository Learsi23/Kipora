import { LocalRunLocks, clampLimit, checkWhere, dot, matchesWhere, sortRows, type MetadataValue, type VectorMatch, type VectorRecord, type VectorStore, type CostQuery, type CostRow, type ListRunsFilter, type KiporaEvent, type RunLock, type RunRecord, type Store } from "./types.ts";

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
      .filter((r) => (!filter.status || r.status === filter.status) && (!filter.agent || r.agent === filter.agent) &&
        (!filter.threadId || r.threadId === filter.threadId) && (!filter.tenantId || r.tenantId === filter.tenantId) &&
        (!filter.resourceId || r.resourceId === filter.resourceId))
      .reverse()
      .slice(0, clampLimit(filter.limit))
      .map((r) => structuredClone(r));
  }

  async listDueRuns(now: string, limit?: number): Promise<RunRecord[]> {
    return [...this.runs.values()]
      .filter((r) => r.status === "waiting" && r.wakeAt && r.wakeAt <= now)
      .sort((a, b) => a.wakeAt!.localeCompare(b.wakeAt!))
      .slice(0, clampLimit(limit))
      .map((r) => structuredClone(r));
  }

  async costReport(q: CostQuery): Promise<CostRow[]> {
    const inRange = (at: string) => (!q.from || at >= q.from) && (!q.to || at < q.to);
    const rows = new Map<string, CostRow>();
    const add = (key: string, cost: number, tin: number, tout: number) => {
      const r = rows.get(key) ?? { key, costUsd: 0, count: 0, tokensIn: 0, tokensOut: 0 };
      r.costUsd += cost; r.count++; r.tokensIn += tin; r.tokensOut += tout;
      rows.set(key, r);
    };
    const tenantOk = (r?: RunRecord) => !q.tenantId || r?.tenantId === q.tenantId;
    if (q.groupBy === "model") {
      for (const [runId, list] of this.events) {
        if (!tenantOk(this.runs.get(runId))) continue;
        for (const e of list) {
          if (e.type !== "model.responded" || !inRange(e.at)) continue;
          add(String(e.payload.model), Number(e.payload.costUsd ?? 0), Number(e.payload.tokensIn ?? 0), Number(e.payload.tokensOut ?? 0));
        }
      }
    } else {
      for (const r of this.runs.values()) {
        if (!inRange(r.createdAt) || !tenantOk(r)) continue;
        const key = q.groupBy === "day" ? r.createdAt.slice(0, 10) : q.groupBy === "tenant" ? r.tenantId ?? "" : r.agent;
        add(key, r.costUsd, r.tokensIn, r.tokensOut);
      }
    }
    return sortRows([...rows.values()], q.groupBy);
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

/** In-memory vector store: for tests, prototypes and small knowledge bases. */
export class MemoryVectorStore implements VectorStore {
  private records = new Map<string, VectorRecord>();

  async upsert(records: VectorRecord[]): Promise<void> {
    for (const r of records) this.records.set(`${r.namespace}\u0000${r.id}`, structuredClone(r));
  }

  async search(namespace: string, embedding: number[], k: number, where?: Record<string, MetadataValue>): Promise<VectorMatch[]> {
    checkWhere(where);
    return [...this.records.values()]
      .filter((r) => r.namespace === namespace && matchesWhere(r.metadata, where))
      .map((r) => ({ id: r.id, text: r.text, metadata: structuredClone(r.metadata), score: dot(r.embedding, embedding) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(1, k));
  }

  async delete(namespace: string, where?: Record<string, MetadataValue>): Promise<number> {
    checkWhere(where);
    let n = 0;
    for (const [key, r] of this.records) {
      if (r.namespace === namespace && matchesWhere(r.metadata, where)) {
        this.records.delete(key);
        n++;
      }
    }
    return n;
  }

  async count(namespace: string): Promise<number> {
    return [...this.records.values()].filter((r) => r.namespace === namespace).length;
  }
}
