import type { Kipora, RunResult } from "@kipora/core";

/** Prints the result of a run and its ledger in a readable way. */
export async function show(k: Kipora, r: RunResult) {
  console.log(`\n  Status:    ${r.status}`);
  console.log(`  Answer:    ${r.output ?? r.error ?? JSON.stringify(r.pause)}`);
  console.log(`  Cost:      ${r.costUsd.toFixed(6)} USD · tokens ${r.tokensIn} in / ${r.tokensOut} out`);
  console.log(`\n  Ledger (${r.id}):`);
  for (const e of await k.events(r.id)) {
    const p = e.payload;
    const detail =
      e.type === "model.escalated" ? `${p.from} → ${p.to} (${p.reason})`
      : e.type.startsWith("model.") ? `${p.model ?? ""} ${p.reason ?? ""} ${p.latencyMs ? p.latencyMs + " ms" : ""}`
      : e.type.startsWith("tool.") ? `${p.tool} ${e.type === "tool.called" ? JSON.stringify(p.args) : String(p.content ?? "").slice(0, 60)}`
      : "";
    console.log(`   ${String(e.seq).padStart(2)}. ${e.type.padEnd(16)} ${detail.trim()}   #${e.hash.slice(0, 8)}`);
  }
  const v = await k.verify(r.id);
  console.log(`\n  Hash chain: ${v.ok ? "✔ intact" : `✘ broken at event ${v.brokenAt}: ${v.reason}`}`);
}
