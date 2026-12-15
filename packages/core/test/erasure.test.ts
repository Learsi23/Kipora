import { describe, expect, it } from "vitest";
import {
  MemoryStore, MemorySubjectKeyStore, MemoryVectorStore, encryptedStore, exportBundle, generateEncryptionKey, generateSigningKeys,
  parseEncryptionKeys, parsePublicKeys, parseSigningKey, verifyBundle, type SubjectKeyStore,
} from "@kipora/ledger";
import { callTool, mockEmbedder, mockProvider, router, say } from "@kipora/models";
import { SqliteStore, sqliteSubjectKeys } from "@kipora/store-sqlite";
import { Kipora, agent, knowledgeBase, rememberTool } from "../src/index.ts";

const DNI = "12345678Z";
const many = (n = 30) => Array.from({ length: n }, (_, i) => (i % 2 ? say("Done, I will remember it.") : callTool("remember", { fact: `lives in Lima, ID ${DNI}` })));

function setup(raw = new MemoryStore(), subjects: SubjectKeyStore = new MemorySubjectKeyStore()) {
  const keys = parseEncryptionKeys(generateEncryptionKey("m1"));
  const store = encryptedStore(raw, keys, { subjects });
  const memory = knowledgeBase({ name: "memory", embedder: mockEmbedder(), store: new MemoryVectorStore(), trust: "trusted" });
  const signing = generateSigningKeys("s1");
  const k = new Kipora({
    store, signer: parseSigningKey(signing.privateKey),
    agents: [agent({ name: "support", instructions: "", tools: [rememberTool(memory)], model: router({ tiers: ["m/x"] }) })],
    providers: [mockProvider({ id: "m", script: many() })],
  });
  return { k, raw, store, memory, subjects, signing, keys };
}

