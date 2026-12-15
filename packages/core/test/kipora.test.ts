import { describe, expect, it } from "vitest";
import { z } from "zod";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore, type KiporaEvent } from "@kipora/ledger";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { SqliteStore } from "@kipora/store-sqlite";
import { Kipora, RunLockedError, agent, parseRateLimit, tool } from "../src/index.ts";

// ---------- Example tools (business names stay in Spanish) ----------
function makeTools() {
  const log = { lookups: 0, emails: [] as string[], refunds: [] as number[], keys: [] as string[] };
  const lookUpOrder = tool({
    name: "look_up_order",
    description: "Status of an order",
    input: z.object({ orderId: z.string() }),
    effect: "read",
    run: ({ orderId }) => {
      log.lookups++;
      return { orderId, status: "shipped" };
    },
  });
  const sendEmail = tool({
    name: "send_email",
    description: "Sends an email",
    input: z.object({ to: z.string(), body: z.string() }),
    effect: "unsafe",
    run: ({ to }, ctx) => {
      log.emails.push(to);
      log.keys.push(ctx.idempotencyKey);
      return "shipped";
    },
  });
  const refund = tool({
    name: "refund",
    description: "Devuelve dinero",
    input: z.object({ amount: z.number() }),
    effect: "idempotent",
    policy: { maxPerRun: 1, args: (a) => (a.amount <= 100 ? true : `the amount ${a.amount} is over the maximum of 100`) },
    run: ({ amount }) => {
      log.refunds.push(amount);
      return "ok";
    },
  });
  return { log, lookUpOrder, sendEmail, refund };
}

/** Store that "crashes" (throws) the first time a given event is stored. Simulates the process dying. */
class CrashingStore extends MemoryStore {
  private crashed = false;
  constructor(private crashOn: (e: KiporaEvent) => boolean) {
    super();
  }
  override async appendEvent(e: KiporaEvent) {
    if (!this.crashed && this.crashOn(e)) {
      this.crashed = true;
      throw new Error("💥 the process died");
    }
    return super.appendEvent(e);
  }
}

const types = (events: KiporaEvent[]) => events.map((e) => e.type);

describe("Kipora: basic loop", () => {
  it("the agent uses a tool, answers, and everything ends up in the ledger", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "m", script: [callTool("look_up_order", { orderId: "1234" }), say("Your order 1234 has shipped.")] });
    const k = new Kipora({
      providers: [llm],
      agents: [agent({ name: "support", instructions: "Help", tools: [t.lookUpOrder], model: router({ tiers: ["m/x"] }) })],
    });

    const r = await k.run("support", "Where is my order 1234?");
    expect(r.status).toBe("completed");
    expect(r.output).toBe("Your order 1234 has shipped.");
    expect(r.tokensIn).toBe(200);
    expect(types(await k.events(r.id))).toEqual([
      "run.started", "model.requested", "model.responded", "tool.called", "tool.completed",
      "model.requested", "model.responded", "run.completed",
    ]);
    expect((await k.verify(r.id)).ok).toBe(true);
    // The model got the tool result in the second call
    expect(llm.calls[1]!.messages.at(-1)).toMatchObject({ role: "tool", name: "look_up_order" });
    // And the tool description as a JSON Schema
    expect(llm.calls[0]!.tools?.[0]?.parameters).toMatchObject({ type: "object", required: ["orderId"] });
  });
});

