import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { MemoryStore } from "@kipora/ledger";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { SqliteStore } from "@kipora/store-sqlite";
import { ApprovalError, Kipora, agent, tool, webhookNotifier, type ApprovalRequest, type Notifier } from "../src/index.ts";

// Business names stay in Spanish (see the language conventions).
function setup(opts: { approval?: boolean | ((a: { monto: number }) => boolean); store?: MemoryStore | SqliteStore; notifiers?: Notifier[] } = {}) {
  const pagos: number[] = [];
  const reembolsar = tool({
    name: "reembolsar",
    description: "Devuelve dinero",
    input: z.object({ monto: z.number(), tarjeta: z.string().optional() }),
    effect: "unsafe",
    policy: { approval: opts.approval ?? true },
    run: ({ monto }) => {
      pagos.push(monto);
      return "reembolso hecho";
    },
  });
  const seen: ApprovalRequest[] = [];
  const recorder: Notifier = { name: "recorder", approvalRequested: async (r) => void seen.push(r) };
  const make = (script: Parameters<typeof mockProvider>[0]["script"]) => {
    const llm = mockProvider({ id: "m", script });
    const k = new Kipora({
      store: opts.store ?? new MemoryStore(),
      providers: [llm],
      notifiers: opts.notifiers ?? [recorder],
      agents: [agent({ name: "soporte", instructions: "", tools: [reembolsar], model: router({ tiers: ["m/x"] }) })],
    });
    return { k, llm };
  };
  return { pagos, seen, make };
}

afterEach(() => vi.unstubAllGlobals());

