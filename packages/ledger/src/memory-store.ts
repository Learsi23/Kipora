import { LocalRunLocks, type KiporaEvent, type RunLock, type RunRecord, type Store } from "./types.ts";

/** Almacenamiento en memoria: para tests y prototipos. Se pierde al cerrar el programa. */
export class MemoryStore implements Store {
  private runs = new Map<string, RunRecord>();
  private events = new Map<string, KiporaEvent[]>();
  private locks = new LocalRunLocks();

  async acquireRunLock(runId: string): Promise<RunLock | null> {
    return this.locks.acquire(runId);
  }

  async createRun(run: RunRecord): Promise<void> {
    if (this.runs.has(run.id)) throw new Error(`El run ${run.id} ya existe`);
    this.runs.set(run.id, structuredClone(run));
  }

  async updateRun(id: string, patch: Partial<Omit<RunRecord, "id">>): Promise<void> {
    const run = this.runs.get(id);
    if (!run) throw new Error(`No existe el run ${id}`);
    Object.assign(run, structuredClone(patch), { updatedAt: new Date().toISOString() });
  }

  async getRun(id: string): Promise<RunRecord | undefined> {
    const run = this.runs.get(id);
    return run ? structuredClone(run) : undefined;
  }

  async appendEvent(event: KiporaEvent): Promise<void> {
    const list = this.events.get(event.runId) ?? [];
    if (list.some((e) => e.seq === event.seq)) {
      throw new Error(`Ya existe el evento ${event.seq} del run ${event.runId} (el ledger es solo-añadir)`);
    }
    list.push(structuredClone(event));
    this.events.set(event.runId, list);
  }

  async listEvents(runId: string): Promise<KiporaEvent[]> {
    return structuredClone(this.events.get(runId) ?? []).sort((a, b) => a.seq - b.seq);
  }

  /** Ids de todos los runs guardados (en orden de creación). */
  runIds(): string[] {
    return [...this.runs.keys()];
  }

  /** SOLO para tests: modifica un evento guardado para comprobar que verify() lo detecta. */
  tamperForTests(runId: string, seq: number, payload: Record<string, unknown>): void {
    const e = this.events.get(runId)?.find((x) => x.seq === seq);
    if (e) e.payload = payload;
  }
}