describe("GDPR erasure (crypto-shredding)", () => {
  it("the database never holds the raw resourceId; erasure makes the person's runs unreadable but verifiable", async () => {
    const { k, raw, memory, signing } = setup();
    const r42 = await k.run("support", `I am Ana, my ID is ${DNI}`, { resourceId: "customer-42", threadId: "t1" });
    const r7 = await k.run("support", "I am Luis", { resourceId: "customer-7" });
    expect(r42.status).toBe("completed");

    // Before: readable through Kipora, opaque in the database.
    const stored = (await raw.getRun(r42.id))!;
    expect(stored.resourceId).toMatch(/^sub_/);
    expect(JSON.stringify(stored)).not.toContain(DNI);
    expect(JSON.stringify(await raw.listEvents(r42.id))).not.toContain(DNI);
    expect(JSON.stringify(await raw.listEvents(r42.id))).not.toContain("customer-42");
    expect((await k.events(r42.id))[0]!.payload).toMatchObject({ input: `I am Ana, my ID is ${DNI}`, _salt: expect.any(String) });
    expect(await memory.count({ namespace: "customer-42" })).toBe(1);

    const res = await k.eraseSubject("customer-42", { by: "dpo@company" });
    expect(res).toMatchObject({ ref: stored.resourceId, keyDeleted: true, knowledgeBases: [{ name: "memory", removed: 1 }] });

    // After: the content is gone for good...
    const run = (await k.store.getRun(r42.id))!;
    expect(run.input).toEqual({ _erased: true });
    expect(run.output).toEqual({ _erased: true });
    const events = await k.events(r42.id);
    expect(events[0]!.payload).toMatchObject({ _erased: true, agent: "support" });
    expect(JSON.stringify(events)).not.toContain(DNI);
    expect(await memory.count({ namespace: "customer-42" })).toBe(0);
    // ...but the chain still verifies (erased events as links) and so do the signatures.
    const v = await k.verify(r42.id);
    expect(v).toMatchObject({ ok: true, signatures: { valid: true } });
    expect(v.erased).toBeGreaterThan(0);
    const bundle = exportBundle((await k.store.getRun(r42.id))!, events);
    expect(verifyBundle(bundle, parsePublicKeys(signing.publicKey))).toMatchObject({ ok: true });

    // Other people are untouched.
    expect((await k.store.getRun(r7.id))!.input).toBe("I am Luis");
    expect((await k.verify(r7.id)).erased).toBeUndefined();

    // The erasure itself is in the ledger, signed, with no personal data.
    const audit = await k.events(res.auditRunId);
    expect(audit.map((e) => e.type)).toEqual(["subject.erased", "run.completed", "run.signed"]);
    expect(audit[0]!.payload).toMatchObject({ erasedRef: stored.resourceId, by: "dpo@company" });
    expect(JSON.stringify(audit)).not.toContain("customer-42");

    // The erased run cannot continue or be forked; the timeline shows what is left.
    expect(await k.resume(r42.id)).toMatchObject({ status: "completed", output: { _erased: true } }); // finished: nothing to do
    await expect(k.fork(r42.id)).rejects.toThrow(/erased/);
    expect((await k.timeline(r42.id)).steps[0]!.title).toMatch(/personal data erased/);
  });

  it("a returning customer gets a new key; the old data stays unreadable; erased turns leave the thread", async () => {
    const { k } = setup();
    const old = await k.run("support", "before", { resourceId: "customer-42", threadId: "t1" });
    await k.eraseSubject("customer-42", { by: "dpo" });
    const again = await k.run("support", "after", { resourceId: "customer-42", threadId: "t1" });
    expect(again.status).toBe("completed");
    expect((await k.store.getRun(again.id))!.input).toBe("after");
    expect((await k.store.getRun(old.id))!.input).toEqual({ _erased: true });
    // The new run did not get the erased turn as history.
    expect((await k.events(again.id))[0]!.payload.history).toEqual([]);
  });

  it("the same customer id in two tenants is two different people", async () => {
    const { k } = setup();
    const a = await k.run("support", "from ACME", { tenantId: "acme", resourceId: "customer-42" });
    const b = await k.run("support", "from BETA", { tenantId: "beta", resourceId: "customer-42" });
    await k.eraseSubject("customer-42", { by: "dpo", tenantId: "acme" });
    expect((await k.store.getRun(a.id))!.input).toEqual({ _erased: true });
    expect((await k.store.getRun(b.id))!.input).toBe("from BETA");
  });

  it("erasure does not hide tampering: a modified ciphertext of a living person still fails", async () => {
    const { k, raw } = setup();
    const r = await k.run("support", "hello", { resourceId: "customer-42" });
    const e = (await raw.listEvents(r.id))[0]!;
    const parts = String(e.payload._enc).split(":");
    parts[parts.length - 1] = Buffer.from("other text").toString("base64");
    raw.tamperForTests(r.id, 1, { ...e.payload, _enc: parts.join(":") });
    await expect(k.events(r.id)).rejects.toThrow();
  });

  it("without per-person keys, erasure says what is needed", async () => {
    const k = new Kipora({ agents: [], providers: [] });
    await expect(k.eraseSubject("customer-42", { by: "dpo" })).rejects.toThrow(/per-person keys/);
    await expect(setup().k.eraseSubject("customer-42", { by: " " })).rejects.toThrow(/by/);
  });

  it("works with SQLite (store and key table in the same file)", async () => {
    const raw = new SqliteStore();
    const { k } = setup(raw as unknown as MemoryStore, sqliteSubjectKeys(raw.raw));
    const r = await k.run("support", `DNI ${DNI}`, { resourceId: "customer-42" });
    const row = raw.raw.prepare("SELECT input, resource_id FROM runs WHERE id = ?").get(r.id) as Record<string, string>;
    expect(row.input).not.toContain(DNI);
    expect(row.resource_id).toMatch(/^sub_/);
    expect(await k.store.listRuns!({ resourceId: "customer-42" })).toHaveLength(1); // the filter maps to the reference
    await k.eraseSubject("customer-42", { by: "dpo" });
    expect((await k.store.getRun(r.id))!.input).toEqual({ _erased: true });
    expect((await k.verify(r.id)).ok).toBe(true);
    // The ledger is still append-only: only the key row was deleted.
    expect(() => raw.raw.prepare("DELETE FROM events WHERE run_id = ?").run(r.id)).toThrow(/append-only/);
  });
});
