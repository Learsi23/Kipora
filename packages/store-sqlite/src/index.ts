import { DatabaseSync } from "node:sqlite";
import { LocalRunLocks, clampLimit, sortRows, type CostQuery, type CostRow, type ListRunsFilter, type KiporaEvent, type RunLock, type RunRecord, type Store } from "@kipora/ledger";

/**
 * SQLite store using Node's built-in module (node:sqlite).
 * Nothing else to install: the database is a single file.
 *
 * The key part: TRIGGERS stop events from being modified or deleted.
 * Even if someone with access to the file runs an UPDATE, SQLite rejects it.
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

      -- For the rateLimit tool policy: recent calls of one tool across all runs.
      CREATE INDEX IF NOT EXISTS events_tool_calls_idx ON events (json_extract(payload, '$.tool'), at)
        WHERE type = 'tool.called';

      CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events
      BEGIN SELECT RAISE(ABORT, 'Kipora ledger is append-only: events cannot be modified'); END;

      CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events
      BEGIN SELECT RAISE(ABORT, 'Kipora ledger is append-only: events cannot be deleted'); END;
    `);
    // Phase 2, part 3: wake time of waiting workflows (older databases get the column added).
    const cols = this.db.prepare("PRAGMA table_info(runs)").all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "wake_at")) this.db.exec("ALTER TABLE runs ADD COLUMN wake_at TEXT");
    this.db.exec("CREATE INDEX IF NOT EXISTS runs_wake_idx ON runs (status, wake_at)");
  }

  async createRun(run: RunRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO runs (id, agent, status, input, output, cost_usd, tokens_in, tokens_out, created_at, updated_at, wake_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(run.id, run.agent, run.status, JSON.stringify(run.input), JSON.stringify(run.output ?? null),
        run.costUsd, run.tokensIn, run.tokensOut, run.createdAt, run.updatedAt, run.wakeAt ?? null);
  }

  async updateRun(id: string, patch: Partial<Omit<RunRecord, "id">>): Promise<void> {
    const columns: Record<string, string> = {
      agent: "agent", status: "status", input: "input", output: "output", costUsd: "cost_usd",
      tokensIn: "tokens_in", tokensOut: "tokens_out", createdAt: "created_at", wakeAt: "wake_at",
    };
    const sets: string[] = [];
    const values: Array<string | number | null> = [];
    for (const [key, value] of Object.entries(patch)) {
      const col = columns[key];
      if (!col) continue;
      sets.push(`${col} = ?`);
      values.push(key === "input" || key === "output" ? JSON.stringify(value ?? null) : ((value ?? null) as string | number | null));
    }
    sets.push("updated_at = ?");
    values.push(new Date().toISOString());
    this.db.prepare(`UPDATE runs SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
  }

  async getRun(id: string): Promise<RunRecord | undefined> {
    const row = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as Record<string, any> | undefined;
    return row ? toRun(row) : undefined;
  }

  async listRuns(filter: ListRunsFilter = {}): Promise<RunRecord[]> {
    const rows = this.db
      .prepare(`SELECT * FROM runs WHERE (?1 IS NULL OR status = ?1) AND (?2 IS NULL OR agent = ?2)
                ORDER BY created_at DESC, rowid DESC LIMIT ?3`)
      .all(filter.status ?? null, filter.agent ?? null, clampLimit(filter.limit)) as Record<string, any>[];
    return rows.map(toRun);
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

  async countToolCalls(tool: string, since: string): Promise<number> {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM events WHERE type = 'tool.called' AND json_extract(payload, '$.tool') = ? AND at >= ?`)
      .get(tool, since) as { n: number };
    return Number(row.n);
  }

  async listDueRuns(now: string, limit?: number): Promise<RunRecord[]> {
    const rows = this.db
      .prepare("SELECT * FROM runs WHERE status = 'waiting' AND wake_at IS NOT NULL AND wake_at <= ? ORDER BY wake_at LIMIT ?")
      .all(now, clampLimit(limit)) as Record<string, any>[];
    return rows.map(toRun);
  }

  async costReport(q: CostQuery): Promise<CostRow[]> {
    const range = [q.from ?? null, q.to ?? null];
    const rows = q.groupBy === "model"
      ? this.db.prepare(`SELECT json_extract(payload, '$.model') AS key, SUM(COALESCE(json_extract(payload, '$.costUsd'), 0)) AS cost,
            COUNT(*) AS n, SUM(COALESCE(json_extract(payload, '$.tokensIn'), 0)) AS tin, SUM(COALESCE(json_extract(payload, '$.tokensOut'), 0)) AS tout
          FROM events WHERE type = 'model.responded' AND (?1 IS NULL OR at >= ?1) AND (?2 IS NULL OR at < ?2) GROUP BY key`).all(...range)
      : this.db.prepare(`SELECT ${q.groupBy === "day" ? "substr(created_at, 1, 10)" : "agent"} AS key, SUM(cost_usd) AS cost, COUNT(*) AS n,
            SUM(tokens_in) AS tin, SUM(tokens_out) AS tout
          FROM runs WHERE (?1 IS NULL OR created_at >= ?1) AND (?2 IS NULL OR created_at < ?2) GROUP BY key`).all(...range);
    return sortRows((rows as Record<string, any>[]).map(toCostRow), q.groupBy);
  }

  /** Direct database access (for example, to check in tests that the triggers work). */
  get raw(): DatabaseSync {
    return this.db;
  }

  close(): void {
    this.db.close();
  }
}

function toRun(row: Record<string, any>): RunRecord {
  return {
    id: row.id, agent: row.agent, status: row.status,
    input: JSON.parse(row.input), output: row.output == null ? null : JSON.parse(row.output),
    costUsd: row.cost_usd, tokensIn: row.tokens_in, tokensOut: row.tokens_out,
    createdAt: row.created_at, updatedAt: row.updated_at, wakeAt: row.wake_at ?? null,
  };
}

function toCostRow(r: Record<string, any>): CostRow {
  return { key: String(r.key), costUsd: Number(r.cost ?? 0), count: Number(r.n), tokensIn: Number(r.tin ?? 0), tokensOut: Number(r.tout ?? 0) };
}

export function sqliteStore(path?: string): SqliteStore {
  return new SqliteStore(path);
}
