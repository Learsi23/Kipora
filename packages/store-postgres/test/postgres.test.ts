/**
 * Integration tests against a real Postgres (docker compose up -d && pnpm db:migrate).
 * Skipped automatically if the database is not reachable.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { z } from "zod";
import { Ledger, encryptedStore, generateEncryptionKey, parseEncryptionKeys, type KiporaEvent } from "@kipora/ledger";
import { callTool, mockEmbedder, mockProvider, router, say } from "@kipora/models";
import { Kipora, RunLockedError, agent, knowledgeBase, tool, workflow } from "@kipora/core";
import { PostgresStore, PostgresSubjectKeyStore, PostgresVectorStore, migrate } from "../src/index.ts";

const APP_URL = process.env.KIPORA_PG_URL ?? "postgres://kipora_app:kipora_app_dev@127.0.0.1:5434/kipora";
const ADMIN_URL = process.env.KIPORA_PG_ADMIN_URL ?? "postgres://kipora_admin:kipora_admin_dev@127.0.0.1:5434/kipora";

async function reachable(): Promise<boolean> {
  const c = new pg.Client({ connectionString: ADMIN_URL, connectionTimeoutMillis: 1500 });
  try {
    await c.connect();
    await c.end();
    return true;
  } catch {
    return false;
  }
}

const available = await reachable();
if (!available && process.env.KIPORA_REQUIRE_PG === "1") {
  throw new Error(`KIPORA_REQUIRE_PG=1 but Postgres is not reachable at ${ADMIN_URL.replace(/:[^:@/]+@/, ":***@")}`);
}
if (!available) console.warn("[store-postgres] Postgres not reachable: skipping. Run `pnpm db:up && pnpm db:migrate`.");

const stores: PostgresStore[] = [];
const newStore = () => {
  const s = new PostgresStore(APP_URL);
  stores.push(s);
  return s;
};
const now = () => new Date().toISOString();
const newRunId = () => `run_test_${crypto.randomUUID()}`;

describe.skipIf(!available)("PostgresStore", () => {
  beforeAll(async () => {
    await migrate(ADMIN_URL, { appRole: "kipora_app" });
  });
  afterAll(async () => {
    await Promise.all(stores.map((s) => s.close()));
  });

  it("migrate() can run several times", async () => {
    await migrate(ADMIN_URL, { appRole: "kipora_app" });
  });

  it("stores runs and events; the hash chain survives the JSONB round trip", async () => {
    const store = newStore();
    const id = newRunId();
    await store.createRun({ id, agent: "a", status: "running", input: { mensaje: "¿Dónde está mi pedido?", n: [1, 2.5, -3] },
      output: null, costUsd: 0, tokensIn: 0, tokensOut: 0, createdAt: now(), updatedAt: now() });
    const ledger = new Ledger(store);
    // Keys deliberately out of order, nested values, unicode, floats, booleans, null
    await ledger.append(id, "run.started", { zeta: 1, alpha: { b: [3, { y: 2, x: 1 }], a: "ñandú 🦙" }, ok: true, nada: null });
    await ledger.append(id, "model.responded", { costUsd: 0.000123, latencyMs: 4412, response: { text: "hola", toolCalls: [] } });
    await ledger.append(id, "run.completed", { output: "adiós" });
    await store.updateRun(id, { status: "completed", output: "adiós", costUsd: 0.000123, tokensIn: 10 });

    const run = await store.getRun(id);
    expect(run).toMatchObject({ status: "completed", output: "adiós", costUsd: 0.000123, tokensIn: 10 });
    expect(run?.input).toEqual({ mensaje: "¿Dónde está mi pedido?", n: [1, 2.5, -3] });
    expect(await new Ledger(store).verify(id)).toEqual({ ok: true, events: 3 });
  });

  it("rejects a duplicated seq", async () => {
    const store = newStore();
    const id = newRunId();
    await store.createRun({ id, agent: "a", status: "running", input: "", output: null, costUsd: 0, tokensIn: 0, tokensOut: 0, createdAt: now(), updatedAt: now() });
    const e = await new Ledger(store).append(id, "run.started", {});
    await expect(store.appendEvent({ ...e, id: crypto.randomUUID() } as KiporaEvent)).rejects.toThrow(/duplicate key/);
  });

  it("the app role cannot UPDATE, DELETE or TRUNCATE events", async () => {
    const store = newStore();
    await expect(store.pool.query("UPDATE kipora_events SET type = 'x'")).rejects.toThrow(/permission denied/);
    await expect(store.pool.query("DELETE FROM kipora_events")).rejects.toThrow(/permission denied/);
    await expect(store.pool.query("TRUNCATE kipora_events CASCADE")).rejects.toThrow(/permission denied/);
  });

  it("even the admin is stopped by the append-only triggers", async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    try {
      await expect(admin.query("UPDATE kipora_events SET type = 'x'")).rejects.toThrow(/append-only/);
      await expect(admin.query("DELETE FROM kipora_events")).rejects.toThrow(/append-only/);
      await expect(admin.query("TRUNCATE kipora_events CASCADE")).rejects.toThrow(/append-only/);
    } finally {
      await admin.end();
    }
  });

  it("countToolCalls counts one tool's calls across runs, since a given time", async () => {
    const store = newStore();
    const toolName = `tool_${crypto.randomUUID().slice(0, 8)}`;
    const before = now();
    for (const _ of [1, 2]) {
      const id = newRunId();
      await store.createRun({ id, agent: "a", status: "running", input: "", output: null, costUsd: 0, tokensIn: 0, tokensOut: 0, createdAt: now(), updatedAt: now() });
      const ledger = new Ledger(store);
      await ledger.append(id, "tool.called", { stepKey: "tool:0:0", tool: toolName, args: {} });
      await ledger.append(id, "tool.completed", { stepKey: "tool:0:0", tool: toolName, content: "ok" });
    }
    expect(await store.countToolCalls(toolName, before)).toBe(2);
    expect(await store.countToolCalls(toolName, new Date(Date.now() + 60_000).toISOString())).toBe(0);
    expect(await store.countToolCalls("other_tool_that_never_ran", before)).toBe(0);
  });

  it("vector store: search in SQL, metadata filters, replace and forget; the app role can delete vectors", async () => {
    const vectors = new PostgresVectorStore(newStore().pool);
    const name = `kb_${crypto.randomUUID().slice(0, 8)}`;
    const kb = knowledgeBase({ name, embedder: mockEmbedder(), store: vectors, trust: "trusted" });
    await kb.add([
      { id: "devoluciones", text: "Aceptamos devoluciones durante 30 días con el ticket.", metadata: { idioma: "es", version: 2 } },
      { id: "envios", text: "Los pedidos se envían con Correos en 48 horas.", metadata: { idioma: "es", version: 1 } },
    ]);
    const [top] = await kb.search("plazo para devoluciones con ticket", { k: 1 });
    expect(top).toMatchObject({ docId: "devoluciones" });
    expect(top!.score).toBeGreaterThan(0.3);
    expect((await kb.search("pedidos correos", { where: { version: 1 } })).map((h) => h.docId)).toEqual(["envios"]);
    expect(await kb.search("pedidos correos", { where: { version: "1" } })).toEqual([]); // 1 and "1" are different
    await kb.add([{ id: "envios", text: "Ahora enviamos con SEUR." }]);
    expect(await kb.count()).toBe(2);
    expect(await kb.remove()).toBe(2);
    await expect(kb.search("x", { where: { "a'; DROP TABLE x; --": 1 } })).rejects.toThrow(/Invalid metadata key/);
  });

  it("advisory lock: only one holder at a time, across separate pools (like separate processes)", async () => {
    const a = newStore();
    const b = newStore();
    const id = newRunId();
    const lock = await a.acquireRunLock(id);
    expect(lock).not.toBeNull();
    expect(await b.acquireRunLock(id)).toBeNull();
    await lock!.release();
    const again = await b.acquireRunLock(id);
    expect(again).not.toBeNull();
    await again!.release();
  });
});

describe.skipIf(!available)("Kipora on Postgres", () => {
  afterAll(async () => {
    await Promise.all(stores.map((s) => s.close()));
  });

  const consultas = { n: 0 };
  const consultarPedido = tool({
    name: "consultar_pedido",
    description: "Estado de un pedido",
    input: z.object({ pedidoId: z.string() }),
    effect: "read",
    run: ({ pedidoId }) => {
      consultas.n++;
      return { pedidoId, estado: "enviado" };
    },
  });
  const def = agent({ name: "soporte", instructions: "", tools: [consultarPedido], model: router({ tiers: ["m/x"] }) });

  it("a run that failed in one instance is finished by another one", async () => {
    consultas.n = 0;
    const llm1 = mockProvider({ id: "m", script: [callTool("consultar_pedido", { pedidoId: "1234" }), { throw: "down" }] });
    const r1 = await new Kipora({ store: newStore(), providers: [llm1], agents: [def] }).run("soporte", "¿Y mi pedido?");
    expect(r1.status).toBe("failed");

    const llm2 = mockProvider({ id: "m", script: [say("Está enviado")] });
    const k2 = new Kipora({ store: newStore(), providers: [llm2], agents: [def] });
    const r2 = await k2.resume(r1.id);
    expect(r2).toMatchObject({ status: "completed", output: "Está enviado" });
    expect(llm2.calls).toHaveLength(1);
    expect(consultas.n).toBe(1);
    expect((await k2.verify(r1.id)).ok).toBe(true);
  });

  it("approval: one instance pauses, listRuns/pendingApprovals see it, another instance decides", async () => {
    const pagos: number[] = [];
    const reembolsar = tool({
      name: "reembolsar", description: "Devuelve dinero", input: z.object({ monto: z.number() }), effect: "unsafe",
      policy: { approval: true }, run: ({ monto }) => void pagos.push(monto),
    });
    const name = `aprobador_${crypto.randomUUID().slice(0, 8)}`;
    const def2 = agent({ name, instructions: "", tools: [reembolsar], model: router({ tiers: ["m/x"] }) });
    const kA = new Kipora({ store: newStore(), providers: [mockProvider({ id: "m", script: [callTool("reembolsar", { monto: 30 })] })], agents: [def2] });
    const r1 = await kA.run(name, "devuélveme 30");
    expect(r1.status).toBe("paused");

    const storeB = newStore();
    expect((await storeB.listRuns({ status: "paused", agent: name })).map((r) => r.id)).toEqual([r1.id]);
    const kB = new Kipora({ store: storeB, providers: [mockProvider({ id: "m", script: [say("hecho")] })], agents: [def2] });
    expect((await kB.pendingApprovals({ agent: name })).map((p) => p.stepKey)).toEqual(["tool:0:0"]);
    expect(await kB.decide(r1.id, "tool:0:0", { approved: true, by: "ana" })).toMatchObject({ status: "completed", output: "hecho" });
    expect(pagos).toEqual([30]);
    expect((await kB.verify(r1.id)).ok).toBe(true);
  });

  it("workflow over an encrypted Postgres store: sleeps, is woken by another instance, costs and plain text stay out of the DB", async () => {
    const keys = parseEncryptionKeys(generateEncryptionKey("k1"));
    const name = `wf_${crypto.randomUUID().slice(0, 8)}`;
    const wf = workflow({
      name,
      run: async (ctx, input: { dni: string }) => {
        await ctx.sleep("esperar", 50);
        return ctx.step("saludar", () => `hola ${input.dni}`);
      },
    });
    const raw1 = newStore();
    const k1 = new Kipora({ store: encryptedStore(raw1, keys), agents: [], providers: [], workflows: [wf] });
    const r = await k1.run(name, { dni: "12345678Z" });
    expect(r.status).toBe("waiting");
    const { rows } = await raw1.pool.query("SELECT input::text AS i, wake_at FROM kipora_runs WHERE id = $1", [r.id]);
    expect(rows[0].i).not.toContain("12345678Z");
    expect(rows[0].wake_at).toBe(r.wait!.until);

    await new Promise((res) => setTimeout(res, 80));
    const k2 = new Kipora({ store: encryptedStore(newStore(), keys), agents: [], providers: [], workflows: [wf] });
    const woken = await k2.wakeDue();
    expect(woken.find((x) => x.id === r.id)).toMatchObject({ status: "completed", output: "hola 12345678Z" });
    expect((await k2.verify(r.id)).ok).toBe(true);
    const report = await k2.costReport({ groupBy: "agent" });
    expect(report.find((row) => row.key === name)).toMatchObject({ count: 1, costUsd: 0 });
  });

  it("two instances resuming the same run at once: one wins, the other gets RunLockedError", async () => {
    const llm0 = mockProvider({ id: "m", script: [{ throw: "down" }] });
    const r0 = await new Kipora({ store: newStore(), providers: [llm0], agents: [def] }).run("soporte", "hola");
    expect(r0.status).toBe("failed");

    const slow = () => mockProvider({ id: "m", script: [async () => { await new Promise((r) => setTimeout(r, 300)); return say("ok"); }] });
    const kA = new Kipora({ store: newStore(), providers: [slow()], agents: [def] });
    const kB = new Kipora({ store: newStore(), providers: [slow()], agents: [def] });
    const results = await Promise.allSettled([kA.resume(r0.id), kB.resume(r0.id)]);

    const ok = results.filter((r) => r.status === "fulfilled");
    const locked = results.filter((r) => r.status === "rejected" && r.reason instanceof RunLockedError);
    expect(ok).toHaveLength(1);
    expect(locked).toHaveLength(1);
    expect((await kA.verify(r0.id)).ok).toBe(true);
  });
});

describe.skipIf(!available)("Postgres: tenants and GDPR erasure (Phase 4)", () => {
  const subjectStores: PostgresSubjectKeyStore[] = [];
  beforeAll(async () => {
    await migrate(ADMIN_URL, { appRole: "kipora_app" });
  });
  afterAll(async () => {
    await Promise.all([...stores.map((s) => s.close()), ...subjectStores.map((s) => s.close())]);
    stores.length = 0;
  });

  it("filters runs and costs by tenant", async () => {
    const tenant = `t_${crypto.randomUUID().slice(0, 8)}`;
    const k = new Kipora({ store: newStore(), providers: [mockProvider({ id: "m", script: [say("a"), say("b")] })],
      agents: [agent({ name: "soporte", instructions: "", model: router({ tiers: ["m/x"] }) })] });
    await k.run("soporte", "1", { tenantId: tenant });
    await k.run("soporte", "2", { tenantId: tenant });
    expect(await k.store.listRuns!({ tenantId: tenant })).toHaveLength(2);
    expect(await k.costReport({ groupBy: "tenant", tenantId: tenant })).toEqual([expect.objectContaining({ key: tenant, count: 2 })]);
    expect(await k.costReport({ groupBy: "model", tenantId: tenant })).toEqual([expect.objectContaining({ key: "m/x", count: 2 })]);
  });

  it("erases a person: the app role deletes the key, never the events", async () => {
    const subjects = new PostgresSubjectKeyStore(APP_URL);
    subjectStores.push(subjects);
    const raw = newStore();
    // The key table is shared by every test run in this database: always the same (test-only) master key.
    const master = parseEncryptionKeys(`pgtest:${Buffer.alloc(32, 7).toString("base64")}`);
    const k = new Kipora({ store: encryptedStore(raw, master, { subjects }),
      providers: [mockProvider({ id: "m", script: [say("ok")] })],
      agents: [agent({ name: "soporte", instructions: "", model: router({ tiers: ["m/x"] }) })] });
    const person = `cliente-${crypto.randomUUID()}`;
    const r = await k.run("soporte", "mi DNI es 12345678Z", { resourceId: person });
    const { rows } = await raw.pool.query("SELECT input::text AS i, resource_id FROM kipora_runs WHERE id = $1", [r.id]);
    expect(rows[0].i).not.toContain("12345678Z");
    expect(rows[0].resource_id).toMatch(/^sub_/);
    const res = await k.eraseSubject(person, { by: "dpo" });
    expect(res.keyDeleted).toBe(true);
    expect((await k.store.getRun(r.id))!.input).toEqual({ _erased: true });
    expect((await k.verify(r.id))).toMatchObject({ ok: true });
    await expect(raw.pool.query("DELETE FROM kipora_events WHERE run_id = $1", [r.id])).rejects.toThrow();
  });
});

describe("connection errors", () => {
  it("a dead idle connection is logged, it does not crash the process", async () => {
    // No database needed: the pool is never used, only its "error" event.
    for (const store of [new PostgresStore(APP_URL), new PostgresVectorStore(APP_URL), new PostgresSubjectKeyStore(APP_URL)]) {
      expect(() => store.pool.emit("error", new Error("terminating connection due to administrator command"))).not.toThrow();
      await store.pool.end();
    }
  });

  it("a pool passed in keeps the listener its owner put on it", async () => {
    const pool = new pg.Pool({ connectionString: APP_URL });
    const seen: string[] = [];
    pool.on("error", (e) => seen.push(e.message));
    new PostgresVectorStore(pool);
    pool.emit("error", new Error("boom"));
    expect(seen).toEqual(["boom"]);
    expect(pool.listenerCount("error")).toBe(1);
    await pool.end();
  });
});
