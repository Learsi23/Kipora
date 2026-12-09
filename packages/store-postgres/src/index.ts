import pg from "pg";
import { checkWhere, clampLimit, sortRows, type MetadataValue, type SubjectKeyRow, type SubjectKeyStore, type VectorMatch, type VectorRecord, type VectorStore, type CostQuery, type CostRow, type KiporaEvent, type ListRunsFilter, type RunLock, type RunRecord, type Store } from "@kipora/ledger";
import { SCHEMA_SQL, grantsSql } from "./schema.ts";

export { SCHEMA_SQL, grantsSql } from "./schema.ts";

/**
 * A pool that survives a database restart. pg emits "error" on the pool when an IDLE
 * connection dies (Postgres restarted, a failover, an admin killed the session); with no
 * listener Node turns that into an uncaught exception and the whole server exits. The pool
 * already drops the broken connection and opens a new one on the next query, so logging is
 * all that is needed. A pool passed in by the caller keeps its own listener if it has one.
 */
function poolFrom(connection: string | pg.Pool | pg.PoolConfig): pg.Pool {
  const pool = connection instanceof pg.Pool ? connection : new pg.Pool(typeof connection === "string" ? { connectionString: connection } : connection);
  if (pool.listenerCount("error") === 0) {
    pool.on("error", (err) => console.warn(`[kipora] a Postgres connection was closed (${err.message}); it will be replaced on the next query.`));
  }
  return pool;
}

/**
 * Kipora store backed by Postgres.
 *
 * Compared to SQLite it allows several processes/servers at once:
 *  - the ledger is protected by triggers AND by permissions (the app role cannot UPDATE/DELETE events),
 *  - acquireRunLock() uses a Postgres advisory lock, so two processes can never execute the same run.
 *
 * Create the tables first with migrate() (or `pnpm db:migrate`), using an admin connection.
 */
export class PostgresStore implements Store {
  readonly pool: pg.Pool;

  constructor(connection: string | pg.PoolConfig) {
    this.pool = poolFrom(connection);
  }

  async createRun(run: RunRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO kipora_runs (id, agent, status, input, output, cost_usd, tokens_in, tokens_out, created_at, updated_at, wake_at, thread_id, tenant_id, resource_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [run.id, run.agent, run.status, json(run.input), json(run.output ?? null), run.costUsd, run.tokensIn, run.tokensOut,
        run.createdAt, run.updatedAt, run.wakeAt ?? null, run.threadId ?? null, run.tenantId ?? null, run.resourceId ?? null],
    );
  }