describe("human approval", () => {
  it("pauses before the tool runs, notifies once, and runs it after approval", async () => {
    const { pagos, seen, make } = setup();
    const { k, llm } = make([callTool("reembolsar", { monto: 30 }, "c1"), say("Reembolso hecho")]);

    const r1 = await k.run("soporte", "devuélveme 30");
    expect(r1.status).toBe("paused");
    expect(r1.pause).toMatchObject({ reason: "approval_required", tool: "reembolsar", stepKey: "tool:0:0", args: { monto: 30 } });
    expect(pagos).toEqual([]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ runId: r1.id, agent: "soporte", tool: "reembolsar", args: { monto: 30 } });

    const pending = await k.pendingApprovals();
    expect(pending.map((p) => p.stepKey)).toEqual(["tool:0:0"]);

    const r2 = await k.decide(r1.id, "tool:0:0", { approved: true, by: "ana" });
    expect(r2).toMatchObject({ status: "completed", output: "Reembolso hecho" });
    expect(pagos).toEqual([30]);
    expect(llm.calls).toHaveLength(2); // the first model call is replayed, not repeated
    expect(await k.pendingApprovals()).toEqual([]);

    const types = (await k.events(r1.id)).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(["approval.requested", "notification.sent", "run.paused", "approval.granted", "tool.completed"]));
    expect((await k.verify(r1.id)).ok).toBe(true);
  });

  it("denied: the tool never runs and the model is told why", async () => {
    const { pagos, make } = setup();
    const { k, llm } = make([callTool("reembolsar", { monto: 500 }), say("Lo siento, no fue aprobado")]);
    const r1 = await k.run("soporte", "devuélveme 500");
    const r2 = await k.decide(r1.id, r1.pause!.stepKey, { approved: false, by: "ana", note: "supera el límite del cliente" });
    expect(r2.status).toBe("completed");
    expect(pagos).toEqual([]);
    const toolMsg = llm.calls[1]!.messages.find((m) => m.role === "tool");
    expect(toolMsg?.content).toMatch(/Denied by a human reviewer \(ana\): supera el límite del cliente/);
    const denied = (await k.events(r1.id)).find((e) => e.type === "approval.denied");
    expect(denied?.payload).toMatchObject({ by: "ana", note: "supera el límite del cliente" });
  });

  it("a function decides when approval is needed", async () => {
    const { pagos, make } = setup({ approval: (a) => a.monto > 50 });
    const { k } = make([callTool("reembolsar", { monto: 20 }), say("ok")]);
    expect((await k.run("soporte", "x")).status).toBe("completed");
    expect(pagos).toEqual([20]);
  });

  it("resume() without a decision stays paused, without asking or notifying again", async () => {
    const { seen, make } = setup();
    const { k } = make([callTool("reembolsar", { monto: 30 }), say("ok")]);
    const r1 = await k.run("soporte", "x");
    const again = await k.resume(r1.id);
    expect(again.status).toBe("paused");
    expect(seen).toHaveLength(1);
    expect((await k.events(r1.id)).filter((e) => e.type === "approval.requested")).toHaveLength(1);
  });

  it("decide() rejects unknown steps, double decisions and an empty `by`", async () => {
    const { make } = setup();
    const { k } = make([callTool("reembolsar", { monto: 30 }), say("ok")]);
    const r1 = await k.run("soporte", "x");
    await expect(k.decide(r1.id, "tool:9:9", { approved: true, by: "ana" })).rejects.toBeInstanceOf(ApprovalError);
    await expect(k.decide(r1.id, "tool:0:0", { approved: true, by: "  " })).rejects.toThrow(/by/);
    await k.decide(r1.id, "tool:0:0", { approved: true, by: "ana" });
    await expect(k.decide(r1.id, "tool:0:0", { approved: false, by: "luis" })).rejects.toBeInstanceOf(ApprovalError);
  });

  it("works across instances: one process asks, another one decides (SQLite file)", async () => {
    const store = new SqliteStore();
    const { pagos, make } = setup({ store });
    const r1 = await make([callTool("reembolsar", { monto: 30 })]).k.run("soporte", "x");
    const r2 = await make([say("hecho")]).k.decide(r1.id, "tool:0:0", { approved: true, by: "ana" });
    expect(r2.status).toBe("completed");
    expect(pagos).toEqual([30]);
  });

  it("secrets in the arguments are redacted before reaching the notifiers", async () => {
    const { seen, make } = setup();
    const { k } = make([callTool("reembolsar", { monto: 30, tarjeta: "4111 1111 1111 1111" })]);
    await k.run("soporte", "x");
    expect(seen[0]!.args).toEqual({ monto: 30, tarjeta: "****1111" });
  });

  it("a failing notifier is recorded, and the run is still paused correctly", async () => {
    const broken: Notifier = { name: "broken", approvalRequested: async () => { throw new Error("smtp down"); } };
    const { make } = setup({ notifiers: [broken] });
    const { k } = make([callTool("reembolsar", { monto: 30 })]);
    const r = await k.run("soporte", "x");
    expect(r.status).toBe("paused");
    const failed = (await k.events(r.id)).find((e) => e.type === "notification.failed");
    expect(failed?.payload).toMatchObject({ notifier: "broken", error: "smtp down" });
  });
});

describe("webhookNotifier", () => {
  const req: ApprovalRequest = { runId: "run_1", agent: "soporte", stepKey: "tool:0:0", tool: "reembolsar", args: { monto: 30 }, requestedAt: "2026-12-05T10:00:00.000Z" };

  function stub(status = 200) {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response("ok", { status }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("json: posts the request with a link to decide", async () => {
    const f = stub();
    await webhookNotifier({ url: "https://hooks.example/x", apiBaseUrl: "https://kipora.example/" }).approvalRequested(req);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("https://hooks.example/x");
    expect(JSON.parse(String(init.body))).toMatchObject({ ...req, decideUrl: "https://kipora.example/runs/run_1/approvals/tool%3A0%3A0" });
  });

  it("slack: posts a { text } message", async () => {
    const f = stub();
    await webhookNotifier({ url: "https://hooks.slack.example/T/B/x", format: "slack" }).approvalRequested(req);
    const body = JSON.parse(String(f.mock.calls[0]![1].body));
    expect(Object.keys(body)).toEqual(["text"]);
    expect(body.text).toMatch(/Approval needed.*reembolsar/s);
  });

  it("throws on a non-2xx answer (Kipora records it as notification.failed)", async () => {
    stub(500);
    await expect(webhookNotifier({ url: "https://hooks.example/x" }).approvalRequested(req)).rejects.toThrow(/500/);
  });
});
