/**
 * OFFLINE demo of the GDPR right to erasure on a ledger that can never be changed (crypto-shredding).
 *
 *   pnpm demo:erase
 *
 * Every person gets their own encryption key. Erasing the person deletes that key: their data becomes
 * unreadable for good, while the events stay in place and the hash chain and signatures still verify.
 */
import { Kipora, agent } from "@kipora/core";
import { MemorySubjectKeyStore, encryptedStore, generateEncryptionKey, generateSigningKeys, parseEncryptionKeys, parseSigningKey } from "@kipora/ledger";
import { mockProvider, router, say } from "@kipora/models";
import { SqliteStore } from "@kipora/store-sqlite";

const raw = new SqliteStore(); // in memory; in real life a file or Postgres
const store = encryptedStore(raw, parseEncryptionKeys(generateEncryptionKey("demo")), { subjects: new MemorySubjectKeyStore() });
const k = new Kipora({
  store, signer: parseSigningKey(generateSigningKeys("s1").privateKey),
  agents: [agent({ name: "support", instructions: "", tools: [], model: router({ tiers: ["local/demo"] }) })],
  providers: [mockProvider({ id: "local", local: true, script: [say("Thanks Anna, I have noted your new address."), say("Thanks Erik!")] })],
});
const line = (s = "") => console.log(s);
const short = (v: unknown, n = 70) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s.length > n ? `${s.slice(0, n)}…` : s; };

line("\n=== 1. Two customers write to the shop ===");
const anna = await k.run("support", "Hi, I am Anna Svensson, phone 070-123 45 67. New address: Storgatan 1, Malmö.", { resourceId: "customer-42" });
const erik = await k.run("support", "Hi, I am Erik.", { resourceId: "customer-7" });
line(`  Anna: ${short((await k.store.getRun(anna.id))!.input)}`);
line(`  Erik: ${short((await k.store.getRun(erik.id))!.input)}`);

line("\n=== 2. What is really in the database ===");
const row = raw.raw.prepare("SELECT input, resource_id FROM runs WHERE id = ?").get(anna.id) as { input: string; resource_id: string };
line(`  input       = ${short(row.input, 64)}`);
line(`  resource_id = ${row.resource_id}   (not "customer-42")`);

line("\n=== 3. Anna asks to be forgotten ===");
const res = await k.eraseSubject("customer-42", { by: "dpo@shop" });
line(`  eraseSubject("customer-42") → key deleted: ${res.keyDeleted}`);

line("\n=== 4. After ===");
line(`  Anna: ${short((await k.store.getRun(anna.id))!.input)}`);
line(`  Erik: ${short((await k.store.getRun(erik.id))!.input)}`);
const v = await k.verify(anna.id);
line(`  Anna's run: ${(await k.events(anna.id)).length} events still there · erased ${v.erased}`);
line(`  Hash chain: ${v.ok ? "✔ intact" : "✘ broken"} · signatures: ${v.signatures?.valid ? "✔ valid" : "✘"}`);

line("\n=== 5. The erasure itself is in the ledger ===");
for (const e of await k.events(res.auditRunId)) line(`  ${e.seq}. ${e.type.padEnd(16)} ${e.type === "subject.erased" ? short({ by: e.payload.by, erasedRef: e.payload.erasedRef }) : ""}`);