  async updateRun(id: string, patch: Partial<Omit<RunRecord, "id">>): Promise<void> {
    const columns: Record<string, string> = {
      agent: "agent", status: "status", input: "input", output: "output", costUsd: "cost_usd",
      tokensIn: "tokens_in", tokensOut: "tokens_out", createdAt: "created_at", wakeAt: "wake_at", threadId: "thread_id",
      tenantId: "tenant_id", resourceId: "resource_id",
    };
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [key, value] of Object.entries(patch)) {
      const col = columns[key];
      if (!col) continue;
      values.push(key === "input" || key === "output" ? json(value ?? null) : value ?? null);
      sets.push(`${col} = $${values.length}`);
    }
    values.push(new Date().toISOString());
    sets.push(`updated_at = $${values.length}`);
    values.push(id);
    await this.pool.query(`UPDATE kipora_runs SET ${sets.join(", ")} WHERE id = $${values.length}`, values);
  }

  async getRun(id: string): Promise<RunRecord | undefined> {
    const { rows } = await this.pool.query("SELECT * FROM kipora_runs WHERE id = $1", [id]);
    return rows[0] ? toRun(rows[0]) : undefined;
  }

  async listRuns(filter: ListRunsFilter = {}): Promise<RunRecord[]> {
    const { rows } = await this.pool.query(
      `SELECT * FROM kipora_runs WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR agent = $2)
         AND ($4::text IS NULL OR thread_id = $4) AND ($5::text IS NULL OR tenant_id = $5) AND ($6::text IS NULL OR resource_id = $6)
       ORDER BY created_at DESC LIMIT $3`,
      [filter.status ?? null, filter.agent ?? null, clampLimit(filter.limit), filter.threadId ?? null, filter.tenantId ?? null, filter.resourceId ?? null],
    );
    return rows.map(toRun);
  }

  async appendEvent(e: KiporaEvent): Promise<void> {
    await this.pool.query(
      `INSERT INTO kipora_events (id, run_id, seq, type, payload, at, prev_hash, hash) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [e.id, e.runId, e.seq, e.type, json(e.payload), e.at, e.prevHash, e.hash],
    );
  }

  async listEvents(runId: string): Promise<KiporaEvent[]> {
    const { rows } = await this.pool.query("SELECT * FROM kipora_events WHERE run_id = $1 ORDER BY seq", [runId]);
    return rows.map((r) => ({
      id: r.id, runId: r.run_id, seq: r.seq, type: r.type, payload: r.payload,
      at: r.at, prevHash: r.prev_hash, hash: r.hash,
    }));
  }

  async countToolCalls(tool: string, since: string): Promise<number> {
    const { rows } = await this.pool.query(
      "SELECT COUNT(*)::int AS n FROM kipora_events WHERE type = 'tool.called' AND payload->>'tool' = $1 AND at >= $2",
      [tool, since],
    );
    return rows[0]?.n ?? 0;
  }

  async listDueRuns(now: string, limit?: number): Promise<RunRecord[]> {
    const { rows } = await this.pool.query(
      "SELECT * FROM kipora_runs WHERE status = 'waiting' AND wake_at IS NOT NULL AND wake_at <= $1 ORDER BY wake_at LIMIT $2",
      [now, clampLimit(limit)],
    );
    return rows.map(toRun);
  }

  async costReport(q: CostQuery): Promise<CostRow[]> {
    const args = [q.from ?? null, q.to ?? null, q.tenantId ?? null];
    const key = q.groupBy === "day" ? "substr(created_at, 1, 10)" : q.groupBy === "tenant" ? "COALESCE(tenant_id, '')" : "agent";
    const { rows } = q.groupBy === "model"
      ? await this.pool.query(`SELECT e.payload->>'model' AS key, SUM(COALESCE((e.payload->>'costUsd')::float8, 0)) AS cost, COUNT(*) AS n,
            SUM(COALESCE((e.payload->>'tokensIn')::bigint, 0)) AS tin, SUM(COALESCE((e.payload->>'tokensOut')::bigint, 0)) AS tout
          FROM kipora_events e JOIN kipora_runs r ON r.id = e.run_id
          WHERE e.type = 'model.responded' AND ($1::text IS NULL OR e.at >= $1) AND ($2::text IS NULL OR e.at < $2)
            AND ($3::text IS NULL OR r.tenant_id = $3)
          GROUP BY 1`, args)
      : await this.pool.query(`SELECT ${key} AS key, SUM(cost_usd) AS cost,
            COUNT(*) AS n, SUM(tokens_in) AS tin, SUM(tokens_out) AS tout
          FROM kipora_runs WHERE ($1::text IS NULL OR created_at >= $1) AND ($2::text IS NULL OR created_at < $2)
            AND ($3::text IS NULL OR tenant_id = $3) GROUP BY 1`, args);
    return sortRows(rows.map((r) => ({
      key: String(r.key), costUsd: Number(r.cost ?? 0), count: Number(r.n), tokensIn: Number(r.tin ?? 0), tokensOut: Number(r.tout ?? 0),
    })), q.groupBy);
  }

  /**
   * Session-level advisory lock on the run id. It is held by a dedicated connection until release(),
   * and Postgres frees it automatically if that connection dies (for example, the process crashes).
   */
  async acquireRunLock(runId: string): Promise<RunLock | null> {
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query("SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok", [runId]);
      if (!rows[0]?.ok) {
        client.release();
        return null;
      }
    } catch (err) {
      client.release();
      throw err;
    }
    let released = false;
    return {
      release: async () => {
        if (released) return;
        released = true;
        try {
          await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [runId]);
          client.release();
        } catch {
          client.release(true); // destroy the connection: that also frees the lock
        }
      },
    };
  }

  private closing?: Promise<void>;

  /** Closes the connection pool. Safe to call more than once. */
  close(): Promise<void> {
    this.closing ??= this.pool.end();
    return this.closing;
  }
}

export function postgresStore(connection: string | pg.PoolConfig): PostgresStore {
  return new PostgresStore(connection);
}

/** Creates/updates tables, triggers and grants. Run it with an ADMIN connection, not the app one. */
export async function migrate(adminConnection: string, opts: { appRole?: string } = {}): Promise<void> {
  const client = new pg.Client({ connectionString: adminConnection });
  await client.connect();
  try {
    await client.query("BEGIN");
    // Avoid two migrations at the same time
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('kipora:migrate', 0))");
    await client.query(SCHEMA_SQL);
    if (opts.appRole) await client.query(grantsSql(opts.appRole));
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

function toRun(r: any): RunRecord {
  return {
    id: r.id, agent: r.agent, status: r.status, input: r.input, output: r.output,
    costUsd: r.cost_usd, tokensIn: r.tokens_in, tokensOut: r.tokens_out,
    createdAt: r.created_at, updatedAt: r.updated_at, wakeAt: r.wake_at ?? null, threadId: r.thread_id ?? null,
    tenantId: r.tenant_id ?? null, resourceId: r.resource_id ?? null,
  };
}

/** node-postgres sends JS values to JSONB columns badly (arrays as Postgres arrays), so we always stringify. */
function json(value: unknown): string {
  return JSON.stringify(value ?? null);
}

/**
 * Postgres vector store without extensions: embeddings in a REAL[] column, exact search in SQL.
 * Good up to some tens of thousands of chunks per namespace; beyond that, pgvector with an index.
 */
export class PostgresVectorStore implements VectorStore {
  readonly pool: pg.Pool;

  constructor(connection: string | pg.Pool | pg.PoolConfig) {
    this.pool = poolFrom(connection);
  }

  async upsert(records: VectorRecord[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      for (const r of records) {
        await client.query(
          `INSERT INTO kipora_vectors (namespace, id, text, embedding, metadata, created_at) VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (namespace, id) DO UPDATE SET text = EXCLUDED.text, embedding = EXCLUDED.embedding,
             metadata = EXCLUDED.metadata, created_at = EXCLUDED.created_at`,
          [r.namespace, r.id, r.text, r.embedding, json(r.metadata), r.createdAt],
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async search(namespace: string, embedding: number[], k: number, where?: Record<string, MetadataValue>): Promise<VectorMatch[]> {
    const w = pgWhere(where, 4);
    const { rows } = await this.pool.query(
      `SELECT id, text, metadata, (SELECT SUM(a * b) FROM unnest(embedding, $2::real[]) AS t(a, b)) AS score
       FROM kipora_vectors WHERE namespace = $1${w.sql} ORDER BY score DESC NULLS LAST LIMIT $3`,
      [namespace, embedding, Math.max(1, k), ...w.params],
    );
    return rows.map((r) => ({ id: r.id, text: r.text, metadata: r.metadata, score: Number(r.score ?? 0) }));
  }

  async delete(namespace: string, where?: Record<string, MetadataValue>): Promise<number> {
    const w = pgWhere(where, 2);
    const res = await this.pool.query(`DELETE FROM kipora_vectors WHERE namespace = $1${w.sql}`, [namespace, ...w.params]);
    return res.rowCount ?? 0;
  }

  async count(namespace: string): Promise<number> {
    const { rows } = await this.pool.query("SELECT COUNT(*)::int AS n FROM kipora_vectors WHERE namespace = $1", [namespace]);
    return rows[0]?.n ?? 0;
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}

function pgWhere(where: Record<string, MetadataValue> | undefined, first: number): { sql: string; params: string[] } {
  checkWhere(where);
  const entries = Object.entries(where ?? {});
  return {
    // Compared as JSON values, so 1 (number) and "1" (string) are different, like in the other stores.
    sql: entries.map(([k], i) => ` AND metadata->'${k}' = $${first + i}::jsonb`).join(""),
    params: entries.map(([, v]) => JSON.stringify(v)),
  };
}

/**
 * Per-person keys in Postgres (GDPR erasure with encryptedStore(..., { subjects })). The app role may DELETE here
 * (that is the erasure) but never on the ledger. Run migrate() first.
 */
export class PostgresSubjectKeyStore implements SubjectKeyStore {
  readonly pool: pg.Pool;

  constructor(connection: string | pg.Pool | pg.PoolConfig) {
    this.pool = poolFrom(connection);
  }

  async get(ref: string): Promise<SubjectKeyRow | undefined> {
    const { rows } = await this.pool.query("SELECT ref, wrapped_key, created_at FROM kipora_subject_keys WHERE ref = $1", [ref]);
    return rows[0] ? { ref: rows[0].ref, wrappedKey: rows[0].wrapped_key, createdAt: rows[0].created_at } : undefined;
  }

  async create(row: SubjectKeyRow): Promise<SubjectKeyRow> {
    await this.pool.query("INSERT INTO kipora_subject_keys (ref, wrapped_key, created_at) VALUES ($1, $2, $3) ON CONFLICT (ref) DO NOTHING",
      [row.ref, row.wrappedKey, row.createdAt]);
    return (await this.get(row.ref))!;
  }

  async delete(ref: string): Promise<boolean> {
    const r = await this.pool.query("DELETE FROM kipora_subject_keys WHERE ref = $1", [ref]);
    return (r.rowCount ?? 0) > 0;
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}

export function postgresSubjectKeys(connection: string | pg.Pool | pg.PoolConfig): PostgresSubjectKeyStore {
  return new PostgresSubjectKeyStore(connection);
}
