/**
 * What Guard keeps (guard.db, SQLite): the sources that report to it, their events (30 days), the incidents,
 * the blocks and the admin's settings. Only the retention job deletes events; nothing else updates them.
 */
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import type { Finding } from "./detect.ts";
import type { EventType, GuardEvent } from "./events.ts";
import type { BlockKind, Severity } from "./rules.ts";

export interface Source {
  id: string;
  name: string;
  /** "push": a system sends signed events. "log": Guard reads a log file. "internal": Kipora itself. */
  kind: "push" | "log" | "internal";
  /** Minutes without any event before the silence alarm. Null: no alarm (a quiet site is normal). */
  heartbeatMin: number | null;
  active: boolean;
  createdAt: string;
  lastEventAt: string | null;
}

export interface StoredEvent extends GuardEvent {
  seq: number;
  receivedAt: string;
}

export type IncidentStatus = "open" | "acknowledged" | "false-alarm";

export interface Incident {
  id: string;
  rule: string;
  title: string;
  severity: Severity;
  subjectKind: BlockKind | "source";
  subjectValue: string;
  /** The source for user and key incidents (names can repeat across systems); null for IPs. */
  source: string | null;
  firstAt: string;
  lastAt: string;
  count: number;
  status: IncidentStatus;
  notifiedAt: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  note: string | null;
}

/** What Guard's own fact check found in a model's text (G4). */
export interface AiCheck {
  /** True when every name, address, path and number the model wrote is in the facts it was given. */
  ok: boolean;
  /** The model was asked once more, with its mistakes listed. */
  retried: boolean;
  /** Sentences Guard took out because they still said things the facts do not support. */
  removed: number;
  /** What was wrong, in plain words (empty when ok). */
  issues: string[];
}

export interface AiNote {
  incidentId: string;
  model: string;
  language: string;
  text: string;
  createdAt: string;
  checks: AiCheck | null;
}

export interface Digest {
  id: string;
  createdAt: string;
  since: string;
  /** Fixed text, always there. */
  text: string;
  /** The AI's short reading of it, when a model was available. */
  aiText: string | null;
  model: string | null;
  aiChecks: AiCheck | null;
}

export type ReviewSeverity = "info" | "low" | "medium" | "high";

export interface ReviewFinding {
  /** "rule" = a fixed check (certain); "ai" = the model's opinion (check it). */
  by: "rule" | "ai";
  check: string;
  severity: ReviewSeverity;
  file: string;
  line: number | null;
  title: string;
  why: string;
  fix: string;
  /** AI findings: the exact code the model pointed at (Guard checked it is really in the file). */
  evidence?: string;
  /** AI findings: what a second, sceptical reading said. */
  verified?: "real" | "unsure";
}

export interface Review {
  id: string;
  root: string;
  createdAt: string;
  status: "running" | "done" | "failed";
  files: number;
  findings: ReviewFinding[];
  model: string | null;
  error: string | null;
  /** AI suggestions Guard threw away: quoted code not in the file, not a security problem, or a second reading said "not real". */
  aiDropped: number;
}

const reviewRow = (r: Record<string, string | number | null>): Review => ({
  id: String(r.id), root: String(r.root), createdAt: String(r.created_at), status: r.status as Review["status"], files: Number(r.files),
  findings: JSON.parse(String(r.findings)) as ReviewFinding[], model: (r.model as string | null) ?? null, error: (r.error as string | null) ?? null,
  aiDropped: Number(r.ai_dropped ?? 0),
});

export interface Block {
  id: string;
  kind: BlockKind;
  value: string;
  reason: string;
  incidentId: string | null;
  /** "guard" (automatic, with the admin's permission) or "admin". */
  by: string;
  createdAt: string;
  /** Null: until the admin lifts it. */
  expiresAt: string | null;
  liftedAt: string | null;
  liftedBy: string | null;
}

const newId = (prefix: string) => `${prefix}_${randomBytes(8).toString("hex")}`;

