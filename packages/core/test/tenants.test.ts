import { describe, expect, it } from "vitest";
import { MemoryStore, MemoryVectorStore } from "@kipora/ledger";
import { callTool, mockEmbedder, mockProvider, router, say } from "@kipora/models";
import { SqliteStore } from "@kipora/store-sqlite";
import { Kipora, QuotaError, agent, knowledgeBase, rememberTool, workflow } from "../src/index.ts";

const soporte = (tools: Parameters<typeof agent>[0]["tools"] = []) =>
  agent({ name: "soporte", instructions: "Eres soporte.", tools, model: router({ tiers: ["cloud/m"] }) });
const many = (text: string, n = 20) => Array.from({ length: n }, () => say(text));

describe("tenants", () => {
  for (const [name, makeStore] of [["memory", () => new MemoryStore()], ["sqlite", () => new SqliteStore()]] as const) {
    it(`each run belongs to its tenant; lists and costs filter by tenant (${name})`, async () => {
      const store = makeStore();
      const k = new Kipora({
        store, agents: [soporte()],
        providers: [mockProvider({ id: "cloud", script: many("hola"), pricing: { default: { input: 1_000, output: 0 } } })],
      });
      const a = await k.run("soporte", "hola", { tenantId: "acme" });
      await k.run("soporte", "hola", { tenantId: "acme" });
      await k.run("soporte", "hola", { tenantId: "beta" });
      await k.run("soporte", "hola");
      expect(a.tenantId).toBe("acme");
      expect((await store.listRuns!({ tenantId: "acme" })).map((r) => r.tenantId)).toEqual(["acme", "acme"]);
      const byTenant = await k.costReport({ groupBy: "tenant" });
      expect(Object.fromEntries(byTenant.map((r) => [r.key, r.count]))).toEqual({ acme: 2, beta: 1, "": 1 });
      expect((await k.costReport({ groupBy: "model", tenantId: "beta" }))[0]).toMatchObject({ key: "cloud/m", count: 1 });
      expect((await k.events(a.id))[0]!.payload.tenantId).toBe("acme");
    });
  }

  it("rejects bad tenant ids and requires one when configured", async () => {
    const k = new Kipora({ agents: [soporte()], providers: [mockProvider({ id: "cloud", script: many("hola") })], tenants: { required: true } });
    await expect(k.run("soporte", "hola")).rejects.toThrow(/needs a tenantId/);
    await expect(k.run("soporte", "hola", { tenantId: "a/b" })).rejects.toThrow(/Invalid/);
    expect((await k.run("soporte", "hola", { tenantId: "acme" })).status).toBe("completed");
  });

  it("each tenant uses its own providers (its own API keys)", async () => {
    const acme = mockProvider({ id: "cloud", script: many("respuesta con la clave de ACME") });
    const k = new Kipora({
      agents: [soporte()], providers: [],
      tenants: { providers: (t) => (t === "acme" ? [acme] : []) },
    });
    expect((await k.run("soporte", "hola", { tenantId: "acme" })).output).toBe("respuesta con la clave de ACME");
    // beta has no key for "cloud": the run fails clearly, nothing is sent anywhere.
    const beta = await k.run("soporte", "hola", { tenantId: "beta" });
    expect(beta).toMatchObject({ status: "failed" });
    expect(beta.error).toMatch(/cloud/);
    expect(acme.calls).toHaveLength(1);
  });

  it("daily quotas: runs per day and spend per day", async () => {
    const pricing = { default: { input: 10_000, output: 0 } }; // 100 tokens in = 1 USD per call
    const k = new Kipora({
      agents: [soporte()], providers: [mockProvider({ id: "cloud", script: many("hola"), pricing })],
      tenants: { quota: (t) => (t === "acme" ? { maxRunsPerDay: 2 } : t === "beta" ? { maxUsdPerDay: 1.5 } : undefined) },
    });
    await k.run("soporte", "1", { tenantId: "acme" });
    await k.run("soporte", "2", { tenantId: "acme" });
    await expect(k.run("soporte", "3", { tenantId: "acme" })).rejects.toBeInstanceOf(QuotaError);
    expect((await k.run("soporte", "otro cliente", { tenantId: "gamma" })).status).toBe("completed");

    expect((await k.run("soporte", "1", { tenantId: "beta" })).costUsd).toBeCloseTo(1);
    expect((await k.run("soporte", "2", { tenantId: "beta" })).status).toBe("completed"); // 1 < 1.5: still allowed
    await expect(k.run("soporte", "3", { tenantId: "beta" })).rejects.toThrow(/daily spend limit/);
  });

  it("a spend quota reached in the middle of a run fails that run (code quota)", async () => {
    const pricing = { default: { input: 10_000, output: 0 } };
    // The first answer is cut off (max_tokens): Kipora retries, but the first call already spent the day's 1 USD.
    const r = await new Kipora({
      agents: [agent({ name: "x", instructions: "", tools: [], model: router({ tiers: ["cloud/m"] }) })],
      providers: [mockProvider({ id: "cloud", pricing, script: [{ ...say(""), stopReason: "max_tokens" }, say("ok")] })],
      tenants: { quota: () => ({ maxUsdPerDay: 1 }) },
    }).run("x", "hola", { tenantId: "acme" });
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/daily spend limit/);
  });

  it("threads never cross tenants", async () => {
    const llm = mockProvider({ id: "cloud", script: many("vale") });
    const k = new Kipora({ store: new MemoryStore(), agents: [soporte()], providers: [llm] });
    await k.run("soporte", "secreto de ACME", { tenantId: "acme", threadId: "chat-1" });
    await k.run("soporte", "hola", { tenantId: "beta", threadId: "chat-1" });
    const seen = JSON.stringify(llm.calls[1]!.messages);
    expect(seen).not.toContain("secreto de ACME");
  });

  it("memories are kept per tenant and person", async () => {
    const vectors = new MemoryVectorStore();
    const memoria = knowledgeBase({ name: "memoria", embedder: mockEmbedder(), store: vectors, trust: "trusted" });
    const k = new Kipora({
      agents: [soporte([rememberTool(memoria)])],
      providers: [mockProvider({ id: "cloud", script: [callTool("remember", { fact: "prefiere email" }), say("ok")] })],
    });
    await k.run("soporte", "recuérdalo", { tenantId: "acme", resourceId: "cliente-42" });
    expect(await memoria.count({ namespace: "acme:cliente-42" })).toBe(1);
    expect(await memoria.count({ namespace: "cliente-42" })).toBe(0);
  });

  it("child agents of a workflow inherit its tenant and person", async () => {
    const wf = workflow({ name: "wf", run: async (ctx) => (await ctx.agent("hijo", "soporte", "hola")).output });
    const k = new Kipora({ store: new MemoryStore(), agents: [soporte()], workflows: [wf], providers: [mockProvider({ id: "cloud", script: many("hola") })] });
    const r = await k.run("wf", null, { tenantId: "acme", resourceId: "cliente-42" });
    expect(r.status).toBe("completed");
    const runs = await k.store.listRuns!({ tenantId: "acme" });
    expect(runs.map((x) => x.agent).sort()).toEqual(["soporte", "wf"]);
    expect(runs.every((x) => x.resourceId === "cliente-42")).toBe(true);
  });
});
