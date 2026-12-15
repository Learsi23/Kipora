import { describe, expect, it } from "vitest";
import { MemoryStore, MemoryVectorStore } from "@kipora/ledger";
import { callTool, mockEmbedder, mockProvider, router, say } from "@kipora/models";
import { SqliteStore } from "@kipora/store-sqlite";
import { Kipora, QuotaError, agent, knowledgeBase, rememberTool, workflow } from "../src/index.ts";

const support = (tools: Parameters<typeof agent>[0]["tools"] = []) =>
  agent({ name: "support", instructions: "You are support.", tools, model: router({ tiers: ["cloud/m"] }) });
const many = (text: string, n = 20) => Array.from({ length: n }, () => say(text));

describe("tenants", () => {
  for (const [name, makeStore] of [["memory", () => new MemoryStore()], ["sqlite", () => new SqliteStore()]] as const) {
    it(`each run belongs to its tenant; lists and costs filter by tenant (${name})`, async () => {
      const store = makeStore();
      const k = new Kipora({
        store, agents: [support()],
        providers: [mockProvider({ id: "cloud", script: many("hello"), pricing: { default: { input: 1_000, output: 0 } } })],
      });
      const a = await k.run("support", "hello", { tenantId: "acme" });
      await k.run("support", "hello", { tenantId: "acme" });
      await k.run("support", "hello", { tenantId: "beta" });
      await k.run("support", "hello");
      expect(a.tenantId).toBe("acme");
      expect((await store.listRuns!({ tenantId: "acme" })).map((r) => r.tenantId)).toEqual(["acme", "acme"]);
      const byTenant = await k.costReport({ groupBy: "tenant" });
      expect(Object.fromEntries(byTenant.map((r) => [r.key, r.count]))).toEqual({ acme: 2, beta: 1, "": 1 });
      expect((await k.costReport({ groupBy: "model", tenantId: "beta" }))[0]).toMatchObject({ key: "cloud/m", count: 1 });
      expect((await k.events(a.id))[0]!.payload.tenantId).toBe("acme");
    });
  }

  it("rejects bad tenant ids and requires one when configured", async () => {
    const k = new Kipora({ agents: [support()], providers: [mockProvider({ id: "cloud", script: many("hello") })], tenants: { required: true } });
    await expect(k.run("support", "hello")).rejects.toThrow(/needs a tenantId/);
    await expect(k.run("support", "hello", { tenantId: "a/b" })).rejects.toThrow(/Invalid/);
    expect((await k.run("support", "hello", { tenantId: "acme" })).status).toBe("completed");
  });

  it("each tenant uses its own providers (its own API keys)", async () => {
    const acme = mockProvider({ id: "cloud", script: many("answer with ACME's key") });
    const k = new Kipora({
      agents: [support()], providers: [],
      tenants: { providers: (t) => (t === "acme" ? [acme] : []) },
    });
    expect((await k.run("support", "hello", { tenantId: "acme" })).output).toBe("answer with ACME's key");
    // beta has no key for "cloud": the run fails clearly, nothing is sent anywhere.
    const beta = await k.run("support", "hello", { tenantId: "beta" });
    expect(beta).toMatchObject({ status: "failed" });
    expect(beta.error).toMatch(/cloud/);
    expect(acme.calls).toHaveLength(1);
  });

  it("daily quotas: runs per day and spend per day", async () => {
    const pricing = { default: { input: 10_000, output: 0 } }; // 100 tokens in = 1 USD per call
    const k = new Kipora({
      agents: [support()], providers: [mockProvider({ id: "cloud", script: many("hello"), pricing })],
      tenants: { quota: (t) => (t === "acme" ? { maxRunsPerDay: 2 } : t === "beta" ? { maxUsdPerDay: 1.5 } : undefined) },
    });
    await k.run("support", "1", { tenantId: "acme" });
    await k.run("support", "2", { tenantId: "acme" });
    await expect(k.run("support", "3", { tenantId: "acme" })).rejects.toBeInstanceOf(QuotaError);
    expect((await k.run("support", "another customer", { tenantId: "gamma" })).status).toBe("completed");

    expect((await k.run("support", "1", { tenantId: "beta" })).costUsd).toBeCloseTo(1);
    expect((await k.run("support", "2", { tenantId: "beta" })).status).toBe("completed"); // 1 < 1.5: still allowed
    await expect(k.run("support", "3", { tenantId: "beta" })).rejects.toThrow(/daily spend limit/);
  });

  it("a spend quota reached in the middle of a run fails that run (code quota)", async () => {
    const pricing = { default: { input: 10_000, output: 0 } };
    // The first answer is cut off (max_tokens): Kipora retries, but the first call already spent the day's 1 USD.
    const r = await new Kipora({
      agents: [agent({ name: "x", instructions: "", tools: [], model: router({ tiers: ["cloud/m"] }) })],
      providers: [mockProvider({ id: "cloud", pricing, script: [{ ...say(""), stopReason: "max_tokens" }, say("ok")] })],
      tenants: { quota: () => ({ maxUsdPerDay: 1 }) },
    }).run("x", "hello", { tenantId: "acme" });
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/daily spend limit/);
  });

  it("threads never cross tenants", async () => {
    const llm = mockProvider({ id: "cloud", script: many("ok") });
    const k = new Kipora({ store: new MemoryStore(), agents: [support()], providers: [llm] });
    await k.run("support", "secret from ACME", { tenantId: "acme", threadId: "chat-1" });
    await k.run("support", "hello", { tenantId: "beta", threadId: "chat-1" });
    const seen = JSON.stringify(llm.calls[1]!.messages);
    expect(seen).not.toContain("secret from ACME");
  });

  it("memories are kept per tenant and person", async () => {
    const vectors = new MemoryVectorStore();
    const memory = knowledgeBase({ name: "memory", embedder: mockEmbedder(), store: vectors, trust: "trusted" });
    const k = new Kipora({
      agents: [support([rememberTool(memory)])],
      providers: [mockProvider({ id: "cloud", script: [callTool("remember", { fact: "prefiere email" }), say("ok")] })],
    });
    await k.run("support", "remember it", { tenantId: "acme", resourceId: "customer-42" });
    expect(await memory.count({ namespace: "acme:customer-42" })).toBe(1);
    expect(await memory.count({ namespace: "customer-42" })).toBe(0);
  });

  it("child agents of a workflow inherit its tenant and person", async () => {
    const wf = workflow({ name: "wf", run: async (ctx) => (await ctx.agent("child", "support", "hello")).output });
    const k = new Kipora({ store: new MemoryStore(), agents: [support()], workflows: [wf], providers: [mockProvider({ id: "cloud", script: many("hello") })] });
    const r = await k.run("wf", null, { tenantId: "acme", resourceId: "customer-42" });
    expect(r.status).toBe("completed");
    const runs = await k.store.listRuns!({ tenantId: "acme" });
    expect(runs.map((x) => x.agent).sort()).toEqual(["support", "wf"]);
    expect(runs.every((x) => x.resourceId === "customer-42")).toBe(true);
  });
});