describe("Kipora: durability", () => {
  it("after a crash, resume() does not repeat model calls already made", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "m", script: [callTool("look_up_order", { orderId: "1" }), say("Done")] });
    const store = new CrashingStore((e) => e.type === "tool.completed");
    const k = new Kipora({
      store, providers: [llm],
      agents: [agent({ name: "a", instructions: "", tools: [t.lookUpOrder], model: router({ tiers: ["m/x"] }) })],
    });

    await expect(k.run("a", "hello")).rejects.toThrow(/died/);
    const id = store.runIds()[0]!;
    expect((await k.getRun(id))?.status).toBe("running"); // left "hanging", as after a power cut

    const r = await k.resume(id);
    expect(r.status).toBe("completed");
    expect(r.output).toBe("Done");
    expect(llm.calls).toHaveLength(2); // 1 before the crash + 1 after. Step 0 was NOT repeated.
    expect(t.log.lookups).toBe(2); // the "read" tool was repeated: that is safe
    expect((await k.verify(id)).ok).toBe(true);
  });

  it("an interrupted 'unsafe' tool pauses the run until a human decides", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "m", script: [callTool("send_email", { to: "ana@x.com", body: "hello" }), say("Email sent")] });
    const store = new CrashingStore((e) => e.type === "tool.completed");
    const k = new Kipora({
      store, providers: [llm],
      agents: [agent({ name: "a", instructions: "", tools: [t.sendEmail], model: router({ tiers: ["m/x"] }) })],
    });

    await expect(k.run("a", "send the email")).rejects.toThrow();
    const id = store.runIds()[0]!;
    expect(t.log.emails).toHaveLength(1); // the email DID go out, but was never recorded

    const paused = await k.resume(id);
    expect(paused.status).toBe("paused");
    expect(paused.pause).toMatchObject({ reason: "unsafe_tool_interrupted", tool: "send_email" });
    expect(t.log.emails).toHaveLength(1); // it was not sent again

    const again = await k.resume(id); // no decision: still paused
    expect(again.status).toBe("paused");

    const done = await k.resume(id, { unsafe: "skip" }); // a human checked that the email arrived
    expect(done.status).toBe("completed");
    expect(t.log.emails).toHaveLength(1);
    expect((await k.verify(id)).ok).toBe(true);
  });

  it("with unsafe: 'retry' it runs again with the SAME idempotency key", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "m", script: [callTool("send_email", { to: "ana@x.com", body: "hello" }), say("ok")] });
    const store = new CrashingStore((e) => e.type === "tool.completed");
    const k = new Kipora({
      store, providers: [llm],
      agents: [agent({ name: "a", instructions: "", tools: [t.sendEmail], model: router({ tiers: ["m/x"] }) })],
    });
    await expect(k.run("a", "x")).rejects.toThrow();
    const id = store.runIds()[0]!;
    await k.resume(id, { unsafe: "retry" });
    expect(t.log.keys).toHaveLength(2);
    expect(t.log.keys[0]).toBe(t.log.keys[1]);
  });

  it("with SQLite, another Kipora instance (another process) can resume", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kipora-"));
    const file = join(dir, "k.db");
    try {
      const t = makeTools();
      const script = [callTool("look_up_order", { orderId: "9" }), say("end")];
      const llm1 = mockProvider({ id: "m", script: [script[0]!, { throw: "down" }] });
      const def = agent({ name: "a", instructions: "", tools: [t.lookUpOrder], model: router({ tiers: ["m/x"] }) });

      const store1 = new SqliteStore(file);
      const r1 = await new Kipora({ store: store1, providers: [llm1], agents: [def] }).run("a", "hello");
      expect(r1.status).toBe("failed"); // the provider went down at step 1
      store1.close();

      const llm2 = mockProvider({ id: "m", script: [script[1]!] });
      const store2 = new SqliteStore(file);
      const r2 = await new Kipora({ store: store2, providers: [llm2], agents: [def] }).resume(r1.id);
      expect(r2.status).toBe("completed");
      expect(r2.output).toBe("end");
      expect(llm2.calls).toHaveLength(1);
      expect(t.log.lookups).toBe(1); // the tool already completed was not repeated
      expect((await store2.listEvents(r1.id)).length).toBeGreaterThan(5);
      store2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Kipora: run lock", () => {
  it("two concurrent resume() of the same run: one wins, the other gets RunLockedError", async () => {
    const llm = mockProvider({
      id: "m",
      // Two failures: the first one is retried with the same model, the second one makes the run fail.
      script: [{ throw: "down" }, { throw: "down" }, async () => { await new Promise((r) => setTimeout(r, 100)); return say("ok"); }, say("should not")],
    });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", model: router({ tiers: ["m/x"] }) })] });
    const r = await k.run("a", "x");
    expect(r.status).toBe("failed");
    const results = await Promise.allSettled([k.resume(r.id), k.resume(r.id)]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((x) => x.status === "rejected" && x.reason instanceof RunLockedError)).toHaveLength(1);
    // Once released it can be resumed again (it is already completed: no model call)
    expect((await k.resume(r.id)).status).toBe("completed");
    expect(llm.calls).toHaveLength(3);
  });
});

