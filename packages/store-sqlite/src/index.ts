import { DatabaseSync } from "node:sqlite";
import { LocalRunLocks, type KiporaEvent, type RunLock, type RunRecord, type Store } from "@kipora/ledger";

/**
 * Almacenamiento en SQLite usando el módulo integrado de Node (node:sqlite).
 * No necesita instalar nada más: la base de datos es un solo archivo.
 *
 * Lo importante: los TRIGGERS impiden modificar o borrar eventos.
 * Aunque alguien tenga acceso al archivo y lance un UPDATE, SQLite lo rechaza.
 */
export class SqliteStore implements Store {
  private db: DatabaseSync;
  // Only protects within this process. For several processes, use @kipora/store-postgres.
  private locks = new LocalRunLocks();

  async acquireRunLock(runId: string): Promise<RunLock | null> {
    return this.locks.acquire(runId);
  }

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS runs (
        id          TEXT PRIMARY KEY,
        agent       TEXT NOT NULL,
        status      TEXT NOT NULL,
        input       TEXT NOT NULL,
        output      TEXT,
        cost_usd    REAL NOT NULL DEFAULT 0,
        tokens_in   INTEGER NOT NULL DEFAULT 0,
        tokens_out  INTEGER NOT NULL DEFAULT 0,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS events (
        id        TEXT PRIMARY KEY,
        run_id    TEXT NOT NULL REFERENCES runs(id),
        seq       INTEGER NOT NULL,
        type      TEXT NOT NULL,
        payload   TEXT NOT NULL,
        at        TEXT NOT NULL,
        prev_hash TEXT NOT NULL,
        hash      TEXT NOT NULL,
        UNIQUE (run_id, seq)
      );

      CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events
      BEGIN SELECT RAISE(ABORT, 'El ledger es solo-añadir: no se pueden modificar eventos'); END;

      CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events
      BEGIN SELECT RAISE(ABORT, 'El ledger es solo-añadir: no se pueden borrar eventos'); END;
    `);
  }

  async createRun(run: RunRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO runs (id, agent, status, input, output, cost_usd, tokens_in, tokens_out, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(run.id, run.agent, run.status, JSON.stringify(run.input), JSON.stringify(run.output ?? null),
        run.costUsd, run.tokensIn, run.tokensOut, run.createdAt, run.updatedAt);
  }

  async updateRun(id: string, patch: Partial<Omit<RunRecord, "id">>): Promise<void> {
    const columns: Record<string, string> = {
      agent: "agent", status: "status", input: "input", output: "output", costUsd: "cost_usd",
      tokensIn: "tokens_in", tokensOut: "tokens_out", createdAt: "created_at",
    };
    const sets: string[] = [];
    const values: Array<string | number | null> = [];
    for (const [key, value] of Object.entries(patch)) {
      const col = columns[key];
      if (!col) continue;
      sets.push(`${col} = ?`);
      values.push(key === "input" || key === "output" ? JSON.stringify(value ?? null) : (value as string | number));
    }
    sets.push("updated_at = ?");
    values.push(new Date().toISOString());
    this.db.prepare(`UPDATE runs SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
  }

  async getRun(id: string): Promise<RunRecord | undefined> {
    const row = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as Record<string, any> | undefined;
    if (!row) return undefined;
    return {
      id: row.id, agent: row.agent, status: row.status,
      input: JSON.parse(row.input), output: row.output == null ? null : JSON.parse(row.output),
      costUsd: row.cost_usd, tokensIn: row.tokens_in, tokensOut: row.tokens_out,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }

  async appendEvent(e: KiporaEvent): Promise<void> {
    this.db
      .prepare(`INSERT INTO events (id, run_id, seq, type, payload, at, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(e.id, e.runId, e.seq, e.type, JSON.stringify(e.payload), e.at, e.prevHash, e.hash);
  }

  async listEvents(runId: string): Promise<KiporaEvent[]> {
    const rows = this.db.prepare("SELECT * FROM events WHERE run_id = ? ORDER BY seq").all(runId) as Record<string, any>[];
    return rows.map((r) => ({
      id: r.id, runId: r.run_id, seq: r.seq, type: r.type, payload: JSON.parse(r.payload),
      at: r.at, prevHash: r.prev_hash, hash: r.hash,
    }));
  }

  /** Acceso directo a la base de datos (por ejemplo, para comprobar en tests que los triggers funcionan). */
  get raw(): DatabaseSync {
    return this.db;
  }

  close(): void {
    this.db.close();
  }
}

export function sqliteStore(path?: string): SqliteStore {
  return new SqliteStore(path);
}
