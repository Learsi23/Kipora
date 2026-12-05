import { describe, expect, it } from "vitest";
import { Ledger, MemoryStore, encryptedStore, generateEncryptionKey, parseEncryptionKeys, type RunRecord } from "../src/index.ts";

const now = () => new Date().toISOString();
const run = (id: string): RunRecord => ({
  id, agent: "soporte", status: "running", input: { mensaje: "Mi DNI es 12345678Z" }, output: null,
  costUsd: 0, tokensIn: 0, tokensOut: 0, createdAt: now(), updatedAt: now(),
});

describe("encryptedStore", () => {
  it("stores ciphertext, reads plain text, and the hash chain still verifies", async () => {
    const raw = new MemoryStore();
    const store = encryptedStore(raw, parseEncryptionKeys(generateEncryptionKey("k1")));
    await store.createRun(run("r1"));
    const ledger = new Ledger(store);
    await ledger.append("r1", "tool.called", { stepKey: "tool:0:0", tool: "consultar", args: { dni: "12345678Z" } });
    await store.updateRun("r1", { status: "completed", output: "Hola Ana" });

    const stored = JSON.stringify({ run: await raw.getRun("r1"), events: await raw.listEvents("r1") });
    expect(stored).not.toContain("12345678Z");
    expect(stored).not.toContain("Hola Ana");
    const [e] = await raw.listEvents("r1");
    expect(e!.payload).toMatchObject({ stepKey: "tool:0:0", tool: "consultar" }); // routing fields stay readable
    expect(e!.payload._enc).toMatch(/^kenc1:k1:/);

    expect((await store.getRun("r1"))!).toMatchObject({ input: { mensaje: "Mi DNI es 12345678Z" }, output: "Hola Ana" });
    expect((await store.listEvents("r1"))[0]!.payload).toEqual({ stepKey: "tool:0:0", tool: "consultar", args: { dni: "12345678Z" } });
    expect(await new Ledger(store).verify("r1")).toEqual({ ok: true, events: 1 });
    expect(await raw.countToolCalls("consultar", "2000-01-01")).toBe(1);
  });

  it("rotation: old data opens with the old key after a new one is added first", async () => {
    const raw = new MemoryStore();
    const old = generateEncryptionKey("k1");
    await encryptedStore(raw, parseEncryptionKeys(old)).createRun(run("r1"));
    const rotated = encryptedStore(raw, parseEncryptionKeys(`${generateEncryptionKey("k2")},${old}`));
    await rotated.createRun(run("r2"));
    expect((await rotated.getRun("r1"))!.input).toEqual({ mensaje: "Mi DNI es 12345678Z" });
    expect(JSON.stringify((await raw.getRun("r2"))!.input)).toMatch(/kenc1:k2:/);
    // Without the old key, its data cannot be read.
    await expect(encryptedStore(raw, parseEncryptionKeys(generateEncryptionKey("k3"))).getRun("r1")).rejects.toThrow(/key "k1" is not configured/);
  });

  it("a ciphertext moved to another event or modified does not decrypt", async () => {
    const raw = new MemoryStore();
    const store = encryptedStore(raw, parseEncryptionKeys(generateEncryptionKey("k1")));
    await store.createRun(run("r1"));
    const ledger = new Ledger(store);
    await ledger.append("r1", "tool.completed", { content: "secreto A" });
    await ledger.append("r1", "tool.completed", { content: "secreto B" });
    const [a] = await raw.listEvents("r1");
    raw.tamperForTests("r1", 2, a!.payload); // copy event 1's ciphertext into event 2
    await expect(store.listEvents("r1")).rejects.toThrow();
  });

  it("parseEncryptionKeys rejects bad input", () => {
    expect(() => parseEncryptionKeys("")).toThrow(/No encryption keys/);
    expect(() => parseEncryptionKeys("k1:abc")).toThrow(/32 bytes/);
    const k = generateEncryptionKey("k1");
    expect(() => parseEncryptionKeys(`${k},${k}`)).toThrow(/duplicated/);
    expect(parseEncryptionKeys(`${generateEncryptionKey("k2")},${k}`).current).toBe("k2");
  });
});
