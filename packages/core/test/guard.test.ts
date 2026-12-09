import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MemoryVectorStore } from "@kipora/ledger";
import { callTool, mockEmbedder, mockProvider, router, say } from "@kipora/models";
import { Kipora, agent, knowledgeBase, tool, type GuardCall } from "../src/index.ts";

// A tiny version of the shop bots' guard: every "N kr" in the answer must come from a tool (or recall).
function pricesKnown(answer: string, calls: GuardCall[]): string | undefined {
  const known = new Set(calls.filter((c) => c.ok).flatMap((c) => [...c.content.matchAll(/\d+/g)].map((m) => m[0])));
  for (const m of answer.matchAll(/(\d+)\s*kr/g)) if (!known.has(m[1]!)) return `it mentions ${m[0]}, and no tool returned it.`;
  return undefined;
}

const price = tool({
  name: "price",
  description: "Price of a product",
  input: z.object({ sku: z.string() }),
  effect: "read",
  run: () => ({ sku: "A1", price: 190 }),
});

const guarded = (extra: Partial<Parameters<typeof agent>[0]> = {}) =>
  agent({
    name: "bot",
    instructions: "You sell things.",
    tools: [price],
    model: router({ tiers: ["m/x"] }),
    answerGuard: { check: pricesKnown, fallback: "Sorry, I can't confirm that." },
    ...extra,
  });

describe("operator context (runs:context)", () => {
  it("goes into the system prompt and is recorded in run.started", async () => {
    const llm = mockProvider({ id: "m", script: [say("Hi!")] });
    const k = new Kipora({ providers: [llm], agents: [guarded()] });
    const r = await k.run("bot", "hello", { context: "Speak like a pirate." });
    expect(llm.calls[0]!.system).toContain("Speak like a pirate.");
    expect((await k.events(r.id))[0]!.payload).toMatchObject({ context: "Speak like a pirate." });
  });

  it("refuses more than 8000 characters", async () => {
    const k = new Kipora({ providers: [mockProvider({ id: "m", script: [] })], agents: [guarded()] });
    await expect(k.run("bot", "hello", { context: "x".repeat(8001) })).rejects.toThrow(/8000/);
  });
});

describe("answerGuard", () => {
  it("accepts an amount a tool returned", async () => {
    const llm = mockProvider({ id: "m", script: [callTool("price", { sku: "A1" }), say("It costs 190 kr.")] });
    const k = new Kipora({ providers: [llm], agents: [guarded()] });
    const r = await k.run("bot", "how much is A1?");
    expect(r.output).toBe("It costs 190 kr.");
  });

  it("sends the reason back to the model, which can fix its answer", async () => {
    const llm = mockProvider({ id: "m", script: [say("It costs 99 kr."), callTool("price", { sku: "A1" }), say("It costs 190 kr.")] });
    const k = new Kipora({ providers: [llm], agents: [guarded()] });
    const r = await k.run("bot", "how much is A1?");
    expect(r.output).toBe("It costs 190 kr.");
    expect(llm.calls[1]!.messages.at(-1)!.content).toMatch(/Your answer was not sent: it mentions 99 kr/);
  });

  it("after two refusals the run ends with the fallback, and the ledger keeps what was rejected", async () => {
    const llm = mockProvider({ id: "m", script: [say("99 kr."), say("98 kr."), say("97 kr.")] });
    const k = new Kipora({ providers: [llm], agents: [guarded()] });
    const r = await k.run("bot", "how much is A1?");
    expect(r.output).toBe("Sorry, I can't confirm that.");
    expect(llm.calls).toHaveLength(3);
    const done = (await k.events(r.id)).find((e) => e.type === "run.completed")!.payload;
    expect(done).toMatchObject({ output: "Sorry, I can't confirm that.", rejected: "97 kr.", guarded: expect.stringMatching(/97 kr/) });
  });

  it("passages from automatic recall count as known, like a tool result", async () => {
    const kb = knowledgeBase({ name: "faq", embedder: mockEmbedder(), store: new MemoryVectorStore(), trust: "trusted" });
    await kb.add([{ id: "shipping", text: "Shipping costs 49 kr and is free from 499 kr." }]);
    const llm = mockProvider({ id: "m", script: [say("Shipping is 49 kr, free from 499 kr.")] });
    const k = new Kipora({ providers: [llm], agents: [guarded({ memory: { recall: { kb, k: 1, minScore: 0 } } })] });
    const r = await k.run("bot", "How much is shipping?");
    expect(r.output).toBe("Shipping is 49 kr, free from 499 kr.");
  });

  it("every rejected attempt stays in the ledger", async () => {
    const llm = mockProvider({ id: "m", script: [say("99 kr."), say("98 kr."), say("97 kr.")] });
    const k = new Kipora({ providers: [llm], agents: [guarded()] });
    const r = await k.run("bot", "how much is A1?");
    const events = (await k.events(r.id)).map((e) => e.type);
    expect(events.filter((t) => t === "model.responded")).toHaveLength(3);
    expect(events.at(-1)).toBe("run.completed");
  });
});

