/**
 * Postgres schema for Kipora.
 *
 * Notes on types:
 *  - events.at is TEXT, not TIMESTAMPTZ: the hash is computed over the exact ISO string,
 *    and TIMESTAMPTZ would give it back in a different format (and break verify()).
 *  - events.payload is JSONB. JSONB reorders object keys, which is fine because the hash
 *    uses canonical JSON (keys sorted).
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS kipora_runs (
  id          TEXT PRIMARY KEY,
  agent       TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'paused')),
  input       JSONB NOT NULL,
  output      JSONB,
  cost_usd    DOUBLE PRECISION NOT NULL DEFAULT 0,
  tokens_in   INTEGER NOT NULL DEFAULT 0,
  tokens_out  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS kipora_runs_status_idx ON kipora_runs (status, updated_at);
CREATE INDEX IF NOT EXISTS kipora_runs_agent_idx ON kipora_runs (agent, created_at);

-- Phase 2, part 3: workflows can be "waiting" until wake_at.
ALTER TABLE kipora_runs ADD COLUMN IF NOT EXISTS wake_at TEXT;
ALTER TABLE kipora_runs DROP CONSTRAINT IF EXISTS kipora_runs_status_check;
ALTER TABLE kipora_runs ADD CONSTRAINT kipora_runs_status_check
  CHECK (status IN ('running', 'completed', 'failed', 'paused', 'waiting'));
CREATE INDEX IF NOT EXISTS kipora_runs_wake_idx ON kipora_runs (wake_at) WHERE status = 'waiting';

-- Phase 3: conversations and vector memory.
ALTER TABLE kipora_runs ADD COLUMN IF NOT EXISTS thread_id TEXT;
CREATE INDEX IF NOT EXISTS kipora_runs_thread_idx ON kipora_runs (thread_id, created_at) WHERE thread_id IS NOT NULL;

-- Phase 4: tenants (customer companies) and data subjects (stored as opaque references when encrypted).
ALTER TABLE kipora_runs ADD COLUMN IF NOT EXISTS tenant_id TEXT;
ALTER TABLE kipora_runs ADD COLUMN IF NOT EXISTS resource_id TEXT;
CREATE INDEX IF NOT EXISTS kipora_runs_tenant_idx ON kipora_runs (tenant_id, created_at) WHERE tenant_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS kipora_runs_resource_idx ON kipora_runs (resource_id) WHERE resource_id IS NOT NULL;

-- Phase 4: one data key per person (crypto-shredding). Deleting the row makes that person's data unreadable for good.
CREATE TABLE IF NOT EXISTS kipora_subject_keys (
  ref         TEXT PRIMARY KEY,
  wrapped_key TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

-- Embeddings are normalized, so the dot product is the cosine similarity (exact search, no extension needed).
CREATE TABLE IF NOT EXISTS kipora_vectors (
  namespace  TEXT NOT NULL,
  id         TEXT NOT NULL,
  text       TEXT NOT NULL,
  embedding  REAL[] NOT NULL,
  metadata   JSONB NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  PRIMARY KEY (namespace, id)
);

CREATE TABLE IF NOT EXISTS kipora_events (
  id        TEXT PRIMARY KEY,
  run_id    TEXT NOT NULL REFERENCES kipora_runs(id),
  seq       INTEGER NOT NULL,
  type      TEXT NOT NULL,
  payload   JSONB NOT NULL,
  at        TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash      TEXT NOT NULL,
  UNIQUE (run_id, seq)
);
CREATE INDEX IF NOT EXISTS kipora_events_type_idx ON kipora_events (type);
-- For the rateLimit tool policy: recent calls of one tool across all runs.
CREATE INDEX IF NOT EXISTS kipora_events_model_idx ON kipora_events (at) WHERE type = 'model.responded';
CREATE INDEX IF NOT EXISTS kipora_events_tool_calls_idx ON kipora_events ((payload->>'tool'), at)
  WHERE type = 'tool.called';

-- Append-only, enforced by the database itself (even for the table owner).
CREATE OR REPLACE FUNCTION kipora_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Kipora ledger is append-only: % on kipora_events is not allowed', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS kipora_events_no_update ON kipora_events;
CREATE TRIGGER kipora_events_no_update BEFORE UPDATE OR DELETE ON kipora_events
  FOR EACH ROW EXECUTE FUNCTION kipora_events_append_only();

DROP TRIGGER IF EXISTS kipora_events_no_truncate ON kipora_events;
CREATE TRIGGER kipora_events_no_truncate BEFORE TRUNCATE ON kipora_events
  FOR EACH STATEMENT EXECUTE FUNCTION kipora_events_append_only();
`;

/** Second layer: the app role has no UPDATE/DELETE/TRUNCATE permission on events at all. */
export function grantsSql(appRole: string): string {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(appRole)) throw new Error(`Invalid role name: ${appRole}`);
  return `
REVOKE ALL ON kipora_runs, kipora_events, kipora_vectors, kipora_subject_keys FROM ${appRole};
GRANT SELECT, INSERT, UPDATE ON kipora_runs TO ${appRole};
GRANT SELECT, INSERT ON kipora_events TO ${appRole};
-- Memory must be forgettable: the app role may delete vectors (never events).
GRANT SELECT, INSERT, UPDATE, DELETE ON kipora_vectors TO ${appRole};
-- Right to erasure: the app role may delete a person's data key (that is the erasure). The erasure itself is
-- recorded in the ledger as a "subject.erased" event.
GRANT SELECT, INSERT, DELETE ON kipora_subject_keys TO ${appRole};
`;
}
