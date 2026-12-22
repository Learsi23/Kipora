/**
 * Kipora Guard: receives security events from any system, opens incidents with fixed rules, blocks ONLY what the
 * admin allowed (always temporary and reversible), and tells the admin at once.
 *
 * It never changes code, data or configuration of the systems it watches. Blocks are a list: each system (its
 * middleware, a proxy, Kipora itself) asks `isBlocked()` and refuses the request.
 */
import { isIP } from "node:net";
import { normalize, type GuardEventInput, type GuardEvent } from "./events.ts";
import { DEFAULT_RULES, SPECIAL_RULES, higher, matches, subjectOf, SEVERITIES, type BlockKind, type Rule, type Severity } from "./rules.ts";
import { GuardStore, type Block, type Incident, type IncidentStatus, type Source, type StoredEvent } from "./store.ts";

export interface BlockPermission {
  /** Guard may block this kind on its own. Off until the admin turns it on. */
  enabled: boolean;
  /** The longest automatic block. The admin decides afterwards whether it stays. */
  maxMinutes: number;
}

export interface Permissions {
  block: Record<BlockKind, BlockPermission>;
  /** IP addresses (or IPv4 ranges like 10.0.0.0/8) Guard never blocks on its own. */
  allowlist: string[];
}

export const DEFAULT_PERMISSIONS: Permissions = {
  block: {
    ip: { enabled: false, maxMinutes: 60 },
    user: { enabled: false, maxMinutes: 60 },
    key: { enabled: false, maxMinutes: 60 },
  },
  allowlist: ["127.0.0.1", "::1"],
};

export type AlertKind = "opened" | "escalated" | "blocked" | "repeat" | "silence";

export interface Alert {
  kind: AlertKind;
  incident: Incident;
  /** What the rule means, in plain words. */
  explain: string;
  /** One line, fixed text (no AI): works even if no model is running. */
  summary: string;
  block?: Block;
  at: string;
}

export interface GuardOptions {
  /** A GuardStore or the path of its SQLite file. */
  store: GuardStore | string;
  rules?: Rule[];
  /** Called for every alert. Errors are caught: a broken channel never stops Guard. */
  onAlert?: (alert: Alert) => void | Promise<void>;
  /** Records facts in a tamper-evident log (Studio passes Kipora's signed ledger). */
  audit?: (entries: Array<Record<string, unknown>>) => Promise<unknown>;
  /** Events and IP addresses are kept this long. Default 30 days. */
  retentionDays?: number;
  /** Critical incidents are repeated until the admin sees them. Default every 15 minutes. */
  repeatCriticalMin?: number;
  now?: () => Date;
}

export interface IngestResult {
  received: number;
  stored: number;
  /** Incidents opened or updated by these events. */
  incidents: string[];
}

const SEVERITY_TEXT: Record<Severity, string> = { low: "Low", medium: "Medium", high: "High", critical: "CRITICAL" };

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((n, p) => (n << 8) + Number(p), 0) >>> 0;
}

/** "203.0.113.5" in ["203.0.113.0/24"]? Exact match for IPv6. */
export function inAllowlist(ip: string, list: string[]): boolean {
  for (const entry of list) {
    const [net, bitsText] = entry.split("/");
    if (!bitsText) {
      if (entry === ip) return true;
      continue;
    }
    if (isIP(ip) !== 4 || isIP(net!) !== 4) continue;
    const bits = Number(bitsText);
    if (!(bits >= 0 && bits <= 32)) continue;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    if ((ipv4ToInt(ip) & mask) === (ipv4ToInt(net!) & mask)) return true;
  }
  return false;
}

export class Guard {
  readonly store: GuardStore;
  private readonly rules: Rule[];
  private readonly now: () => Date;
  private auditQueue: Array<Record<string, unknown>> = [];
  private timer: NodeJS.Timeout | null = null;
  private lastPurge = 0;

  constructor(private o: GuardOptions) {
    this.store = typeof o.store === "string" ? new GuardStore(o.store) : o.store;
    this.rules = o.rules ?? DEFAULT_RULES;
    this.now = o.now ?? (() => new Date());
  }

