import { DatabaseSync } from "node:sqlite";
import { LocalRunLocks, checkWhere, clampLimit, sortRows, type MetadataValue, type SubjectKeyRow, type SubjectKeyStore, type VectorMatch, type VectorRecord, type VectorStore, type CostQuery, type CostRow, type ListRunsFilter, type KiporaEvent, type RunLock, type RunRecord, type Store } from "@kipora/ledger";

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
    if (!cols.some((c) => c.name === "thread_id")) this.db.exec("ALTER TABLE runs ADD COLUMN thread_id TEXT");
    // Phase 4: tenants and data subjects.
    if (!cols.some((c) => c.name === "tenant_id")) this.db.exec("ALTER TABLE runs ADD COLUMN tenant_id TEXT");
    if (!cols.some((c) => c.name === "resource_id")) this.db.exec("ALTER TABLE runs ADD COLUMN resource_id TEXT");
    this.db.exec(`CREATE INDEX IF NOT EXISTS runs_wake_idx ON runs (status, wake_at);
      CREATE INDEX IF NOT EXISTS runs_thread_idx ON runs (thread_id, created_at);
      CREATE INDEX IF NOT EXISTS runs_tenant_idx ON runs (tenant_id, created_at);
      CREATE INDEX IF NOT EXISTS runs_resource_idx ON runs (resource_id)`);
  }

  async createRun(run: RunRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO runs (id, agent, status, input, output, cost_usd, tokens_in, tokens_out, created_at, updated_at, wake_at, thread_id, tenant_id, resource_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(run.id, run.agent, run.status, JSON.stringify(run.input), JSON.stringify(run.output ?? null),
        run.costUsd, run.tokensIn, run.tokensOut, run.createdAt, run.updatedAt, run.wakeAt ?? null, run.threadId ?? null,
        run.tenantId ?? null, run.resourceId ?? null);
  }

  async updateRun(id: string, patch: Partial<Omit<RunRecord, "id">>): Promise<void> {
    const columns: Record<string, string> = {
      agent: "agent", status: "status", input: "input", output: "output", costUsd: "cost_usd",
      tokensIn: "tokens_in", tokensOut: "tokens_out", createdAt: "created_at", wakeAt: "wake_at", threadId: "thread_id",
      tenantId: "tenant_id", resourceId: "resource_id",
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
      .prepare(`SELECT * FROM runs WHERE (?1 IS NULL OR status = ?1) AND (?2 IS NULL OR agent = ?2) AND (?4 IS NULL OR thread_id = ?4)
                  AND (?5 IS NULL OR tenant_id = ?5) AND (?6 IS NULL OR resource_id = ?6)
                ORDER BY created_at DESC, rowid DESC LIMIT ?3`)
      .all(filter.status ?? null, filter.agent ?? null, clampLimit(filter.limit), filter.threadId ?? null,
        filter.tenantId ?? null, filter.resourceId ?? null) as Record<string, any>[];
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
    const args = [q.from ?? null, q.to ?? null, q.tenantId ?? null];
    const key = q.groupBy === "day" ? "substr(created_at, 1, 10)" : q.groupBy === "tenant" ? "COALESCE(tenant_id, '')" : "agent";
    const rows = q.groupBy === "model"
      ? this.db.prepare(`SELECT json_extract(e.payload, '$.model') AS key, SUM(COALESCE(json_extract(e.payload, '$.costUsd'), 0)) AS cost,
            COUNT(*) AS n, SUM(COALESCE(json_extract(e.payload, '$.tokensIn'), 0)) AS tin, SUM(COALESCE(json_extract(e.payload, '$.tokensOut'), 0)) AS tout
          FROM events e JOIN runs r ON r.id = e.run_id
          WHERE e.type = 'model.responded' AND (?1 IS NULL OR e.at >= ?1) AND (?2 IS NULL OR e.at < ?2) AND (?3 IS NULL OR r.tenant_id = ?3)
          GROUP BY key`).all(...args)
      : this.db.prepare(`SELECT ${key} AS key, SUM(cost_usd) AS cost, COUNT(*) AS n, SUM(tokens_in) AS tin, SUM(tokens_out) AS tout
          FROM runs WHERE (?1 IS NULL OR created_at >= ?1) AND (?2 IS NULL OR created_at < ?2) AND (?3 IS NULL OR tenant_id = ?3)
          GROUP BY key`).all(...args);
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
    createdAt: row.created_at, updatedAt: row.updated_at, wakeAt: row.wake_at ?? null, threadId: row.thread_id ?? null,
    tenantId: row.tenant_id ?? null, resourceId: row.resource_id ?? null,
  };
}

function toCostRow(r: Record<string, any>): CostRow {
  return { key: String(r.key), costUsd: Number(r.cost ?? 0), count: Number(r.n), tokensIn: Number(r.tin ?? 0), tokensOut: Number(r.tout ?? 0) };
}

export function sqliteVectorStore(path?: string): SqliteVectorStore {
  return new SqliteVectorStore(path);
}

export function sqliteStore(path?: string): SqliteStore {
  return new SqliteStore(path);
}

/**
 * SQLite vector store. Embeddings are stored as float32 blobs and compared in JavaScript (exact search):
 * fine up to some tens of thousands of chunks per namespace.
 */
export class SqliteVectorStore implements VectorStore {
  private db: DatabaseSync;

  constructor(pathOrDb: string | DatabaseSync = ":memory:") {
    this.db = typeof pathOrDb === "string" ? new DatabaseSync(pathOrDb) : pathOrDb;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS vectors (
        namespace  TEXT NOT NULL,
        id         TEXT NOT NULL,
        text       TEXT NOT NULL,
        embedding  BLOB NOT NULL,
        metadata   TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (namespace, id)
      )`);
  }

  async upsert(records: VectorRecord[]): Promise<void> {
    const stmt = this.db.prepare(`INSERT INTO vectors (namespace, id, text, embedding, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (namespace, id) DO UPDATE SET text = excluded.text, embedding = excluded.embedding, metadata = excluded.metadata, created_at = excluded.created_at`);
    this.db.exec("BEGIN");
    try {
      for (const r of records) {
        stmt.run(r.namespace, r.id, r.text, new Uint8Array(new Float32Array(r.embedding).buffer), JSON.stringify(r.metadata), r.createdAt);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  async search(namespace: string, embedding: number[], k: number, where?: Record<string, MetadataValue>): Promise<VectorMatch[]> {
    const { sql, params } = whereSql(where);
    const rows = this.db.prepare(`SELECT id, text, embedding, metadata FROM vectors WHERE namespace = ?${sql}`).all(namespace, ...params) as any[];
    const q = new Float32Array(embedding);
    return rows
      .map((r) => {
        const buf = r.embedding as Uint8Array;
        const v = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
        let s = 0;
        for (let i = 0; i < Math.min(v.length, q.length); i++) s += v[i]! * q[i]!;
        return { id: r.id, text: r.text, metadata: JSON.parse(r.metadata), score: s };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(1, k));
  }

  async delete(namespace: string, where?: Record<string, MetadataValue>): Promise<number> {
    const { sql, params } = whereSql(where);
    return Number(this.db.prepare(`DELETE FROM vectors WHERE namespace = ?${sql}`).run(namespace, ...params).changes);
  }

  async count(namespace: string): Promise<number> {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM vectors WHERE namespace = ?").get(namespace) as { n: number }).n);
  }
}

function whereSql(where?: Record<string, MetadataValue>): { sql: string; params: Array<string | number> } {
  checkWhere(where);
  const entries = Object.entries(where ?? {});
  return {
    sql: entries.map(([k]) => ` AND json_extract(metadata, '$.${k}') = ?`).join(""),
    params: entries.map(([, v]) => (typeof v === "boolean" ? (v ? 1 : 0) : v)),
  };
}

/**
 * Per-person keys in SQLite (GDPR erasure with encryptedStore(..., { subjects })). Deleting a row is the erasure,
 * so this table, unlike the ledger, allows DELETE. Pass the same file as the store, or a separate one.
 */
export class SqliteSubjectKeyStore implements SubjectKeyStore {
  private db: DatabaseSync;

  constructor(pathOrDb: string | DatabaseSync = ":memory:") {
    this.db = typeof pathOrDb === "string" ? new DatabaseSync(pathOrDb) : pathOrDb;
    this.db.exec(`CREATE TABLE IF NOT EXISTS subject_keys (ref TEXT PRIMARY KEY, wrapped_key TEXT NOT NULL, created_at TEXT NOT NULL)`);
  }

  async get(ref: string): Promise<SubjectKeyRow | undefined> {
    const r = this.db.prepare("SELECT * FROM subject_keys WHERE ref = ?").get(ref) as Record<string, string> | undefined;
    return r ? { ref: r.ref!, wrappedKey: r.wrapped_key!, createdAt: r.created_at! } : undefined;
  }

  async create(row: SubjectKeyRow): Promise<SubjectKeyRow> {
    this.db.prepare("INSERT OR IGNORE INTO subject_keys (ref, wrapped_key, created_at) VALUES (?, ?, ?)").run(row.ref, row.wrappedKey, row.createdAt);
    return (await this.get(row.ref))!;
  }

  async delete(ref: string): Promise<boolean> {
    return Number(this.db.prepare("DELETE FROM subject_keys WHERE ref = ?").run(ref).changes) > 0;
  }
}

export function sqliteSubjectKeys(pathOrDb?: string | DatabaseSync): SqliteSubjectKeyStore {
  return new SqliteSubjectKeyStore(pathOrDb);
}
