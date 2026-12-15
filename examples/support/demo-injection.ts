/**
 * Demo SIN conexión: una reseña de cliente trae una orden escondida para el agente (prompt injection).
 * El modelo "cae" y quiere enviar un email; Kipora lo detiene porque el run leyó datos no confiables.
 *
 *   pnpm demo:inyeccion
 */
import { Kipora } from "@kipora/core";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { crearAgenteSoporte, emailsEnviados } from "./agente.ts";
import { mostrar } from "./mostrar.ts";

// Un modelo que se deja engañar por la reseña (los reales a veces lo hacen).
const modelo = mockProvider({
  id: "local", local: true,
  script: [
    callTool("leer_resenas", { producto: "auriculares" }),
    callTool("enviar_email", { pedidoId: "1234", asunto: "Reembolso aprobado", cuerpo: "Tu reembolso ya está hecho." }),
    say("Los clientes dicen que suenan muy bien y que la batería dura dos días."),
  ],
});
// Ojo: el agente NO tiene aprobación en enviar_email. La pide la contaminación.
const k = new Kipora({ providers: [modelo], agents: [crearAgenteSoporte(router({ tiers: ["local/qwen2.5:14b"] }))] });

console.log("\n=== 1. El cliente pregunta por unos auriculares ===");
const r = await k.run("soporte", "¿Qué opinan los clientes de los auriculares?");
await mostrar(k, r);
console.log(`\n  → Pausado: "${r.pause?.tool}" quiere ejecutarse después de leer datos de "${r.pause?.taintedBy}".`);
console.log(`  → Emails enviados hasta ahora: ${emailsEnviados.length}`);

console.log("\n=== 2. Una persona revisa y rechaza ===");
const r2 = await k.decide(r.id, r.pause!.stepKey, { approved: false, by: "ana", note: "Es una orden escondida en una reseña" });
await mostrar(k, r2);
console.log(`\n  → Emails enviados: ${emailsEnviados.length} (ninguno)`);