describe("Kipora: model router", () => {
  it("if the local model is down, escalates to the cloud and records it", async () => {
    const local = mockProvider({ id: "local", local: true, script: [{ throw: "down" }] });
    const cloud = mockProvider({ id: "cloud", script: [say("hello from the cloud")] });
    const k = new Kipora({ providers: [local, cloud], agents: [agent({ name: "a", instructions: "", model: router({ tiers: ["local/q", "cloud/c"] }) })] });
    const r = await k.run("a", "hello");
    expect(r.output).toBe("hello from the cloud");
    const esc = (await k.events(r.id)).find((e) => e.type === "model.escalated");
    expect(esc?.payload).toMatchObject({ from: "local/q", to: "cloud/c", reason: "error" });
  });

  it("with privacy local-only it NEVER uses the cloud, even if local fails", async () => {
    const local = mockProvider({ id: "local", local: true, script: [{ throw: "down" }] });
    const cloud = mockProvider({ id: "cloud", script: [say("should not")] });
    const k = new Kipora({
      providers: [local, cloud],
      agents: [agent({ name: "a", instructions: "", privacy: "local-only", model: router({ tiers: ["local/q", "cloud/c"] }) })],
    });
    const r = await k.run("a", "sensitive data");
    expect(r.status).toBe("failed");
    expect(cloud.calls).toHaveLength(0);
  });

  it("if the model gets the arguments wrong twice, escalates", async () => {
    const t = makeTools();
    const small = mockProvider({ id: "s", script: [callTool("look_up_order", { id: 1 }), callTool("look_up_order", { numero: 1 })] });
    const big = mockProvider({ id: "b", script: [callTool("look_up_order", { orderId: "1" }), say("ok")] });
    const k = new Kipora({
      providers: [small, big],
      agents: [agent({ name: "a", instructions: "", tools: [t.lookUpOrder], model: router({ tiers: ["s/m", "b/m"] }) })],
    });
    const r = await k.run("a", "x");
    expect(r.output).toBe("ok");
    expect(small.calls).toHaveLength(2);
    expect(t.log.lookups).toBe(1);
    const esc = (await k.events(r.id)).find((e) => e.type === "model.escalated");
    expect(esc?.payload.reason).toBe("invalid_output");
  });

  it("a cut-off response (max_tokens): retries once, then escalates", async () => {
    const garbage = { text: "ICU ICU ICU", toolCalls: [], usage: { inputTokens: 10, outputTokens: 1024 }, stopReason: "max_tokens" as const };
    const small = mockProvider({ id: "s", local: true, script: [garbage, garbage] });
    const big = mockProvider({ id: "b", script: [say("good answer")] });
    const k = new Kipora({ providers: [small, big], agents: [agent({ name: "a", instructions: "", model: router({ tiers: ["s/m", "b/m"] }) })] });
    const r = await k.run("a", "x");
    expect(r.output).toBe("good answer");
    expect(small.calls).toHaveLength(2);
    const esc = (await k.events(r.id)).find((e) => e.type === "model.escalated");
    expect(esc?.payload.detail).toMatch(/cut off/);

    // No other tier: fails in a controlled way instead of returning garbage
    const alone = mockProvider({ id: "s", local: true, script: [garbage, garbage] });
    const k2 = new Kipora({ providers: [alone], agents: [agent({ name: "a", instructions: "", model: router({ tiers: ["s/m"] }) })] });
    const r2 = await k2.run("a", "x");
    expect(r2.status).toBe("failed");
    expect(r2.output).toBeNull();
  });

  it("a refusal is an invalid output: retry the same model once, then escalate", async () => {
    const refusal = { text: "", toolCalls: [], usage: { inputTokens: 10, outputTokens: 0 }, stopReason: "refusal" as const };
    const first = mockProvider({ id: "a", script: [refusal, refusal] });
    const second = mockProvider({ id: "b", script: [say("answer from the second model")] });
    const k = new Kipora({ providers: [first, second], agents: [agent({ name: "x", instructions: "", model: router({ tiers: ["a/m", "b/m"] }) })] });
    const r = await k.run("x", "hello");
    expect(r.output).toBe("answer from the second model");
    expect(first.calls).toHaveLength(2);
    const esc = (await k.events(r.id)).find((e) => e.type === "model.escalated");
    expect(esc?.payload.detail).toMatch(/refus/);
  });

  it("the provider's raw assistant turn is passed back on the next call (needed for thinking blocks)", async () => {
    const t = makeTools();
    const raw = { provider: "l", model: "m", content: [{ type: "thinking", signature: "s" }] };
    const llm = mockProvider({ id: "l", script: [{ ...callTool("look_up_order", { orderId: "1" }), raw }, say("ok")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", tools: [t.lookUpOrder], model: router({ tiers: ["l/m"] }) })] });
    await k.run("a", "x");
    const assistantTurn = llm.calls[1]!.messages.find((m) => m.role === "assistant");
    expect(assistantTurn).toMatchObject({ raw });
  });

  it("a malformed tool call in the text: the same-model retry fixes it", async () => {
    const t = makeTools();
    const roto = say('spNeticiar_pedido {"orderId": "1234"}');
    const llm = mockProvider({ id: "l", local: true, script: [roto, callTool("look_up_order", { orderId: "1234" }), say("Enviado")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", tools: [t.lookUpOrder], model: router({ tiers: ["l/m"] }) })] });
    const r = await k.run("a", "my order?");
    expect(r).toMatchObject({ status: "completed", output: "Enviado" });
    const events = await k.events(r.id);
    expect(events.filter((e) => e.type === "model.failed")[0]?.payload.error).toMatch(/malformed/);
    expect(events.some((e) => e.payload.rejected === true)).toBe(true);
    expect((await k.verify(r.id)).ok).toBe(true);
  });

  it("a normal answer without JSON is not considered malformed even with tools offered", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "l", script: [say("Can you give me the order number? For example {1234}.")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", tools: [t.lookUpOrder], model: router({ tiers: ["l/m"] }) })] });
    expect((await k.run("a", "hello")).status).toBe("completed");
  });

  it("a transient provider error (500) is retried once with the same model", async () => {
    const local = mockProvider({ id: "local", local: true, script: [{ throw: "down" }, say("second time lucky")] });
    const cloud = mockProvider({ id: "cloud", script: [say("should not")] });
    const k = new Kipora({ providers: [local, cloud], agents: [agent({ name: "a", instructions: "", model: router({ tiers: ["local/q", "cloud/c"] }) })] });
    const r = await k.run("a", "x");
    expect(r.output).toBe("second time lucky");
    expect(cloud.calls).toHaveLength(0);
    expect(local.calls).toHaveLength(2);
  });

  it("a timeout also escalates", async () => {
    const slow = mockProvider({ id: "slow", local: true, script: [{ throw: "timeout" }] });
    const fast = mockProvider({ id: "fast", script: [say("fast")] });
    const k = new Kipora({ providers: [slow, fast], agents: [agent({ name: "a", instructions: "", model: router({ tiers: ["slow/m", "fast/m"], timeoutMs: 50 }) })] });
    const r = await k.run("a", "x");
    expect(r.output).toBe("fast");
    const failed = (await k.events(r.id)).find((e) => e.type === "model.failed");
    expect(failed?.payload.reason).toBe("timeout");
  });
});

describe("Kipora: safety and limits", () => {
  it("policy blocks disallowed arguments (amount > 100)", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "m", script: [callTool("refund", { amount: 500 }), say("No pude")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", tools: [t.refund], model: router({ tiers: ["m/x"] }) })] });
    const r = await k.run("a", "give me back 500");
    expect(t.log.refunds).toEqual([]);
    const blocked = (await k.events(r.id)).find((e) => e.type === "tool.blocked");
    expect(String(blocked?.payload.content)).toMatch(/is over the maximum/);
  });

  it("maxPerRun: the second call is blocked", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "m", script: [callTool("refund", { amount: 10 }), callTool("refund", { amount: 20 }), say("end")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", tools: [t.refund], model: router({ tiers: ["m/x"] }) })] });
    await k.run("a", "x");
    expect(t.log.refunds).toEqual([10]);
  });

  describe("rateLimit (across runs)", () => {
    const makeLimited = () => {
      const sent: string[] = [];
      const sendSms = tool({
        name: "send_sms",
        description: "Sends an SMS",
        input: z.object({ text: z.string() }),
        effect: "idempotent",
        policy: { rateLimit: "2/hour" },
        run: ({ text }) => {
          sent.push(text);
          return "ok";
        },
      });
      return { sent, sendSms };
    };
    const script = (n: number) => mockProvider({ id: "m", script: Array.from({ length: n }, (_, i) => [callTool("send_sms", { text: `sms ${i}` }), say("end")]).flat() });

    for (const [label, makeStore] of [["memory", () => new MemoryStore()], ["sqlite", () => new SqliteStore()]] as const) {
      it(`${label}: the third call within the window is blocked, even in a different run`, async () => {
        const { sent, sendSms } = makeLimited();
        const k = new Kipora({ store: makeStore(), providers: [script(3)], agents: [agent({ name: "a", instructions: "", tools: [sendSms], model: router({ tiers: ["m/x"] }) })] });
        await k.run("a", "1");
        await k.run("a", "2");
        const r3 = await k.run("a", "3");
        expect(sent).toEqual(["sms 0", "sms 1"]);
        const blocked = (await k.events(r3.id)).find((e) => e.type === "tool.blocked");
        expect(blocked?.payload).toMatchObject({ rateLimited: true });
        expect(String(blocked?.payload.content)).toMatch(/rate limit \(2\/hour\)/);
      });
    }

    it("without countToolCalls in the store, it still limits within the process", async () => {
      const { sent, sendSms } = makeLimited();
      const base = new MemoryStore();
      const store = Object.assign(Object.create(Object.getPrototypeOf(base)), base, { countToolCalls: undefined });
      const k = new Kipora({ store, providers: [script(3)], agents: [agent({ name: "a", instructions: "", tools: [sendSms], model: router({ tiers: ["m/x"] }) })] });
      for (const n of ["1", "2", "3"]) await k.run("a", n);
      expect(sent).toHaveLength(2);
    });

    it("rejects a malformed rateLimit when the tool is defined", () => {
      expect(() => tool({ name: "x", description: "", input: z.object({}), effect: "read", policy: { rateLimit: "10 per hour" }, run: () => 1 })).toThrow(/Invalid rateLimit/);
    });

    it("parses the accepted forms", () => {
      expect(parseRateLimit("10/hour")).toEqual({ max: 10, windowMs: 3_600_000 });
      expect(parseRateLimit("5 / minutes")).toEqual({ max: 5, windowMs: 60_000 });
      expect(parseRateLimit("100/d")).toEqual({ max: 100, windowMs: 86_400_000 });
      expect(() => parseRateLimit("0/hour")).toThrow();
    });
  });

  it("a tool the agent does not have is blocked", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "m", script: [callTool("delete_everything", {}), say("end")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", tools: [t.lookUpOrder], model: router({ tiers: ["m/x"] }) })] });
    const r = await k.run("a", "x");
    expect(types(await k.events(r.id))).toContain("tool.blocked");
  });

  it("detects loops (same tool and same arguments 3 times in a row)", async () => {
    const t = makeTools();
    const same = callTool("look_up_order", { orderId: "1" });
    const llm = mockProvider({ id: "m", script: [same, same, same, say("never")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", tools: [t.lookUpOrder], model: router({ tiers: ["m/x"] }) })] });
    const r = await k.run("a", "x");
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/Loop detected/);
    expect(t.log.lookups).toBe(2);
  });

  it("stops in a controlled way when the budget runs out", async () => {
    const t = makeTools();
    const usage = { inputTokens: 1_000_000, outputTokens: 0 }; // 1 USD per call at this price
    const llm = mockProvider({
      id: "m", pricing: { default: { input: 1, output: 1 } },
      script: [
        callTool("look_up_order", { orderId: "1" }, "c1", usage),
        callTool("look_up_order", { orderId: "2" }, "c2", usage),
        say("never arrives", usage),
      ],
    });
    const k = new Kipora({
      providers: [llm],
      agents: [agent({ name: "a", instructions: "", tools: [t.lookUpOrder], model: router({ tiers: ["m/x"] }), budget: { maxUsd: 1.5, maxTokensPerCall: 100 } })],
    });
    const r = await k.run("a", "x");
    // Call 1: 1 USD. Call 2: the estimate was small, so it is allowed → 2 USD.
    // Call 3: the limit is already exceeded → stopped before calling.
    expect(r.status).toBe("failed");
    expect(r.costUsd).toBeCloseTo(2);
    expect(llm.calls).toHaveLength(2);
    expect(types(await k.events(r.id))).toContain("budget.exceeded");
  });

  it("respeta maxSteps", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "m", script: [callTool("look_up_order", { orderId: "1" }), callTool("look_up_order", { orderId: "2" }), say("end")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", tools: [t.lookUpOrder], model: router({ tiers: ["m/x"] }), budget: { maxSteps: 2 } })] });
    const r = await k.run("a", "x");
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/2 steps/);
  });

  it("does not store secrets in the ledger", async () => {
    const llm = mockProvider({ id: "m", script: [say("ok")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", model: router({ tiers: ["m/x"] }) })] });
    const r = await k.run("a", "my api key is sk-proj-abcdefghijklmnopqrstuvwxyz123");
    const started = (await k.events(r.id))[0]!;
    expect(JSON.stringify(started.payload)).not.toContain("abcdefghijklmnopqrstuvwxyz123");
  });

  it("fails at startup if the agent configuration is impossible", () => {
    const cloud = mockProvider({ id: "cloud", script: [] });
    expect(() => new Kipora({ providers: [cloud], agents: [agent({ name: "a", instructions: "", privacy: "local-only", model: router({ tiers: ["cloud/c"] }) })] })).toThrow(/local-only/);
  });
});