  // ---------- events ----------

  /** Checks and stores events from a source, then runs the rules. Call it only after the source proved itself. */
  async ingest(sourceId: string, inputs: GuardEventInput[]): Promise<IngestResult> {
    const now = this.now();
    const events = inputs.flatMap((e) => normalize(e, sourceId, now));
    const stored = this.store.insertEvents(events, now);
    const touched = new Set<string>();
    for (const e of stored) {
      if (e.type === "heartbeat") continue;
      for (const id of await this.evaluate(e)) touched.add(id);
    }
    await this.flushAudit();
    return { received: inputs.length, stored: stored.length, incidents: [...touched] };
  }

  /** Runs every rule on one stored event. Returns the incidents it opened or updated. */
  private async evaluate(e: StoredEvent): Promise<string[]> {
    const out: string[] = [];
    for (const rule of this.rules) {
      if (!matches(rule, e)) continue;
      const subject = subjectOf(rule.by, e);
      if (!subject) continue;
      // User names and key names can repeat across systems: those incidents are per source. IPs are global.
      const source = subject.kind === "ip" ? null : e.source;
      const since = new Date(new Date(e.at).getTime() - rule.windowMin * 60_000).toISOString();
      const m = this.store.matching({ types: rule.match.types, tag: rule.match.tag, kind: subject.kind, value: subject.value, source, since });
      const current = this.store.findCurrent(rule.id, subject.kind, subject.value, source, since);
      if (!current && m.count < rule.count) continue;
      const id = await this.upsert({
        rule: rule.id, title: rule.title, explain: rule.explain, severity: rule.severity, threshold: rule.count,
        kind: subject.kind, value: subject.value, source, at: e.at, count: m.count, seqs: m.seqs, current,
      });
      out.push(id);
      if (rule.block && rule.block.kind === subject.kind && !current) {
        await this.autoBlock(this.store.incident(id)!, rule.block.kind, subject.value, rule.block.minutes, rule.title);
      }
    }
    if (e.type === "login.succeeded") {
      const id = await this.loginAfterFailures(e);
      if (id) out.push(id);
    }
    return out;
  }

  private async loginAfterFailures(e: StoredEvent): Promise<string | null> {
    const r = SPECIAL_RULES.loginAfterFailures;
    const since = new Date(new Date(e.at).getTime() - r.windowMin * 60_000).toISOString();
    const byIp = e.ip ? this.store.matching({ types: ["login.failed"], kind: "ip", value: e.ip, since }) : { count: 0, seqs: [] };
    const byUser = e.user ? this.store.matching({ types: ["login.failed"], kind: "user", value: e.user, source: e.source, since }) : { count: 0, seqs: [] };
    if (Math.max(byIp.count, byUser.count) < r.failures) return null;
    const kind: BlockKind = e.user ? "user" : "ip";
    const value = (e.user ?? e.ip)!;
    const source = kind === "ip" ? null : e.source;
    const current = this.store.findCurrent(r.id, kind, value, source, since);
    const id = await this.upsert({
      rule: r.id, title: r.title, explain: r.explain, severity: r.severity, threshold: 1,
      kind, value, source, at: e.at, count: (current?.count ?? 0) + 1, seqs: [e.seq, ...byIp.seqs, ...byUser.seqs].slice(0, 50), current,
    });
    if (!current) await this.autoBlock(this.store.incident(id)!, kind, value, r.block.minutes, r.title);
    return id;
  }

