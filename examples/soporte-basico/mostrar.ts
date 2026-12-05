import type { Kipora, RunResult } from "@kipora/core";

/** Imprime el resultado de un run y su ledger de forma legible. */
export async function mostrar(k: Kipora, r: RunResult) {
  console.log(`\n  Estado:    ${r.status}`);
  console.log(`  Respuesta: ${r.output ?? r.error ?? JSON.stringify(r.pause)}`);
  console.log(`  Costo:     ${r.costUsd.toFixed(6)} USD · tokens ${r.tokensIn} in / ${r.tokensOut} out`);
  console.log(`\n  Ledger (${r.id}):`);
  for (const e of await k.events(r.id)) {
    const p = e.payload;
    const detalle =
      e.type === "model.escalated" ? `${p.from} → ${p.to} (${p.reason})`
      : e.type.startsWith("model.") ? `${p.model ?? ""} ${p.reason ?? ""} ${p.latencyMs ? p.latencyMs + " ms" : ""}`
      : e.type.startsWith("tool.") ? `${p.tool} ${e.type === "tool.called" ? JSON.stringify(p.args) : String(p.content ?? "").slice(0, 60)}`
      : "";
    console.log(`   ${String(e.seq).padStart(2)}. ${e.type.padEnd(16)} ${detalle.trim()}   #${e.hash.slice(0, 8)}`);
  }
  const v = await k.verify(r.id);
  console.log(`\n  Cadena de hashes: ${v.ok ? "✔ íntegra" : `✘ rota en el evento ${v.brokenAt}: ${v.reason}`}`);
}
