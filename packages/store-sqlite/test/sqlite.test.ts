import { describe, expect, it } from "vitest";
import { Ledger } from "@kipora/ledger";
import { SqliteStore } from "../src/index.ts";

describe("SqliteStore", () => {
  it("stores runs and events, and the chain verifies", async () => {
    const store = new SqliteStore(":memory:");
    const now = new Date().toISOString();
    await store.createRun({ id: "r1", agent: "a", status: "running", input: { mensaje: "hello" }, output: null, costUsd: 0, tokensIn: 0, tokensOut: 0, createdAt: now, updatedAt: now });
    const ledger = new Ledger(store);
    await ledger.append("r1", "run.started", { x: 1 });
    await ledger.append("r1", "run.completed", { output: "goodbye" });
    await store.updateRun("r1", { status: "completed", output: "goodbye", costUsd: 0.01 });

    const run = await store.getRun("r1");
    expect(run?.status).toBe("completed");
    expect(run?.input).toEqual({ mensaje: "hello" });
    expect(run?.costUsd).toBe(0.01);
    expect(await ledger.verify("r1")).toEqual({ ok: true, events: 2 });
  });

  it("the triggers prevent changing or deleting events", async () => {
    const store = new SqliteStore(":memory:");
    const now = new Date().toISOString();
    await store.createRun({ id: "r1", agent: "a", status: "running", input: "", output: null, costUsd: 0, tokensIn: 0, tokensOut: 0, createdAt: now, updatedAt: now });
    await new Ledger(store).append("r1", "run.started", {});
    expect(() => store.raw.exec("UPDATE events SET payload = '{}'")).toThrow(/append-only/);
    expect(() => store.raw.exec("DELETE FROM events")).toThrow(/append-only/);
  });
});