  private async upsert(o: {
    rule: string; title: string; explain: string; severity: Severity; threshold: number;
    kind: BlockKind | "source"; value: string; source: string | null; at: string; count: number; seqs: number[]; current?: Incident;
  }): Promise<string> {
    const now = this.now();
    if (o.current) {
      const i = o.current;
      // Ten times the threshold: one step more serious, said once.
      // An acknowledged incident that grows that much is opened again; a false alarm stays quiet.
      const escalate = i.status !== "false-alarm" && o.count >= o.threshold * 10 && i.severity === o.severity && o.severity !== "critical";
      const severity = escalate ? SEVERITIES[SEVERITIES.indexOf(o.severity) + 1]! : i.severity;
      this.store.touchIncident(i.id, { lastAt: o.at, count: Math.max(o.count, i.count), severity: higher(severity, i.severity) });
      this.store.linkEvents(i.id, o.seqs.slice(0, 5));
      if (escalate) {
        if (i.status !== "open") this.store.decideIncident(i.id, "open", "guard", "It grew ten times after it was seen", this.now());
        const updated = this.store.incident(i.id)!;
        this.audit({ fact: "incident.escalated", incident: i.id, rule: o.rule, severity });
        await this.alert("escalated", updated, o.explain);
      }
      return i.id;
    }
    const inc = this.store.createIncident({
      rule: o.rule, title: o.title, severity: o.severity, subjectKind: o.kind, subjectValue: o.value, source: o.source,
      firstAt: o.at, lastAt: o.at, count: o.count,
    });
    this.store.linkEvents(inc.id, o.seqs);
    this.audit({ fact: "incident.opened", incident: inc.id, rule: o.rule, severity: o.severity, subjectKind: o.kind, count: o.count, at: now.toISOString() });
    await this.alert("opened", inc, o.explain);
    return inc.id;
  }

  // ---------- blocks ----------

  private async autoBlock(incident: Incident, kind: BlockKind, value: string, minutes: number, reason: string): Promise<void> {
    const perm = this.permissions().block[kind];
    if (!perm.enabled) return;
    if (kind === "ip" && inAllowlist(value, this.permissions().allowlist)) return;
    if (this.store.activeBlock(kind, value, this.now())) return;
    const mins = Math.max(1, Math.min(minutes, perm.maxMinutes));
    const block = this.store.addBlock({
      kind, value, reason, incidentId: incident.id, by: "guard",
      expiresAt: new Date(this.now().getTime() + mins * 60_000).toISOString(),
    }, this.now());
    this.audit({ fact: "block.created", block: block.id, kind, by: "guard", minutes: mins, incident: incident.id });
    await this.alert("blocked", incident, reason, block);
  }

  /** Is this request blocked? Each system asks before serving it. */
  isBlocked(o: { ip?: string | null; user?: string | null; key?: string | null }): Block | undefined {
    const now = this.now();
    const ip = o.ip?.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1");
    return (ip ? this.store.activeBlock("ip", ip, now) : undefined)
      ?? (o.user ? this.store.activeBlock("user", o.user, now) : undefined)
      ?? (o.key ? this.store.activeBlock("key", o.key, now) : undefined);
  }

  /** The admin blocks something by hand. `minutes` null: until lifted. */
  block(o: { kind: BlockKind; value: string; minutes: number | null; reason: string; by: string; incidentId?: string }): Block {
    if (o.kind === "ip" && !isIP(o.value)) throw new Error(`"${o.value}" is not an IP address`);
    const existing = this.store.activeBlock(o.kind, o.value, this.now());
    if (existing) this.store.liftBlock(existing.id, o.by, this.now());
    const block = this.store.addBlock({
      kind: o.kind, value: o.value, reason: o.reason, incidentId: o.incidentId ?? null, by: o.by,
      expiresAt: o.minutes === null ? null : new Date(this.now().getTime() + o.minutes * 60_000).toISOString(),
    }, this.now());
    this.audit({ fact: "block.created", block: block.id, kind: o.kind, by: o.by, minutes: o.minutes, incident: o.incidentId ?? null });
    void this.flushAudit();
    return block;
  }

  /** Lifts a block (the admin decided it should not stay). */
  lift(blockId: string, by: string): boolean {
    const ok = this.store.liftBlock(blockId, by, this.now());
    if (ok) { this.audit({ fact: "block.lifted", block: blockId, by }); void this.flushAudit(); }
    return ok;
  }

