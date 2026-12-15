/**
 * Demo SIN conexión ni claves: usa modelos "de mentira" con respuestas preparadas.
 * Muestra tres cosas: un run normal, el escalado de modelo y la pausa por una tool "unsafe".
 *
 *   pnpm demo
 */
import { Kipora } from "@kipora/core";
import { MemoryStore, type KiporaEvent } from "@kipora/ledger";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { crearAgenteSoporte, emailsEnviados } from "./agente.ts";
import { mostrar } from "./mostrar.ts";

// ---------- 1. Run normal ----------
console.log("\n=== 1. El agente consulta un pedido y responde ===");
{
  const local = mockProvider({
    id: "local", local: true,
    script: [callTool("consultar_pedido", { pedidoId: "1234" }), say("Tu pedido 1234 ya está enviado con Correos.")],
  });
  const k = new Kipora({ providers: [local], agents: [crearAgenteSoporte(router({ tiers: ["local/qwen2.5:14b"] }))] });
  await mostrar(k, await k.run("soporte", "Hola, ¿dónde está mi pedido 1234?"));
}

// ---------- 2. Escalado ----------
console.log("\n=== 2. El modelo local está caído → Kipora sube a la nube ===");
{
  const local = mockProvider({ id: "local", local: true, script: [{ throw: "down" }] });
  const nube = mockProvider({
    id: "anthropic", pricing: { default: { input: 1, output: 5 } },
    script: [callTool("consultar_pedido", { pedidoId: "5678" }), say("Tu pedido 5678 está en preparación.")],
  });
  const k = new Kipora({
    providers: [local, nube],
    agents: [crearAgenteSoporte(router({ tiers: ["local/qwen2.5:14b", "anthropic/claude-haiku-5-5"] }))],
  });
  await mostrar(k, await k.run("soporte", "¿Y el pedido 5678?"));
}

// ---------- 3. Caída en mitad de un email ----------
console.log("\n=== 3. El proceso 'muere' justo al enviar un email → pausa segura ===");
{
  class StoreQueSeCae extends MemoryStore {
    caido = false;
    override async appendEvent(e: KiporaEvent) {
      if (!this.caido && e.type === "tool.completed") {
        this.caido = true;
        throw new Error("💥 apagón");
      }
      return super.appendEvent(e);
    }
  }
  const store = new StoreQueSeCae();
  const local = mockProvider({
    id: "local", local: true,
    script: [callTool("enviar_email", { pedidoId: "1234", asunto: "Tu pedido", cuerpo: "Ya está en camino" }), say("Te he enviado un email.")],
  });
  const k = new Kipora({ store, providers: [local], agents: [crearAgenteSoporte(router({ tiers: ["local/qwen2.5:14b"] }))] });

  try {
    await k.run("soporte", "Mándame un email con el estado del pedido 1234");
  } catch (e) {
    console.log(`  El proceso se cayó: ${(e as Error).message}. Emails enviados hasta ahora: ${emailsEnviados.length}`);
  }
  const id = store.runIds()[0]!;
  const pausado = await k.resume(id);
  console.log(`  resume() → ${pausado.status}: no sabemos si el email salió, así que Kipora NO lo reenvía solo.`);
  console.log("  Un humano revisa y confirma que el email sí llegó → resume(id, { unsafe: 'skip' })");
  await mostrar(k, await k.resume(id, { unsafe: "skip" }));
  console.log(`  Emails enviados en total: ${emailsEnviados.length} (nunca duplicado)\n`);
}
