/**
 * Demo SIN conexión del workflow de seguimiento, con el ledger cifrado.
 *
 *   pnpm demo:workflow
 *
 * Muestra: una espera durable (2 s aquí, días en la vida real), un agente hijo que pide aprobación,
 * una señal externa (la valoración del cliente) y lo que hay de verdad en la base de datos: texto cifrado.
 */
import { Kipora } from "@kipora/core";
import { encryptedStore, generateEncryptionKey, parseEncryptionKeys } from "@kipora/ledger";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { SqliteStore } from "@kipora/store-sqlite";
import { crearAgenteSoporte, emailsEnviados } from "./agente.ts";
import { seguimientoPedido, valoraciones } from "./seguimiento.ts";

const modelo = mockProvider({
  id: "local", local: true,
  script: [
    callTool("enviar_email", { pedidoId: "1234", asunto: "¿Todo bien con tu pedido?", cuerpo: "Hola Ana, ¿llegó bien? Valóranos del 1 al 5." }),
    say("Email enviado al cliente."),
  ],
});
const sqlite = new SqliteStore(); // en memoria; en la vida real un archivo o Postgres
// En producción la clave viene de KIPORA_ENCRYPTION_KEYS (pnpm enc:key). Aquí, una de usar y tirar.
const store = encryptedStore(sqlite, parseEncryptionKeys(generateEncryptionKey("demo")));
const k = new Kipora({
  store, providers: [modelo], workflows: [seguimientoPedido],
  agents: [crearAgenteSoporte(router({ tiers: ["local/qwen2.5:14b"] }), { aprobarEmails: true })],
});
const paso = (t: string) => console.log(`\n=== ${t} ===`);
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

paso("1. Empieza el workflow");
const r1 = await k.run("seguimiento_pedido", { pedidoId: "1234", espera: "2s" });
console.log(`  Estado: ${r1.status} · espera "${r1.wait?.name}" hasta ${r1.wait?.until}`);

paso("2. Pasa el tiempo; el planificador lo despierta (wakeDue)");
await dormir(2100);
const [r2] = await k.wakeDue();
console.log(`  Estado: ${r2!.status} · espera al agente hijo ${r2!.wait?.childRunId}`);

paso("3. El agente hijo quiere enviar un email: pide aprobación");
const [pendiente] = await k.pendingApprovals();
console.log(`  ${pendiente!.tool} ${JSON.stringify(pendiente!.args)}`);
await k.decide(pendiente!.runId, pendiente!.stepKey, { approved: true, by: "ana" });
const r3 = (await k.getRun(r1.id))!;
console.log(`  Aprobado → email enviado (${emailsEnviados.length}) · el workflow sigue: ${r3.status}, espera la valoración`);

paso("4. Llega la valoración del cliente (una señal)");
const r4 = await k.signal(r1.id, "valoracion", { nota: 5 });
console.log(`  Estado: ${r4.status} · resultado ${JSON.stringify(r4.output)} · guardadas: ${JSON.stringify(valoraciones)}`);

paso("5. El ledger del workflow");
for (const e of await k.events(r1.id)) console.log(`   ${String(e.seq).padStart(2)}. ${e.type.padEnd(16)} ${String(e.payload.name ?? e.payload.reason ?? "")}`);
console.log(`  Cadena de hashes: ${(await k.verify(r1.id)).ok ? "✔ íntegra" : "✘ rota"}`);

paso("6. Lo que hay de verdad en la base de datos (cifrado)");
const fila = sqlite.raw.prepare("SELECT input FROM runs WHERE id = ?").get(r1.id) as { input: string };
console.log(`  runs.input = ${fila.input.slice(0, 90)}...`);
const evento = sqlite.raw.prepare("SELECT payload FROM events WHERE run_id = ? AND type = 'child.finished'").get(r1.id) as { payload: string };
console.log(`  child.finished = ${evento.payload.slice(0, 110)}...`);