  /** The admin keeps a block longer, or for good (`minutes` null). */
  extend(blockId: string, minutes: number | null, by: string): boolean {
    const expires = minutes === null ? null : new Date(this.now().getTime() + minutes * 60_000).toISOString();
    const ok = this.store.setBlockExpiry(blockId, expires);
    if (ok) { this.audit({ fact: "block.changed", block: blockId, by, minutes }); void this.flushAudit(); }
    return ok;
  }

  // ---------- the admin's decisions ----------

  decide(incidentId: string, status: Exclude<IncidentStatus, "open"> | "open", by: string, note?: string): boolean {
    const ok = this.store.decideIncident(incidentId, status, by, note?.slice(0, 500) ?? null, this.now());
    if (ok) { this.audit({ fact: "incident.decided", incident: incidentId, status, by }); void this.flushAudit(); }
    return ok;
  }

  permissions(): Permissions {
    const p = this.store.getSetting<Partial<Permissions>>("permissions");
    return {
      block: { ...DEFAULT_PERMISSIONS.block, ...(p?.block ?? {}) },
      allowlist: p?.allowlist ?? DEFAULT_PERMISSIONS.allowlist,
    };
  }

  setPermissions(p: Permissions, by: string): Permissions {
    for (const entry of p.allowlist) {
      const [net, bits] = entry.split("/");
      if (!isIP(net!) || (bits !== undefined && !(Number(bits) >= 0 && Number(bits) <= 32 && isIP(net!) === 4))) {
        throw new Error(`"${entry}" is not an IP address or an IPv4 range like 10.0.0.0/8`);
      }
    }
    for (const [kind, perm] of Object.entries(p.block)) {
      if (!(perm.maxMinutes >= 1 && perm.maxMinutes <= 7 * 24 * 60)) throw new Error(`${kind}: the longest automatic block must be between 1 minute and 7 days`);
    }
    this.store.setSetting("permissions", p);
    this.audit({ fact: "permissions.changed", by, block: p.block, allowlist: p.allowlist.length });
    void this.flushAudit();
    return this.permissions();
  }

  // ---------- sources ----------

