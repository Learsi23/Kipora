import { describe, expect, it } from "vitest";
import { Ledger, MemoryStore, redact, canonicalJson } from "../src/index.ts";

async function newRun(store: MemoryStore, id = "run_1") {
  const now = new Date().toISOString();
  await store.createRun({ id, agent: "a", status: "running", input: "hola", output: null, costUsd: 0, tokensIn: 0, tokensOut: 0, createdAt: now, updatedAt: now });
}

describe("Ledger", () => {
  it("guarda 100 eventos en orden y la cadena se verifica", async () => {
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

  it("detecta un evento modificado", async () => {
    const store = new MemoryStore();
    await newRun(store);
    const ledger = new Ledger(store);
    for (let i = 0; i < 5; i++) await ledger.append("run_1", "tool.completed", { monto: 10 });
    store.tamperForTests("run_1", 3, { monto: 99999 });
    const result = await ledger.verify("run_1");
    expect(result.ok).toBe(false);
    expect(result.brokenAt).toBe(3);
  });

  it("no permite dos eventos con el mismo número", async () => {
    const store = new MemoryStore();
    await newRun(store);
    const ledger = new Ledger(store);
    const e = await ledger.append("run_1", "run.started", {});
    await expect(store.appendEvent({ ...e, id: "otro" })).rejects.toThrow(/solo-añadir/);
  });

  it("un segundo Ledger continúa la cadena leyendo el último evento guardado", async () => {
    const store = new MemoryStore();
    await newRun(store);
    await new Ledger(store).append("run_1", "run.started", {});
    await new Ledger(store).append("run_1", "run.completed", {});
    expect((await new Ledger(store).verify("run_1")).ok).toBe(true);
  });
});

describe("Redacción de secretos", () => {
  it("oculta claves de API, tokens Bearer, tarjetas y campos sensibles", () => {
    const out = redact({
      nota: "mi clave es sk-ant-api03-abcdefghijklmnopqrstuvwxyz y el header Bearer abcdefghijklmnop1234",
      tarjeta: "4111 1111 1111 1111",
      password: "superSecreta",
      pedido: "1234",
      telefono: "+34 600 123 456",
    });
    expect(out.nota).not.toContain("abcdefghijklmnopqrstuvwxyz");
    expect(out.nota).toContain("Bearer ***");
    expect(out.tarjeta).toBe("****1111");
    expect(out.password).toBe("***");
    expect(out.pedido).toBe("1234");
    expect(out.telefono).toBe("+34 600 123 456");
  });

  it("JSON canónico: el orden de las claves no cambia el resultado", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
  });
});
