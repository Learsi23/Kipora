/**
 * Tipos del Ledger: el "quipu" de Kipora.
 *
 * Todo lo que ocurre en una ejecución (Run) se guarda como un Evento,
 * en orden estricto (seq = 1, 2, 3...). Cada evento lleva el hash del
 * anterior, como los nudos de una cuerda: si alguien cambia un nudo
 * antiguo, toda la cuerda deja de cuadrar.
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
  | "budget.exceeded";

export interface KiporaEvent {
  id: string;
  runId: string;
  seq: number;
  type: EventType;
  payload: Record<string, unknown>;
  at: string; // fecha ISO
  prevHash: string;
  hash: string;
}

export type RunStatus = "running" | "completed" | "failed" | "paused";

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
}

/**
 * Lo que debe saber hacer cualquier almacenamiento (memoria, SQLite, Postgres...).
 * El motor de Kipora solo habla con esta interfaz, nunca con una base de datos concreta.
 */
export interface Store {
  createRun(run: RunRecord): Promise<void>;
  updateRun(id: string, patch: Partial<Omit<RunRecord, "id">>): Promise<void>;
  getRun(id: string): Promise<RunRecord | undefined>;
  /** Añade un evento. Debe fallar si ya existe (runId, seq): el ledger es solo-añadir. */
  appendEvent(event: KiporaEvent): Promise<void>;
  listEvents(runId: string): Promise<KiporaEvent[]>;
}