const sourceRow = (r: any): Source => ({
  id: r.id, name: r.name, kind: r.kind, heartbeatMin: r.heartbeat_min, active: !!r.active, createdAt: r.created_at, lastEventAt: r.last_event_at,
});
const eventRow = (r: any): StoredEvent => ({
  seq: r.seq, source: r.source, extId: r.ext_id, type: r.type as EventType, at: r.at, ip: r.ip, user: r.user, key: r.key_name,
  method: r.method, path: r.path, status: r.status, field: r.field, sample: r.sample, detail: r.detail,
  findings: JSON.parse(r.findings) as Finding[], tags: r.tags.trim() ? r.tags.trim().split(" ") : [], receivedAt: r.received_at,
});
const incidentRow = (r: any): Incident => ({
  id: r.id, rule: r.rule, title: r.title, severity: r.severity, subjectKind: r.subject_kind, subjectValue: r.subject_value,
  source: r.source, firstAt: r.first_at, lastAt: r.last_at, count: r.count, status: r.status, notifiedAt: r.notified_at,
  decidedBy: r.decided_by, decidedAt: r.decided_at, note: r.note,
});
const blockRow = (r: any): Block => ({
  id: r.id, kind: r.kind, value: r.value, reason: r.reason, incidentId: r.incident_id, by: r.by, createdAt: r.created_at,
  expiresAt: r.expires_at, liftedAt: r.lifted_at, liftedBy: r.lifted_by,
});

/** Column of the events table for each kind of subject. */
const COLUMN: Record<BlockKind, string> = { ip: "ip", user: "user", key: "key_name" };

