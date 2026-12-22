/**
 * What Studio keeps (studio.db, SQLite): the agents' specs and the inbox.
 * Each agent has a DRAFT (what you are editing, may be incomplete) and a PUBLISHED version (what answers
 * on your web). Publishing copies the draft once it is valid; every publication is kept in `versions`.
 */
import { DatabaseSync } from "node:sqlite";
import { randomBytes, randomUUID } from "node:crypto";

/** What a webhook can be told about. "ping" is only the test button. */
export const WEBHOOK_EVENTS = ["request.created", "handoff.created", "agent.published", "security.incident", "security.digest"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number] | "ping";

export interface Webhook {
  id: string;
  url: string;
  events: WebhookEvent[];
  description: string;
  active: boolean;
  createdAt: string;
}

export interface Delivery {
  id: string;
  webhookId: string;
  eventId: string;
  type: WebhookEvent;
  /** The exact JSON text that is sent (and signed). */
  payload: string;
  status: "pending" | "ok" | "failed";
  attempts: number;
  nextAt: string;
  lastStatus: number | null;
  lastError: string | null;
  createdAt: string;
  deliveredAt: string | null;
}

/** A delivery that is due, with what is needed to send it. */
export interface DueDelivery extends Delivery {
  url: string;
  secret: string;
}

export interface AgentRow {
  id: string;
  draft: unknown;
  published: unknown | null;
  version: number;
  updatedAt: string;
  publishedAt: string | null;
}

export interface InboxItem {
  id: string;
  agent: string;
  kind: "request" | "handoff";
  title: string;
  data: Record<string, unknown>;
  status: "open" | "done";
  /** Created while trying a draft in Studio, not by a real customer. */
  test: boolean;
  threadId: string | null;
  createdAt: string;
}

/** A Kipora Forge project: its forge.json (the form) and the boilerplate it is generated from. */
export interface ProjectRow {
  id: string;
  form: unknown;
  /** The template pack (its boilerplate is configured on the server). */
  base: string;
  /** What the last generation did, when there was one. */
  lastRun: unknown | null;
  updatedAt: string;
}

const projectRow = (r: any): ProjectRow => ({
  id: r.id, form: JSON.parse(r.form), base: r.base, lastRun: r.last_run ? JSON.parse(r.last_run) : null, updatedAt: r.updated_at,
});

