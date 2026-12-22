/**
 * Ledger types: Kipora's "quipu".
 *
 * Everything that happens in an execution (Run) is stored as an Event,
 * in strict order (seq = 1, 2, 3...). Each event carries the hash of the
 * previous one, like the knots on a cord: if someone changes an old knot,
 * the whole cord stops adding up.
 */

export type EventType =
  | "run.started"
  | "run.completed"
  | "run.failed"
  | "run.paused"
  | "run.resumed"
  | "model.requested"
  | "model.responded"
  | "model.failed"
  | "model.escalated"
  | "tool.called"
  | "tool.completed"
  | "tool.failed"
  | "tool.blocked"
  | "approval.requested"
  | "approval.granted"
  | "approval.denied"
  | "notification.sent"
  | "notification.failed"
  | "step.started"
  | "step.completed"
  | "step.failed"
  | "sleep.started"
  | "sleep.finished"
  | "signal.waiting"
  | "signal.received"
  | "signal.timeout"
  | "child.started"
  | "child.finished"
  | "budget.exceeded"
  | "run.signed"
  | "subject.erased"
  | "audit.recorded";

export interface KiporaEvent {
  id: string;
  runId: string;
  seq: number;
  type: EventType;
  payload: Record<string, unknown>;
  at: string; // ISO date
  prevHash: string;
  hash: string;
}

/** "paused": needs a human. "waiting": a workflow waits for a timer, a signal or a child run. */
export type RunStatus = "running" | "completed" | "failed" | "paused" | "waiting";

export interface RunRecord {
  id: string;
  agent: string;
  status: RunStatus;
  input: unknown;
  output: unknown;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  createdAt: string;
  updatedAt: string;
  /** When a "waiting" run must be woken up (ISO), or null if only a signal or child can wake it. */
  wakeAt?: string | null;
  /** Conversation this run belongs to (runs with the same threadId share history). */
  threadId?: string | null;
  /** Customer company this run belongs to (multi-tenant). null = single-tenant use. */
  tenantId?: string | null;
  /**
   * Person the run is about (a customer id...). With an encrypted store and subject keys it is stored as an
   * opaque reference ("sub:..."), so the database never holds the raw id and erasure leaves nothing to link.
   */
  resourceId?: string | null;
}

/**
 * What any storage backend must do (memory, SQLite, Postgres...).
 * Kipora's engine only talks to this interface, never to a specific database.
 */
export interface Store {
  createRun(run: RunRecord): Promise<void>;
  updateRun(id: string, patch: Partial<Omit<RunRecord, "id">>): Promise<void>;
  getRun(id: string): Promise<RunRecord | undefined>;
  /** Appends an event. Must fail if (runId, seq) already exists: the ledger is append-only. */
  appendEvent(event: KiporaEvent): Promise<void>;
  listEvents(runId: string): Promise<KiporaEvent[]>;
  /**
   * Optional: exclusive lock on a run, so two executions of the same run never overlap.
   * Returns null if someone else holds it.
   */
  acquireRunLock?(runId: string): Promise<RunLock | null>;
  /**
   * Optional: how many "tool.called" events for this tool exist, across ALL runs, with `at >= since`
   * (ISO string). Used by the rateLimit tool policy; without it Kipora counts in-process only.
   */
  countToolCalls?(tool: string, since: string): Promise<number>;
  /** Optional: runs, newest first. Used to list pending approvals and by the HTTP API. */
  listRuns?(filter?: ListRunsFilter): Promise<RunRecord[]>;
  /** Optional: "waiting" runs whose wakeAt is <= now (ISO), oldest first. Used by the workflow scheduler. */
  listDueRuns?(now: string, limit?: number): Promise<RunRecord[]>;
  /** Optional: spend grouped by day, agent or model. Used by the cost panel. */
  costReport?(query: CostQuery): Promise<CostRow[]>;
  /** Set by stores with per-person keys: the Ledger adds a random salt to every event (see encryptedStore). */
  saltEvents?: boolean;
  /** Optional (per-person keys): the opaque reference stored instead of a resourceId. */
  subjectRef?(resourceId: string, tenantId?: string | null): Promise<string>;
  /** Optional (per-person keys): deletes the person's key, so their personal data can never be read again. */
  eraseSubject?(resourceId: string, tenantId?: string | null): Promise<{ ref: string; erased: boolean }>;
}

