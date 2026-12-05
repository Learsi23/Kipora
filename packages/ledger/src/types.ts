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
  | "budget.exceeded";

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
}

export interface CostQuery {
  groupBy: "day" | "agent" | "model";
  /** ISO dates; runs (or model calls) with createdAt/at in [from, to). */
  from?: string;
  to?: string;
}

export interface CostRow {
  /** The day (YYYY-MM-DD, UTC), the agent name or the model ref. */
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