export class StudioStore {
  private db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY, draft TEXT NOT NULL, published TEXT, version INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL, published_at TEXT
      );
      CREATE TABLE IF NOT EXISTS versions (
        agent TEXT NOT NULL, version INTEGER NOT NULL, spec TEXT NOT NULL, published_at TEXT NOT NULL,
        PRIMARY KEY (agent, version)
      );
      CREATE TABLE IF NOT EXISTS inbox (
        id TEXT PRIMARY KEY, agent TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, data TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open', test INTEGER NOT NULL DEFAULT 0, thread_id TEXT, dedupe TEXT UNIQUE,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS inbox_status ON inbox(status, created_at);
      CREATE TABLE IF NOT EXISTS webhooks (
        id TEXT PRIMARY KEY, url TEXT NOT NULL, events TEXT NOT NULL, secret TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deliveries (
        id TEXT PRIMARY KEY, webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
        event_id TEXT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, next_at TEXT NOT NULL,
        last_status INTEGER, last_error TEXT, created_at TEXT NOT NULL, delivered_at TEXT
      );
      CREATE INDEX IF NOT EXISTS deliveries_due ON deliveries(status, next_at);
      CREATE INDEX IF NOT EXISTS deliveries_hook ON deliveries(webhook_id, created_at);
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY, form TEXT NOT NULL, base TEXT NOT NULL, last_run TEXT, updated_at TEXT NOT NULL
      );
      PRAGMA foreign_keys = ON;
    `);
  }

  list(): AgentRow[] {
    return (this.db.prepare("SELECT * FROM agents ORDER BY id").all() as any[]).map(row);
  }

  get(id: string): AgentRow | undefined {
    const r = this.db.prepare("SELECT * FROM agents WHERE id = ?").get(id);
    return r ? row(r) : undefined;
  }

  create(id: string, draft: unknown): AgentRow {
    if (this.get(id)) throw new Error(`An agent "${id}" already exists`);
    this.db.prepare("INSERT INTO agents (id, draft, updated_at) VALUES (?, ?, ?)").run(id, JSON.stringify(draft), new Date().toISOString());
    return this.get(id)!;
  }

  saveDraft(id: string, draft: unknown): void {
    this.db.prepare("UPDATE agents SET draft = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(draft), new Date().toISOString(), id);
  }

  publish(id: string, spec: unknown): number {
    const now = new Date().toISOString();
    const version = (this.get(id)?.version ?? 0) + 1;
    this.tx(() => {
      this.db.prepare("UPDATE agents SET published = ?, version = ?, published_at = ? WHERE id = ?").run(JSON.stringify(spec), version, now, id);
      this.db.prepare("INSERT INTO versions (agent, version, spec, published_at) VALUES (?, ?, ?, ?)").run(id, version, JSON.stringify(spec), now);
      this.emit("agent.published", { agent: id, version, publishedAt: now });
    });
    return version;
  }

  /** Runs fn in one transaction: everything is saved, or nothing. */
  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  remove(id: string): void {
    this.db.prepare("DELETE FROM agents WHERE id = ?").run(id);
  }

  /**
   * Adds an inbox item once: the same `dedupe` key (a retried tool call) is ignored.
   * In the same transaction, the webhooks that listen are queued: an item never exists without its notices.
   */
  addInbox(item: Omit<InboxItem, "id" | "status" | "createdAt">, dedupe: string): InboxItem | null {
    return this.tx(() => {
      const full: InboxItem = { ...item, id: randomUUID(), status: "open", createdAt: new Date().toISOString() };
      const added = this.db.prepare(
        "INSERT OR IGNORE INTO inbox (id, agent, kind, title, data, test, thread_id, dedupe, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(full.id, full.agent, full.kind, full.title, JSON.stringify(full.data), full.test ? 1 : 0, full.threadId, dedupe, full.createdAt).changes > 0;
      if (!added) return null;
      this.emit(full.kind === "request" ? "request.created" : "handoff.created", full);
      return full;
    });
  }

  inbox(status: "open" | "done" | "all" = "open", limit = 200): InboxItem[] {
    const rows = status === "all"
      ? this.db.prepare("SELECT * FROM inbox ORDER BY created_at DESC LIMIT ?").all(limit)
      : this.db.prepare("SELECT * FROM inbox WHERE status = ? ORDER BY created_at DESC LIMIT ?").all(status, limit);
    return (rows as any[]).map((r) => ({
      id: r.id, agent: r.agent, kind: r.kind, title: r.title, data: JSON.parse(r.data), status: r.status,
      test: r.test === 1, threadId: r.thread_id, createdAt: r.created_at,
    }));
  }

  setInboxStatus(id: string, status: "open" | "done"): boolean {
    return this.db.prepare("UPDATE inbox SET status = ? WHERE id = ?").run(status, id).changes > 0;
  }

  // ---------- webhooks ----------

  /** Creates a webhook. Its secret is returned only here: Studio shows it once. */
  addWebhook(w: { url: string; events: WebhookEvent[]; description?: string }): Webhook & { secret: string } {
    const hook = {
      id: "wh_" + randomUUID().replaceAll("-", "").slice(0, 16), url: w.url, events: w.events, description: w.description ?? "",
      active: true, createdAt: new Date().toISOString(), secret: "whsec_" + randomBytes(32).toString("base64url"),
    };
    this.db.prepare("INSERT INTO webhooks (id, url, events, secret, description, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)")
      .run(hook.id, hook.url, JSON.stringify(hook.events), hook.secret, hook.description, hook.createdAt);
    return hook;
  }

  webhooks(): Webhook[] {
    return (this.db.prepare("SELECT * FROM webhooks ORDER BY created_at").all() as any[]).map((r) => ({
      id: r.id, url: r.url, events: JSON.parse(r.events), description: r.description, active: r.active === 1, createdAt: r.created_at,
    }));
  }

  setWebhookActive(id: string, active: boolean): boolean {
    return this.db.prepare("UPDATE webhooks SET active = ? WHERE id = ?").run(active ? 1 : 0, id).changes > 0;
  }

  removeWebhook(id: string): boolean {
    return this.db.prepare("DELETE FROM webhooks WHERE id = ?").run(id).changes > 0;
  }

  /** Queues one event for every active webhook that listens to it ("ping" goes only to `only`). */
  emit(type: WebhookEvent, data: unknown, only?: string): number {
    const eventId = "evt_" + randomUUID().replaceAll("-", "");
    const now = new Date().toISOString();
    const payload = JSON.stringify({ id: eventId, type, createdAt: now, data });
    let queued = 0;
    for (const hook of this.webhooks()) {
      if (only ? hook.id !== only : !hook.active || !hook.events.includes(type)) continue;
      this.db.prepare("INSERT INTO deliveries (id, webhook_id, event_id, type, payload, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run("dl_" + randomUUID().replaceAll("-", "").slice(0, 20), hook.id, eventId, type, payload, now, now);
      queued++;
    }
    return queued;
  }

  /**
   * Takes the deliveries that are due and "leases" them for `leaseMs` (moves next_at forward), so a slow
   * send is not taken twice. If the process stops mid-send, the delivery is simply tried again later.
   */
  claimDue(now: Date, limit: number, leaseMs: number): DueDelivery[] {
    return this.tx(() => {
      const rows = this.db.prepare(`
        SELECT d.*, w.url, w.secret FROM deliveries d JOIN webhooks w ON w.id = d.webhook_id
        WHERE d.status = 'pending' AND d.next_at <= ? ORDER BY d.next_at LIMIT ?`).all(now.toISOString(), limit) as any[];
      const lease = new Date(now.getTime() + leaseMs).toISOString();
      for (const r of rows) this.db.prepare("UPDATE deliveries SET next_at = ? WHERE id = ?").run(lease, r.id);
      return rows.map((r) => ({ ...delivery(r), url: r.url, secret: r.secret }));
    });
  }

  /** The result of one attempt. nextAt = null means: no more attempts. */
  recordAttempt(id: string, r: { ok: boolean; status: number | null; error: string | null; nextAt: Date | null }): void {
    const now = new Date().toISOString();
    if (r.ok) {
      this.db.prepare("UPDATE deliveries SET status = 'ok', attempts = attempts + 1, last_status = ?, last_error = NULL, delivered_at = ? WHERE id = ?")
        .run(r.status, now, id);
    } else {
      this.db.prepare("UPDATE deliveries SET status = ?, attempts = attempts + 1, last_status = ?, last_error = ?, next_at = ? WHERE id = ?")
        .run(r.nextAt ? "pending" : "failed", r.status, r.error, (r.nextAt ?? new Date()).toISOString(), id);
    }
  }

  deliveries(webhookId: string, limit = 50): Delivery[] {
    return (this.db.prepare("SELECT * FROM deliveries WHERE webhook_id = ? ORDER BY created_at DESC LIMIT ?").all(webhookId, limit) as any[]).map(delivery);
  }

  /** Tries a delivery again now (a failed one too), counting its attempts from zero. */
  retryDelivery(id: string): boolean {
    return this.db.prepare("UPDATE deliveries SET status = 'pending', attempts = 0, next_at = ? WHERE id = ? AND status != 'ok'")
      .run(new Date().toISOString(), id).changes > 0;
  }

  // ---------- Forge projects ----------

  projects(): ProjectRow[] {
    return (this.db.prepare("SELECT * FROM projects ORDER BY id").all() as any[]).map(projectRow);
  }

  project(id: string): ProjectRow | undefined {
    const r = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id);
    return r ? projectRow(r) : undefined;
  }

  createProject(id: string, form: unknown, base: string): ProjectRow {
    if (this.project(id)) throw new Error(`A project "${id}" already exists`);
    this.db.prepare("INSERT INTO projects (id, form, base, updated_at) VALUES (?, ?, ?, ?)").run(id, JSON.stringify(form), base, new Date().toISOString());
    return this.project(id)!;
  }

  saveProject(id: string, form: unknown): void {
    this.db.prepare("UPDATE projects SET form = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(form), new Date().toISOString(), id);
  }

  setProjectRun(id: string, run: unknown): void {
    this.db.prepare("UPDATE projects SET last_run = ? WHERE id = ?").run(JSON.stringify(run), id);
  }

  /** Forgets the project in Studio. Its folder, and everything generated in it, stays. */
  removeProject(id: string): boolean {
    return this.db.prepare("DELETE FROM projects WHERE id = ?").run(id).changes > 0;
  }

  close(): void {
    this.db.close();
  }
}

function delivery(r: any): Delivery {
  return {
    id: r.id, webhookId: r.webhook_id, eventId: r.event_id, type: r.type, payload: r.payload, status: r.status,
    attempts: r.attempts, nextAt: r.next_at, lastStatus: r.last_status, lastError: r.last_error,
    createdAt: r.created_at, deliveredAt: r.delivered_at,
  };
}

function row(r: any): AgentRow {
  return {
    id: r.id, draft: JSON.parse(r.draft), published: r.published ? JSON.parse(r.published) : null,
    version: r.version, updatedAt: r.updated_at, publishedAt: r.published_at,
  };
}