export interface CostQuery {
  groupBy: "day" | "agent" | "model" | "tenant";
  /** Only this tenant's runs. */
  tenantId?: string;
  /** ISO dates; runs (or model calls) with createdAt/at in [from, to). */
  from?: string;
  to?: string;
}

export interface CostRow {
  /** The day (YYYY-MM-DD, UTC), the agent name, the model ref or the tenant ("" = no tenant). */
  key: string;
  costUsd: number;
  /** Runs (day, agent) or model calls (model). */
  count: number;
  tokensIn: number;
  tokensOut: number;
}

export interface ListRunsFilter {
  status?: RunStatus;
  agent?: string;
  threadId?: string;
  tenantId?: string;
  resourceId?: string;
  /** Default 50, maximum 500. */
  limit?: number;
}

export function clampLimit(limit?: number): number {
  return Math.min(Math.max(Math.trunc(limit ?? 50), 1), 500);
}

export interface RunLock {
  release(): Promise<void>;
}

/** In-process lock table, shared by the stores that cannot lock across processes (memory, SQLite). */
export class LocalRunLocks {
  private held = new Set<string>();

  acquire(runId: string): RunLock | null {
    if (this.held.has(runId)) return null;
    this.held.add(runId);
    return { release: async () => void this.held.delete(runId) };
  }
}

/** Days in date order; agents and models by spend (highest first). */
export function sortRows(rows: CostRow[], groupBy: CostQuery["groupBy"]): CostRow[] {
  return rows.sort((a, b) => groupBy === "day" ? a.key.localeCompare(b.key) : b.costUsd - a.costUsd || a.key.localeCompare(b.key));
}

// ---------------------------------------------------------------------------
//  Vector storage (Phase 3): the memory and the knowledge bases.
//  Unlike the ledger it is mutable on purpose: knowledge gets updated and memories must be forgettable.
// ---------------------------------------------------------------------------

export type MetadataValue = string | number | boolean;

export interface VectorRecord {
  id: string;
  /** Separates knowledge bases and users ("docs", "memory:customer-42"...). */
  namespace: string;
  text: string;
  /** Normalized (length 1) by the knowledge base, so the dot product is the cosine similarity. */
  embedding: number[];
  metadata: Record<string, MetadataValue>;
  createdAt: string;
}

export interface VectorMatch {
  id: string;
  text: string;
  metadata: Record<string, MetadataValue>;
  /** Cosine similarity, -1..1 (higher = closer). */
  score: number;
}

export interface VectorStore {
  /** Inserts or replaces (same namespace + id). */
  upsert(records: VectorRecord[]): Promise<void>;
  /** The k closest records in the namespace; `where` filters on metadata (exact match). */
  search(namespace: string, embedding: number[], k: number, where?: Record<string, MetadataValue>): Promise<VectorMatch[]>;
  /** Deletes the matching records (all of the namespace if `where` is omitted). Returns how many. */
  delete(namespace: string, where?: Record<string, MetadataValue>): Promise<number>;
  count(namespace: string): Promise<number>;
}

export function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) s += a[i]! * b[i]!;
  return s;
}

export function matchesWhere(metadata: Record<string, MetadataValue>, where?: Record<string, MetadataValue>): boolean {
  return !where || Object.entries(where).every(([k, v]) => metadata[k] === v);
}

/** Keys allowed in `where` (they end up in SQL as JSON paths). */
export function checkWhere(where?: Record<string, MetadataValue>): void {
  for (const k of Object.keys(where ?? {})) {
    if (!/^[A-Za-z0-9_]{1,64}$/.test(k)) throw new Error(`Invalid metadata key "${k}": use letters, digits or _`);
  }
}
