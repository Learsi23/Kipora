/**
 * Demo de memoria y RAG: conversaciones (threads), base de conocimiento y memoria por cliente.
 *
 *   pnpm demo:rag            sin conexión (embeddings y modelo simulados)
 *   pnpm demo:rag --ollama   real: embeddings y qwen2.5:14b en Ollama
 *
 * Con --ollama el modelo de embeddings sale de KIPORA_EMBED_MODEL (por defecto all-minilm, que es
 * pequeño pero está entrenado sobre todo en inglés; para español usa uno multilingüe, p. ej. bge-m3).
 */
import { Kipora, agent, knowledgeBase, rememberTool, type RunResult } from "@kipora/core";
import { callTool, mockEmbedder, mockProvider, openaiCompatible, openaiEmbedder, router, say, type Embedder } from "@kipora/models";
import { SqliteStore, SqliteVectorStore } from "@kipora/store-sqlite";

const real = process.argv.includes("--ollama");
const OLLAMA = "http://localhost:11434/v1";
const embedder: Embedder = real
  ? openaiEmbedder({ baseURL: OLLAMA, model: process.env.KIPORA_EMBED_MODEL ?? "all-minilm", id: "ollama" })
  : mockEmbedder();
const modelo = real
  ? openaiCompatible({ id: "local", baseURL: OLLAMA, local: true })
  : mockProvider({
      id: "local", local: true,
      script: [
        say("Tienes 30 días desde la entrega para devolverlos, con el ticket de compra."),
        say("Sin ticket no podemos aceptar la devolución, lo siento."),
        callTool("remember", { fact: "Prefiere que le avisemos por WhatsApp." }), say("Anotado: te avisaremos por WhatsApp."),
        say("Te avisaremos por WhatsApp, como prefieres."),
      ],
    });

// Un único archivo SQLite podría guardar las dos cosas; aquí, en memoria.
const vectores = new SqliteVectorStore();
const manual = knowledgeBase({ name: "manual", embedder, store: vectores, trust: "trusted" }); // lo escribimos nosotros
const memoria = knowledgeBase({ name: "memoria", embedder, store: vectores, trust: "trusted" });

const k = new Kipora({
  store: new SqliteStore(),
  providers: [modelo],
  agents: [
    agent({
      name: "soporte",
      instructions: "Eres el asistente de soporte de una tienda online. Responde en español, breve, usando solo el contexto. " +
        "Si el cliente cuenta una preferencia duradera, guárdala con la herramienta remember.",
      model: router({ tiers: ["local/qwen2.5:14b"] }),
      tools: [rememberTool(memoria)],
      memory: { lastMessages: 10, recall: { kb: manual, k: 2, minScore: 0.2 } },
    }),
    agent({
      name: "avisos",
      instructions: "Eres el asistente de soporte. Responde en español, en una frase, según lo que sabes del cliente.",
      model: router({ tiers: ["local/qwen2.5:14b"] }),
      memory: { recall: { kb: memoria, perResource: true, k: 3, minScore: 0.2 } },
    }),
  ],
});

const paso = (t: string) => console.log(`\n=== ${t} ===`);
const recordado = async (r: RunResult) => {
  const started = (await k.events(r.id))[0]!.payload as { recalled?: { hits: Array<{ text: string; score: number }> } };
  return started.recalled?.hits.map((h) => `"${h.text.slice(0, 40)}..." ${h.score}`).join(", ") || "nada";
};

console.log(`Modo: ${real ? `Ollama (embeddings: ${embedder.id})` : "sin conexión (simulado)"}`);

paso("1. Cargamos el manual en la base de conocimiento");
const cargado = await manual.add([
  { id: "devoluciones", text: "Devoluciones: aceptamos devoluciones durante 30 días desde la entrega. Hace falta el ticket de compra; sin ticket no se puede devolver." },
  { id: "envios", text: "Envíos: los pedidos salen con Correos en 48 horas laborables. El envío es gratis desde 50 euros." },
  { id: "garantia", text: "Garantía: los productos electrónicos tienen dos años de garantía del fabricante." },
  { id: "pagos", text: "Pagos: aceptamos tarjeta, Bizum y PayPal. No aceptamos efectivo." },
]);
console.log(`  ${cargado.docs} documentos → ${cargado.chunks} fragmentos con su vector`);

paso("2. Búsqueda por significado");
for (const h of await manual.search("¿el envío es gratis?", { k: 2 })) console.log(`  ${h.docId.padEnd(13)} ${h.score}  ${h.text.slice(0, 60)}...`);

paso("3. Una conversación (thread): el agente recibe el manual relevante");
const r1 = await k.run("soporte", "¿Cuántos días tengo para devolver unos auriculares?", { threadId: "chat-ana-1", resourceId: "cliente-ana" });
console.log(`  Ana: ¿Cuántos días tengo para devolver unos auriculares?\n  Bot: ${r1.output}\n  (recuperado: ${await recordado(r1)})`);

paso("4. Segundo turno en el MISMO thread: recuerda de qué se hablaba");
const r2 = await k.run("soporte", "¿Y si he perdido el ticket?", { threadId: "chat-ana-1", resourceId: "cliente-ana" });
console.log(`  Ana: ¿Y si he perdido el ticket?\n  Bot: ${r2.output}`);
console.log(`  Runs del thread chat-ana-1: ${(await k.store.listRuns!({ threadId: "chat-ana-1" })).length}`);

paso("5. Memoria a largo plazo: el cliente cuenta una preferencia");
const r3 = await k.run("soporte", "Por cierto, avisadme siempre por WhatsApp, que el email no lo miro.", { threadId: "chat-ana-1", resourceId: "cliente-ana" });
console.log(`  Bot: ${r3.output}`);
console.log(`  Recuerdos de cliente-ana: ${await memoria.count({ namespace: "cliente-ana" })}`);

paso("6. Otro día, otra conversación: la preferencia sigue ahí");
const r4 = await k.run("avisos", "Mi pedido ya ha salido, ¿cómo me vais a avisar?", { threadId: "chat-ana-2", resourceId: "cliente-ana" });
console.log(`  Bot: ${r4.output}\n  (recuperado: ${await recordado(r4)})`);

paso("7. Derecho al olvido: borramos todo lo que sabemos de Ana");
console.log(`  Borrados: ${await memoria.remove({ namespace: "cliente-ana" })} · quedan: ${await memoria.count({ namespace: "cliente-ana" })}`);
console.log(`  Cadena de hashes del primer run: ${(await k.verify(r1.id)).ok ? "✔ íntegra" : "✘ rota"}`);
