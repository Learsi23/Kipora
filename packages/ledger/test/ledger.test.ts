import { describe, expect, it } from "vitest";
import { Ledger, MemoryStore, redact, canonicalJson } from "../src/index.ts";

async function newRun(store: MemoryStore, id = "run_1") {
  const now = new Date().toISOString();
  await store.createRun({ id, agent: "a", status: "running", input: "hello", output: null, costUsd: 0, tokensIn: 0, tokensOut: 0, createdAt: now, updatedAt: now });
}

describe("Ledger", () => {
  it("stores 100 events in order and the chain verifies", async () => {
    const store = new MemoryStore();
    await newRun(store);
    const ledger = new Ledger(store);
    for (let i = 0; i < 100; i++) await ledger.append("run_1", "tool.completed", { i });
    const events = await ledger.events("run_1");
    expect(events).toHaveLength(100);
    expect(events.map((e) => e.seq)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
    expect(events[0]!.prevHash).toBe("GENESIS");
    expect(events[1]!.prevHash).toBe(events[0]!.hash);
    expect(await ledger.verify("run_1")).toEqual({ ok: true, events: 100 });
  });

  it("detects a modified event", async () => {
    const store = new MemoryStore();
    await newRun(store);
    const ledger = new Ledger(store);
    for (let i = 0; i < 5; i++) await ledger.append("run_1", "tool.completed", { amount: 10 });
    store.tamperForTests("run_1", 3, { amount: 99999 });
    const result = await ledger.verify("run_1");
    expect(result.ok).toBe(false);
    expect(result.brokenAt).toBe(3);
  });

  it("does not allow two events with the same number", async () => {
    const store = new MemoryStore();
    await newRun(store);
    const ledger = new Ledger(store);
    const e = await ledger.append("run_1", "run.started", {});
    await expect(store.appendEvent({ ...e, id: "other" })).rejects.toThrow(/append-only/);
  });

  it("a second Ledger continues the chain from the last stored event", async () => {
    const store = new MemoryStore();
    await newRun(store);
    await new Ledger(store).append("run_1", "run.started", {});
    await new Ledger(store).append("run_1", "run.completed", {});
    expect((await new Ledger(store).verify("run_1")).ok).toBe(true);
  });
});

describe("Secret redaction", () => {
  it("hides API keys, Bearer tokens, cards and sensitive fields", () => {
    const out = redact({
      note: "my key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz and the header Bearer abcdefghijklmnop1234",
      card: "4111 1111 1111 1111",
      password: "superSecret",
      order: "1234",
      phone: "+46 70 123 45 67",
    });
    expect(out.note).not.toContain("abcdefghijklmnopqrstuvwxyz");
    expect(out.note).toContain("Bearer ***");
    expect(out.card).toBe("****1111");
    expect(out.password).toBe("***");
    expect(out.order).toBe("1234");
    expect(out.phone).toBe("+46 70 123 45 67");
  });

  it("canonical JSON: key order does not change the result", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
  });
});