export class GuardStore {
  readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS sources (
        id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, secret TEXT,
        heartbeat_min INTEGER, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, last_event_at TEXT
      );
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, ext_id TEXT, type TEXT NOT NULL, at TEXT NOT NULL,
        ip TEXT, user TEXT, key_name TEXT, method TEXT, path TEXT, status INTEGER, field TEXT, sample TEXT, detail TEXT,
        findings TEXT NOT NULL, tags TEXT NOT NULL, received_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS events_ext ON events (source, ext_id) WHERE ext_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS events_ip ON events (ip, at);
      CREATE INDEX IF NOT EXISTS events_user ON events (user, at);
      CREATE INDEX IF NOT EXISTS events_key ON events (key_name, at);
      CREATE INDEX IF NOT EXISTS events_at ON events (at);
      CREATE TABLE IF NOT EXISTS incidents (
        id TEXT PRIMARY KEY, rule TEXT NOT NULL, title TEXT NOT NULL, severity TEXT NOT NULL,
        subject_kind TEXT NOT NULL, subject_value TEXT NOT NULL, source TEXT,
        first_at TEXT NOT NULL, last_at TEXT NOT NULL, count INTEGER NOT NULL, status TEXT NOT NULL,
        notified_at TEXT, decided_by TEXT, decided_at TEXT, note TEXT
      );
      CREATE INDEX IF NOT EXISTS incidents_lookup ON incidents (rule, subject_kind, subject_value, status);
      CREATE INDEX IF NOT EXISTS incidents_last ON incidents (last_at);
      CREATE TABLE IF NOT EXISTS incident_events (incident_id TEXT NOT NULL, event_seq INTEGER NOT NULL, PRIMARY KEY (incident_id, event_seq));
      CREATE TABLE IF NOT EXISTS blocks (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, value TEXT NOT NULL, reason TEXT NOT NULL, incident_id TEXT,
        by TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT, lifted_at TEXT, lifted_by TEXT
      );
      CREATE INDEX IF NOT EXISTS blocks_lookup ON blocks (kind, value);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ai_notes (
        incident_id TEXT PRIMARY KEY, model TEXT NOT NULL, language TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS digests (
        id TEXT PRIMARY KEY, created_at TEXT NOT NULL, since TEXT NOT NULL, text TEXT NOT NULL, ai_text TEXT, model TEXT
      );
      CREATE TABLE IF NOT EXISTS reviews (
        id TEXT PRIMARY KEY, root TEXT NOT NULL, created_at TEXT NOT NULL, status TEXT NOT NULL, files INTEGER NOT NULL,
        findings TEXT NOT NULL, model TEXT, error TEXT
      );
    `);
    // G4 columns, also for databases made before them.
    for (const [table, column] of [["ai_notes", "checks TEXT"], ["digests", "ai_checks TEXT"], ["reviews", "ai_dropped INTEGER NOT NULL DEFAULT 0"]] as const) {
      const name = column.split(" ")[0]!;
      const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === name)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column}`);
    }
  }

  // ---------- sources ----------

  addSource(o: { name: string; kind: Source["kind"]; heartbeatMin?: number | null; id?: string }): Source & { secret: string | null } {
    const id = o.id ?? newId("src");
    const secret = o.kind === "push" ? `kgs_${randomBytes(32).toString("base64url")}` : null;
    this.db.prepare("INSERT INTO sources (id, name, kind, secret, heartbeat_min, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, o.name, o.kind, secret, o.heartbeatMin ?? null, new Date().toISOString());
    return { ...this.source(id)!, secret };
  }

  source(id: string): Source | undefined {
    const r = this.db.prepare("SELECT * FROM sources WHERE id = ?").get(id);
    return r ? sourceRow(r) : undefined;
  }

  sourceByName(name: string): Source | undefined {
    const r = this.db.prepare("SELECT * FROM sources WHERE name = ?").get(name);
    return r ? sourceRow(r) : undefined;
  }

  /** The secret a push source signs with. Only the ingest check reads it. */
  sourceSecret(id: string): string | null {
    const r = this.db.prepare("SELECT secret FROM sources WHERE id = ? AND active = 1").get(id) as { secret: string | null } | undefined;
    return r?.secret ?? null;
  }

  sources(): Source[] {
    return this.db.prepare("SELECT * FROM sources ORDER BY name").all().map(sourceRow);
  }

  setSource(id: string, o: { active?: boolean; heartbeatMin?: number | null }): boolean {
    if (o.active !== undefined) this.db.prepare("UPDATE sources SET active = ? WHERE id = ?").run(o.active ? 1 : 0, id);
    if (o.heartbeatMin !== undefined) this.db.prepare("UPDATE sources SET heartbeat_min = ? WHERE id = ?").run(o.heartbeatMin, id);
    return !!this.source(id);
  }

  removeSource(id: string): boolean {
    return Number(this.db.prepare("DELETE FROM sources WHERE id = ?").run(id).changes) > 0;
  }

  // ---------- events ----------

  /** Stores the events; an id already seen from that source is skipped. Returns the ones stored, with their seq. */
  insertEvents(events: GuardEvent[], now = new Date()): StoredEvent[] {
    const ins = this.db.prepare(`INSERT OR IGNORE INTO events (source, ext_id, type, at, ip, user, key_name, method, path, status, field,
      sample, detail, findings, tags, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const touch = this.db.prepare("UPDATE sources SET last_event_at = ? WHERE id = ? AND (last_event_at IS NULL OR last_event_at < ?)");
    const out: StoredEvent[] = [];
    const receivedAt = now.toISOString();
    this.db.exec("BEGIN");
    try {
      for (const e of events) {
        const r = ins.run(e.source, e.extId, e.type, e.at, e.ip, e.user, e.key, e.method, e.path, e.status, e.field, e.sample, e.detail,
          JSON.stringify(e.findings), ` ${e.tags.join(" ")} `, receivedAt);
        if (Number(r.changes) > 0) out.push({ ...e, seq: Number(r.lastInsertRowid), receivedAt });
      }
      for (const s of new Set(events.map((e) => e.source))) touch.run(receivedAt, s, receivedAt);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return out;
  }

  /** Matching events of one subject since a moment: how rules count. */
  matching(o: { types: string[]; tag?: string; kind: BlockKind; value: string; source?: string | null; since: string; limit?: number }): { count: number; seqs: number[] } {
    const where = [`type IN (${o.types.map(() => "?").join(", ")})`, `${COLUMN[o.kind]} = ?`, "at >= ?"];
    const args: Array<string | number> = [...o.types, o.value, o.since];
    if (o.tag) { where.push("tags LIKE ?"); args.push(`% ${o.tag} %`); }
    if (o.source) { where.push("source = ?"); args.push(o.source); }
    const sql = where.join(" AND ");
    const count = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM events WHERE ${sql}`).get(...args) as { n: number }).n);
    const seqs = (this.db.prepare(`SELECT seq FROM events WHERE ${sql} ORDER BY seq DESC LIMIT ?`).all(...args, o.limit ?? 50) as Array<{ seq: number }>).map((r) => r.seq);
    return { count, seqs };
  }

  events(o: { source?: string; ip?: string; limit?: number } = {}): StoredEvent[] {
    const where: string[] = [];
    const args: Array<string | number> = [];
    if (o.source) { where.push("source = ?"); args.push(o.source); }
    if (o.ip) { where.push("ip = ?"); args.push(o.ip); }
    return this.db.prepare(`SELECT * FROM events ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY seq DESC LIMIT ?`)
      .all(...args, o.limit ?? 100).map(eventRow);
  }

  /** Events received since a moment, per source: { sourceId: count }. */
  countsSince(since: string): Record<string, number> {
    const rows = this.db.prepare("SELECT source, COUNT(*) AS n FROM events WHERE received_at >= ? GROUP BY source").all(since) as Array<{ source: string; n: number }>;
    return Object.fromEntries(rows.map((r) => [r.source, Number(r.n)]));
  }

  // ---------- incidents ----------

  /** The incident still going on for this rule and subject: open, or acknowledged but active in the last window. */
  findCurrent(rule: string, kind: string, value: string, source: string | null, activeSince: string): Incident | undefined {
    const r = this.db.prepare(`SELECT * FROM incidents WHERE rule = ? AND subject_kind = ? AND subject_value = ? AND source IS ?
      AND (status = 'open' OR last_at >= ?) ORDER BY last_at DESC LIMIT 1`).get(rule, kind, value, source, activeSince);
    return r ? incidentRow(r) : undefined;
  }

  createIncident(i: Omit<Incident, "id" | "status" | "notifiedAt" | "decidedBy" | "decidedAt" | "note">): Incident {
    const id = newId("inc");
    this.db.prepare(`INSERT INTO incidents (id, rule, title, severity, subject_kind, subject_value, source, first_at, last_at, count, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')`).run(id, i.rule, i.title, i.severity, i.subjectKind, i.subjectValue, i.source, i.firstAt, i.lastAt, i.count);
    return this.incident(id)!;
  }

  touchIncident(id: string, o: { lastAt: string; count: number; severity: Severity }): void {
    this.db.prepare("UPDATE incidents SET last_at = MAX(last_at, ?), count = MAX(count, ?), severity = ? WHERE id = ?").run(o.lastAt, o.count, o.severity, id);
  }

  linkEvents(id: string, seqs: number[]): void {
    const st = this.db.prepare("INSERT OR IGNORE INTO incident_events (incident_id, event_seq) VALUES (?, ?)");
    for (const s of seqs) st.run(id, s);
  }

  incident(id: string): Incident | undefined {
    const r = this.db.prepare("SELECT * FROM incidents WHERE id = ?").get(id);
    return r ? incidentRow(r) : undefined;
  }

  incidents(o: { status?: IncidentStatus | "all"; limit?: number } = {}): Incident[] {
    const st = o.status ?? "all";
    return (st === "all"
      ? this.db.prepare("SELECT * FROM incidents ORDER BY (status = 'open') DESC, last_at DESC LIMIT ?").all(o.limit ?? 200)
      : this.db.prepare("SELECT * FROM incidents WHERE status = ? ORDER BY last_at DESC LIMIT ?").all(st, o.limit ?? 200)).map(incidentRow);
  }

  /** Open incidents with at least one event from this source, or about it (silence). */
  openIncidentsOf(source: string, limit = 20): Incident[] {
    return this.db.prepare(`SELECT * FROM incidents i WHERE i.status = 'open' AND (i.source = ? OR (i.subject_kind = 'source' AND i.subject_value = ?)
      OR EXISTS (SELECT 1 FROM incident_events ie JOIN events e ON e.seq = ie.event_seq WHERE ie.incident_id = i.id AND e.source = ?))
      ORDER BY i.last_at DESC LIMIT ?`).all(source, source, source, limit).map(incidentRow);
  }

  incidentEvents(id: string, limit = 100): StoredEvent[] {
    return this.db.prepare(`SELECT e.* FROM incident_events ie JOIN events e ON e.seq = ie.event_seq WHERE ie.incident_id = ?
      ORDER BY e.seq DESC LIMIT ?`).all(id, limit).map(eventRow);
  }

  decideIncident(id: string, status: IncidentStatus, by: string, note: string | null, now = new Date()): boolean {
    return Number(this.db.prepare("UPDATE incidents SET status = ?, decided_by = ?, decided_at = ?, note = ? WHERE id = ?")
      .run(status, by, now.toISOString(), note, id).changes) > 0;
  }

  markNotified(id: string, at: Date): void {
    this.db.prepare("UPDATE incidents SET notified_at = ? WHERE id = ?").run(at.toISOString(), id);
  }

  // ---------- blocks ----------

  addBlock(b: Omit<Block, "id" | "createdAt" | "liftedAt" | "liftedBy">, now = new Date()): Block {
    const id = newId("blk");
    this.db.prepare("INSERT INTO blocks (id, kind, value, reason, incident_id, by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, b.kind, b.value, b.reason, b.incidentId, b.by, now.toISOString(), b.expiresAt);
    return this.block(id)!;
  }

  block(id: string): Block | undefined {
    const r = this.db.prepare("SELECT * FROM blocks WHERE id = ?").get(id);
    return r ? blockRow(r) : undefined;
  }

  activeBlock(kind: BlockKind, value: string, now = new Date()): Block | undefined {
    const r = this.db.prepare(`SELECT * FROM blocks WHERE kind = ? AND value = ? AND lifted_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
      ORDER BY created_at DESC LIMIT 1`).get(kind, value, now.toISOString());
    return r ? blockRow(r) : undefined;
  }

  blocks(o: { active?: boolean; limit?: number } = {}, now = new Date()): Block[] {
    return (o.active
      ? this.db.prepare("SELECT * FROM blocks WHERE lifted_at IS NULL AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC LIMIT ?").all(now.toISOString(), o.limit ?? 500)
      : this.db.prepare("SELECT * FROM blocks ORDER BY created_at DESC LIMIT ?").all(o.limit ?? 200)).map(blockRow);
  }

  blocksOf(incidentId: string): Block[] {
    return this.db.prepare("SELECT * FROM blocks WHERE incident_id = ? ORDER BY created_at").all(incidentId).map(blockRow);
  }

  liftBlock(id: string, by: string, now = new Date()): boolean {
    return Number(this.db.prepare("UPDATE blocks SET lifted_at = ?, lifted_by = ? WHERE id = ? AND lifted_at IS NULL").run(now.toISOString(), by, id).changes) > 0;
  }

  setBlockExpiry(id: string, expiresAt: string | null): boolean {
    return Number(this.db.prepare("UPDATE blocks SET expires_at = ? WHERE id = ? AND lifted_at IS NULL").run(expiresAt, id).changes) > 0;
  }

  // ---------- settings ----------

  getSetting<T>(key: string): T | undefined {
    const r = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return r ? (JSON.parse(r.value) as T) : undefined;
  }

  setSetting(key: string, value: unknown): void {
    this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
  }

  // ---------- AI notes, digests and reviews (G3) ----------

  aiNote(incidentId: string): AiNote | undefined {
    const r = this.db.prepare("SELECT * FROM ai_notes WHERE incident_id = ?").get(incidentId) as Record<string, string> | undefined;
    return r ? { incidentId: r.incident_id!, model: r.model!, language: r.language!, text: r.text!, createdAt: r.created_at!, checks: r.checks ? JSON.parse(r.checks) as AiCheck : null } : undefined;
  }

  setAiNote(n: AiNote): void {
    this.db.prepare(`INSERT INTO ai_notes (incident_id, model, language, text, created_at, checks) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (incident_id) DO UPDATE SET model = excluded.model, language = excluded.language, text = excluded.text, created_at = excluded.created_at, checks = excluded.checks`)
      .run(n.incidentId, n.model, n.language, n.text, n.createdAt, n.checks ? JSON.stringify(n.checks) : null);
  }

  addDigest(d: Omit<Digest, "id">): Digest {
    const id = newId("dig");
    this.db.prepare("INSERT INTO digests (id, created_at, since, text, ai_text, model, ai_checks) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, d.createdAt, d.since, d.text, d.aiText, d.model, d.aiChecks ? JSON.stringify(d.aiChecks) : null);
    return { id, ...d };
  }

  digests(limit = 10): Digest[] {
    return (this.db.prepare("SELECT * FROM digests ORDER BY created_at DESC LIMIT ?").all(limit) as Array<Record<string, string | null>>)
      .map((r) => ({ id: r.id!, createdAt: r.created_at!, since: r.since!, text: r.text!, aiText: r.ai_text ?? null, model: r.model ?? null,
        aiChecks: r.ai_checks ? JSON.parse(r.ai_checks) as AiCheck : null }));
  }

  saveReview(r: Review): void {
    this.db.prepare(`INSERT INTO reviews (id, root, created_at, status, files, findings, model, error, ai_dropped) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET status = excluded.status, files = excluded.files, findings = excluded.findings, model = excluded.model, error = excluded.error, ai_dropped = excluded.ai_dropped`)
      .run(r.id, r.root, r.createdAt, r.status, r.files, JSON.stringify(r.findings), r.model, r.error, r.aiDropped);
  }

  reviews(limit = 20): Review[] {
    return (this.db.prepare("SELECT * FROM reviews ORDER BY created_at DESC LIMIT ?").all(limit) as Array<Record<string, string | number | null>>).map(reviewRow);
  }

  review(id: string): Review | undefined {
    const r = this.db.prepare("SELECT * FROM reviews WHERE id = ?").get(id) as Record<string, string | number | null> | undefined;
    return r ? reviewRow(r) : undefined;
  }

  /** Per rule since a date: how many incidents, and how many of them the admin called a false alarm. */
  ruleStats(since: string): Record<string, { incidents: number; falseAlarms: number }> {
    const rows = this.db.prepare(`SELECT rule, COUNT(*) AS n, SUM(CASE WHEN status = 'false-alarm' AND decided_by NOT LIKE 'guard%' THEN 1 ELSE 0 END) AS fa
      FROM incidents WHERE first_at >= ? GROUP BY rule`).all(since) as Array<{ rule: string; n: number; fa: number }>;
    return Object.fromEntries(rows.map((r) => [r.rule, { incidents: Number(r.n), falseAlarms: Number(r.fa ?? 0) }]));
  }

  // ---------- retention (privacy) ----------

  /** Deletes events older than `before` and hides the IP addresses of old incidents and blocks. */
  purge(before: string): number {
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM incident_events WHERE event_seq IN (SELECT seq FROM events WHERE received_at < ?)").run(before);
      const n = Number(this.db.prepare("DELETE FROM events WHERE received_at < ?").run(before).changes);
      // AI notes and digests quote addresses and accounts: they go with the events.
      this.db.prepare("DELETE FROM ai_notes WHERE created_at < ?").run(before);
      this.db.prepare("DELETE FROM digests WHERE created_at < ?").run(before);
      this.db.prepare("UPDATE incidents SET subject_value = '(removed after 30 days)' WHERE subject_kind = 'ip' AND last_at < ? AND status != 'open'").run(before);
      this.db.prepare(`UPDATE blocks SET value = '(removed after 30 days)' WHERE kind = 'ip' AND created_at < ?
        AND (lifted_at IS NOT NULL OR (expires_at IS NOT NULL AND expires_at < ?))`).run(before, before);
      this.db.exec("COMMIT");
      return n;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }
}
