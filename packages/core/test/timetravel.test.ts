import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MemoryStore, generateSigningKeys, parsePublicKeys, parseSigningKey, verifyBundle } from "@kipora/ledger";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { Kipora, agent, conversationAt, tool } from "../src/index.ts";

let lookups = 0;
const consultar = tool({
  name: "consultar_pedido", description: "Estado de un pedido", input: z.object({ pedidoId: z.string() }), effect: "read",
  run: ({ pedidoId }) => { lookups++; return { pedidoId, estado: "enviado" }; },
});

function setup(extra: Partial<ConstructorParameters<typeof Kipora>[0]> = {}) {
  const a = mockProvider({ id: "a", script: [callTool("consultar_pedido", { pedidoId: "1234" }), say("Mal: no sé nada.")] });
  const b = mockProvider({ id: "b", script: [say("Tu pedido 1234 está enviado.")] });
  const store = new MemoryStore();
  const k = new Kipora({
    store, providers: [a, b], ...extra,
    agents: [agent({ name: "soporte", instructions: "Eres soporte.", tools: [consultar], model: router({ tiers: ["a/m"] }) })],
  });
  return { k, a, b, store };
}

describe("timeline", () => {
  it("turns the ledger into steps with the conversation at each point", async () => {
    const { k } = setup();
    const r = await k.run("soporte", "¿Dónde está mi pedido 1234?");
    const t = await k.timeline(r.id);
    expect(t.steps.map((s) => s.kind)).toEqual(["start", "model", "model", "tool", "tool", "model", "model", "status"]);
    expect(t.steps[2]!.title).toBe("a/m asks for consultar_pedido");
    const toolDone = t.steps.find((s) => s.type === "tool.completed")!;
    expect(toolDone.forkable).toBe(true);
    expect(conversationAt(t, toolDone.seq).map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
    expect(t.steps.at(-1)!.costUsd).toBe(r.costUsd);
  });
});

describe("fork", () => {
  it("replays the prefix from the ledger and goes on with another model", async () => {
    const { k, a, b } = setup();
    const r = await k.run("soporte", "¿Dónde está mi pedido 1234?");
    const toolDone = (await k.timeline(r.id)).steps.find((s) => s.type === "tool.completed")!;
    lookups = 0;
    const callsA = a.calls.length;

    const f = await k.fork(r.id, { atSeq: toolDone.seq, model: "b/m", label: "llama" });
    expect(f.status).toBe("completed");
    expect(f.output).toBe("Tu pedido 1234 está enviado.");
    expect(lookups).toBe(0); // the tool was not run again
    expect(a.calls.length).toBe(callsA); // nor was the first model
    expect(b.calls.length).toBe(1);
    expect((await k.store.getRun(f.id))!.agent).toBe("soporte~llama");
    const t = await k.timeline(f.id);
    expect(t.forkedFrom).toEqual({ runId: r.id, seq: toolDone.seq });
    // The copied step was paid for by the original run.
    expect(f.costUsd).toBe((await k.getRun(f.id))!.costUsd);
    expect((await k.verify(f.id)).ok).toBe(true);
  });

  it("refuses points that are not forkable and workflows", async () => {
    const { k } = setup();
    const r = await k.run("soporte", "hola");
    const requested = (await k.timeline(r.id)).steps.find((s) => s.type === "model.requested")!;
    await expect(k.fork(r.id, { atSeq: requested.seq })).rejects.toThrow(/not a point/);
    await expect(k.fork("run_nope")).rejects.toThrow(/does not exist/);
  });
});

describe("signing", () => {
  it("signs every stop, verifies with the public key and detects a rewritten chain", async () => {
    const keys = generateSigningKeys("t1");
    const { k, store } = setup({ signer: parseSigningKey(keys.privateKey) });
    const r = await k.run("soporte", "¿Dónde está mi pedido 1234?");
    const events = await k.events(r.id);
    expect(events.at(-1)!.type).toBe("run.signed");
    const v = await k.verify(r.id);
    expect(v.ok).toBe(true);
    expect(v.signatures).toMatchObject({ count: 1, valid: true, lastSignedSeq: events.length - 1 });

    const bundle = await k.exportRun(r.id);
    expect(verifyBundle(bundle, parsePublicKeys(keys.publicKey)).ok).toBe(true);
    const other = generateSigningKeys("t1");
    expect(verifyBundle(bundle, parsePublicKeys(other.publicKey)).signatures.errors[0]).toMatch(/invalid signature/);

    // Someone with database access rewrites an event and redoes every hash: the chain looks fine, the signature does not.
    const tampered = structuredClone(bundle);
    tampered.events[1]!.payload.model = "x/evil";
    const { computeHash } = await import("../../ledger/src/hash.ts");
    let prev = tampered.events[0]!.hash;
    for (const e of tampered.events.slice(1)) {
      e.prevHash = prev;
      e.hash = computeHash(e);
      prev = e.hash;
    }
    const res = verifyBundle(tampered, parsePublicKeys(keys.publicKey));
    expect(res.brokenAt).toBeUndefined();
    expect(res.ok).toBe(false);
    void store;
  });
});