describe("answerGuard and streaming", () => {
  it("does not stream the text of a guarded agent: a rejected answer never reaches a listener", async () => {
    const llm = mockProvider({ id: "m", script: [say("It costs 99 kr."), callTool("price", { sku: "A1" }), say("It costs 190 kr.")] });
    const k = new Kipora({ providers: [llm], agents: [guarded()] });
    const deltas: string[] = [];
    const r = await k.run("bot", "how much is A1?", { stream: (c) => { if (c.type === "text") deltas.push(c.delta); } });
    expect(r.output).toBe("It costs 190 kr.");
    expect(deltas.join("")).not.toContain("99 kr");
  });
});

describe("answerGuard sees the question", () => {
  it("gets the run's input, so it can require a tool for a kind of question", async () => {
    const needsPrice = (answer: string, calls: GuardCall[], run: { input: unknown }) =>
      /how much/i.test(String(run.input)) && !calls.some((c) => c.tool === "price") ? "call price first." : undefined;
    const llm = mockProvider({ id: "m", script: [say("Please check our website."), callTool("price", { sku: "A1" }), say("It costs 190 kr.")] });
    const k = new Kipora({ providers: [llm], agents: [guarded({ answerGuard: { check: needsPrice, fallback: "Sorry." } })] });
    const r = await k.run("bot", "how much is A1?");
    expect(r.output).toBe("It costs 190 kr.");
    expect(llm.calls[1]!.messages.at(-1)!.content).toMatch(/call price first/);
  });
});

describe("ToolContext.userMessages", () => {
  it("gives a tool what the user wrote in the thread, so it can refuse made-up arguments", async () => {
    const seen: string[][] = [];
    const book = tool({
      name: "book", description: "Books", input: z.object({ phone: z.string() }), effect: "idempotent",
      run: ({ phone }, ctx) => {
        seen.push(ctx.userMessages ?? []);
        return ctx.userMessages?.join(" ").includes(phone) ? { ok: true } : { error: "That phone was not given by the customer." };
      },
    });
    const llm = mockProvider({ id: "m", script: [say("Your phone?"), callTool("book", { phone: "600123456" }), callTool("book", { phone: "600112233" }), say("Booked.")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "r", instructions: "x", tools: [book], memory: { lastMessages: 10 }, model: router({ tiers: ["m/x"] }) })] });
    await k.run("r", "I want a haircut", { threadId: "t1" });
    const r = await k.run("r", "My phone is 600112233", { threadId: "t1" });
    expect(r.output).toBe("Booked.");
    expect(seen[0]).toEqual(["I want a haircut", "My phone is 600112233"]);
    expect(seen.length).toBe(2);
  });
});