  /** A source that sends signed events. The secret is shown once. */
  addSource(name: string, heartbeatMin: number | null = null): Source & { secret: string | null } {
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(name)) throw new Error("The name must be lower-case letters, digits and dashes (2 to 40)");
    if (this.store.sourceByName(name)) throw new Error(`A source "${name}" already exists`);
    const s = this.store.addSource({ name, kind: "push", heartbeatMin });
    this.audit({ fact: "source.added", source: s.id, name });
    void this.flushAudit();
    return s;
  }

  /** A source Guard feeds itself (a log file, Kipora's own server). Created once, then reused. */
  ensureSource(name: string, kind: "log" | "internal", heartbeatMin: number | null = null): Source {
    return this.store.sourceByName(name) ?? this.store.addSource({ name, kind, heartbeatMin, id: `${kind}_${name}` });
  }

  // ---------- time ----------

  /** The work that does not wait for an event: quiet sensors, repeated critical alerts, deleting old data. */
  async tick(): Promise<void> {
    const now = this.now();
    for (const s of this.store.sources()) {
      if (!s.active || !s.heartbeatMin) continue;
      const last = new Date(s.lastEventAt ?? s.createdAt).getTime();
      if (now.getTime() - last < s.heartbeatMin * 60_000) continue;
      if (this.store.findCurrent(SPECIAL_RULES.silence.id, "source", s.id, s.id, now.toISOString())) continue;
      const inc = this.store.createIncident({
        rule: SPECIAL_RULES.silence.id, title: `${SPECIAL_RULES.silence.title}: ${s.name}`, severity: SPECIAL_RULES.silence.severity,
        subjectKind: "source", subjectValue: s.id, source: s.id, firstAt: now.toISOString(), lastAt: now.toISOString(), count: 1,
      });
      this.audit({ fact: "incident.opened", incident: inc.id, rule: SPECIAL_RULES.silence.id, severity: inc.severity, source: s.id });
      await this.alert("silence", inc, SPECIAL_RULES.silence.explain);
    }
    const every = (this.o.repeatCriticalMin ?? 15) * 60_000;
    for (const i of this.store.incidents({ status: "open" })) {
      if (i.severity !== "critical") continue;
      if (i.notifiedAt && now.getTime() - new Date(i.notifiedAt).getTime() < every) continue;
      await this.alert("repeat", i, this.explain(i.rule));
    }
    if (now.getTime() - this.lastPurge > 3_600_000) {
      this.lastPurge = now.getTime();
      this.store.purge(new Date(now.getTime() - (this.o.retentionDays ?? 30) * 86_400_000).toISOString());
    }
    await this.flushAudit();
  }

  start(everyMs = 30_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => { this.tick().catch(() => {}); }, everyMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.flushAudit();
  }

  close(): void {
    this.store.close();
  }

  // ---------- reading ----------

  explain(ruleId: string): string {
    if (ruleId === SPECIAL_RULES.loginAfterFailures.id) return SPECIAL_RULES.loginAfterFailures.explain;
    if (ruleId === SPECIAL_RULES.silence.id) return SPECIAL_RULES.silence.explain;
    return this.rules.find((r) => r.id === ruleId)?.explain ?? "";
  }

  rulesInfo(): Array<{ id: string; title: string; explain: string; severity: Severity; count?: number; windowMin?: number; block?: Rule["block"] }> {
    const s = SPECIAL_RULES;
    return [
      ...this.rules.map((r) => ({ id: r.id, title: r.title, explain: r.explain, severity: r.severity, count: r.count, windowMin: r.windowMin, ...(r.block ? { block: r.block } : {}) })),
      { id: s.loginAfterFailures.id, title: s.loginAfterFailures.title, explain: s.loginAfterFailures.explain, severity: s.loginAfterFailures.severity, count: s.loginAfterFailures.failures, windowMin: s.loginAfterFailures.windowMin, block: s.loginAfterFailures.block },
      { id: s.silence.id, title: s.silence.title, explain: s.silence.explain, severity: s.silence.severity },
    ];
  }

  summary(i: Incident, block?: Block): string {
    const who = i.subjectKind === "ip" ? `address ${i.subjectValue}` : i.subjectKind === "user" ? `account ${i.subjectValue}`
      : i.subjectKind === "key" ? `API key ${i.subjectValue}` : `source ${this.store.source(i.subjectValue)?.name ?? i.subjectValue}`;
    const source = i.source && i.subjectKind !== "source" ? ` in ${this.store.source(i.source)?.name ?? i.source}` : "";
    const blocked = block ? ` Blocked ${block.expiresAt ? `until ${block.expiresAt.slice(0, 16).replace("T", " ")} UTC` : "until you lift it"}: you decide if it stays.` : "";
    return `[${SEVERITY_TEXT[i.severity]}] ${i.title}: ${who}${source}, ${i.count} event${i.count === 1 ? "" : "s"} since ${i.firstAt.slice(0, 16).replace("T", " ")} UTC.${blocked}`;
  }

  // ---------- inside ----------

  private async alert(kind: AlertKind, incident: Incident, explain: string, block?: Block): Promise<void> {
    const at = this.now();
    this.store.markNotified(incident.id, at);
    const alert: Alert = { kind, incident, explain, summary: this.summary(incident, block), at: at.toISOString(), ...(block ? { block } : {}) };
    try {
      await this.o.onAlert?.(alert);
    } catch {
      // A broken channel never stops Guard; the incident is in Studio either way.
    }
  }

  private audit(entry: Record<string, unknown>): void {
    if (this.o.audit) this.auditQueue.push(entry);
  }

  /** Writes what is waiting to the audit log, in one go. */
  async flushAudit(): Promise<void> {
    if (!this.o.audit || !this.auditQueue.length) return;
    const entries = this.auditQueue;
    this.auditQueue = [];
    try {
      await this.o.audit(entries);
    } catch {
      this.auditQueue.unshift(...entries);
    }
  }
}

export type { GuardEvent };
