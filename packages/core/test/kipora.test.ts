import { describe, expect, it } from "vitest";
import { z } from "zod";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore, type KiporaEvent } from "@kipora/ledger";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { SqliteStore } from "@kipora/store-sqlite";
import { Kipora, RunLockedError, agent, tool } from "../src/index.ts";

// ---------- Herramientas de ejemplo ----------
function makeTools() {
  const log = { consultas: 0, emails: [] as string[], reembolsos: [] as number[], keys: [] as string[] };
  const consultarPedido = tool({
    name: "consultar_pedido",
    description: "Estado de un pedido",
    input: z.object({ pedidoId: z.string() }),
    effect: "read",
    run: ({ pedidoId }) => {
      log.consultas++;
      return { pedidoId, estado: "enviado" };
    },
  });
  const enviarEmail = tool({
    name: "enviar_email",
    description: "Envía un email",
    input: z.object({ para: z.string(), cuerpo: z.string() }),
    effect: "unsafe",
    run: ({ para }, ctx) => {
      log.emails.push(para);
      log.keys.push(ctx.idempotencyKey);
      return "enviado";
    },
  });
  const reembolsar = tool({
    name: "reembolsar",
    description: "Devuelve dinero",
    input: z.object({ monto: z.number() }),
    effect: "idempotent",
    policy: { maxPerRun: 1, args: (a) => (a.monto <= 100 ? true : `el monto ${a.monto} supera el máximo de 100`) },
    run: ({ monto }) => {
      log.reembolsos.push(monto);
      return "ok";
    },
  });
  return { log, consultarPedido, enviarEmail, reembolsar };
}

/** Store que "se cae" (lanza un error) la primera vez que se intenta guardar cierto evento. Simula que el proceso muere. */
class CrashingStore extends MemoryStore {
  private crashed = false;
  constructor(private crashOn: (e: KiporaEvent) => boolean) {
    super();
  }
  override async appendEvent(e: KiporaEvent) {
    if (!this.crashed && this.crashOn(e)) {
      this.crashed = true;
      throw new Error("💥 el proceso murió");
    }
    return super.appendEvent(e);
  }
}

const types = (events: KiporaEvent[]) => events.map((e) => e.type);

describe("Kipora: ciclo básico", () => {
  it("el agente usa una tool, responde y todo queda en el ledger", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "m", script: [callTool("consultar_pedido", { pedidoId: "1234" }), say("Tu pedido 1234 está enviado.")] });
    const k = new Kipora({
      providers: [llm],
      agents: [agent({ name: "soporte", instructions: "Ayuda", tools: [t.consultarPedido], model: router({ tiers: ["m/x"] }) })],
    });

    const r = await k.run("soporte", "¿Dónde está mi pedido 1234?");
    expect(r.status).toBe("completed");
    expect(r.output).toBe("Tu pedido 1234 está enviado.");
    expect(r.tokensIn).toBe(200);
    expect(types(await k.events(r.id))).toEqual([
      "run.started", "model.requested", "model.responded", "tool.called", "tool.completed",
      "model.requested", "model.responded", "run.completed",
    ]);
    expect((await k.verify(r.id)).ok).toBe(true);
    // El modelo recibió el resultado de la tool en la segunda llamada
    expect(llm.calls[1]!.messages.at(-1)).toMatchObject({ role: "tool", name: "consultar_pedido" });
    // Y la descripción de la tool como esquema JSON
    expect(llm.calls[0]!.tools?.[0]?.parameters).toMatchObject({ type: "object", required: ["pedidoId"] });
  });
});

describe("Kipora: durabilidad", () => {
  it("tras una caída, resume() no repite las llamadas al modelo ya hechas", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "m", script: [callTool("consultar_pedido", { pedidoId: "1" }), say("Listo")] });
    const store = new CrashingStore((e) => e.type === "tool.completed");
    const k = new Kipora({
      store, providers: [llm],
      agents: [agent({ name: "a", instructions: "", tools: [t.consultarPedido], model: router({ tiers: ["m/x"] }) })],
    });

    await expect(k.run("a", "hola")).rejects.toThrow(/murió/);
    const id = store.runIds()[0]!;
    expect((await k.getRun(id))?.status).toBe("running"); // quedó "colgado", como tras un apagón

    const r = await k.resume(id);
    expect(r.status).toBe("completed");
    expect(r.output).toBe("Listo");
    expect(llm.calls).toHaveLength(2); // 1 antes de la caída + 1 después. El paso 0 NO se repitió.
    expect(t.log.consultas).toBe(2); // la tool "read" sí se repitió: es seguro
    expect((await k.verify(id)).ok).toBe(true);
  });

  it("una tool 'unsafe' interrumpida deja el run en pausa hasta que un humano decida", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "m", script: [callTool("enviar_email", { para: "ana@x.com", cuerpo: "hola" }), say("Email enviado")] });
    const store = new CrashingStore((e) => e.type === "tool.completed");
    const k = new Kipora({
      store, providers: [llm],
      agents: [agent({ name: "a", instructions: "", tools: [t.enviarEmail], model: router({ tiers: ["m/x"] }) })],
    });

    await expect(k.run("a", "manda el email")).rejects.toThrow();
    const id = store.runIds()[0]!;
    expect(t.log.emails).toHaveLength(1); // el email SÍ salió, pero no llegó a registrarse

    const paused = await k.resume(id);
    expect(paused.status).toBe("paused");
    expect(paused.pause).toMatchObject({ reason: "unsafe_tool_interrupted", tool: "enviar_email" });
    expect(t.log.emails).toHaveLength(1); // no se reenvió

    const again = await k.resume(id); // sin decisión: sigue en pausa
    expect(again.status).toBe("paused");

    const done = await k.resume(id, { unsafe: "skip" }); // un humano comprobó que el email llegó
    expect(done.status).toBe("completed");
    expect(t.log.emails).toHaveLength(1);
    expect((await k.verify(id)).ok).toBe(true);
  });

  it("con unsafe: 'retry' se repite usando la MISMA clave de idempotencia", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "m", script: [callTool("enviar_email", { para: "ana@x.com", cuerpo: "hola" }), say("ok")] });
    const store = new CrashingStore((e) => e.type === "tool.completed");
    const k = new Kipora({
      store, providers: [llm],
      agents: [agent({ name: "a", instructions: "", tools: [t.enviarEmail], model: router({ tiers: ["m/x"] }) })],
    });
    await expect(k.run("a", "x")).rejects.toThrow();
    const id = store.runIds()[0]!;
    await k.resume(id, { unsafe: "retry" });
    expect(t.log.keys).toHaveLength(2);
    expect(t.log.keys[0]).toBe(t.log.keys[1]);
  });

  it("con SQLite, otra instancia de Kipora (otro proceso) puede reanudar", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kipora-"));
    const file = join(dir, "k.db");
    try {
      const t = makeTools();
      const script = [callTool("consultar_pedido", { pedidoId: "9" }), say("fin")];
      const llm1 = mockProvider({ id: "m", script: [script[0]!, { throw: "down" }] });
      const def = agent({ name: "a", instructions: "", tools: [t.consultarPedido], model: router({ tiers: ["m/x"] }) });

      const store1 = new SqliteStore(file);
      const r1 = await new Kipora({ store: store1, providers: [llm1], agents: [def] }).run("a", "hola");
      expect(r1.status).toBe("failed"); // el proveedor cayó en el paso 1
      store1.close();

      const llm2 = mockProvider({ id: "m", script: [script[1]!] });
      const store2 = new SqliteStore(file);
      const r2 = await new Kipora({ store: store2, providers: [llm2], agents: [def] }).resume(r1.id);
      expect(r2.status).toBe("completed");
      expect(r2.output).toBe("fin");
      expect(llm2.calls).toHaveLength(1);
      expect(t.log.consultas).toBe(1); // la tool ya completada no se repitió
      expect((await store2.listEvents(r1.id)).length).toBeGreaterThan(5);
      store2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Kipora: bloqueo por run", () => {
  it("dos resume() a la vez del mismo run: uno gana y el otro recibe RunLockedError", async () => {
    const llm = mockProvider({
      id: "m",
      // Two failures: the first one is retried with the same model, the second one makes the run fail.
      script: [{ throw: "down" }, { throw: "down" }, async () => { await new Promise((r) => setTimeout(r, 100)); return say("ok"); }, say("no debería")],
    });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", model: router({ tiers: ["m/x"] }) })] });
    const r = await k.run("a", "x");
    expect(r.status).toBe("failed");
    const results = await Promise.allSettled([k.resume(r.id), k.resume(r.id)]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((x) => x.status === "rejected" && x.reason instanceof RunLockedError)).toHaveLength(1);
    // Una vez liberado, se puede volver a reanudar (ya está completado: no llama al modelo)
    expect((await k.resume(r.id)).status).toBe("completed");
    expect(llm.calls).toHaveLength(3);
  });
});

describe("Kipora: router de modelos", () => {
  it("si el modelo local cae, sube a la nube y lo registra", async () => {
    const local = mockProvider({ id: "local", local: true, script: [{ throw: "down" }] });
    const cloud = mockProvider({ id: "cloud", script: [say("hola desde la nube")] });
    const k = new Kipora({ providers: [local, cloud], agents: [agent({ name: "a", instructions: "", model: router({ tiers: ["local/q", "cloud/c"] }) })] });
    const r = await k.run("a", "hola");
    expect(r.output).toBe("hola desde la nube");
    const esc = (await k.events(r.id)).find((e) => e.type === "model.escalated");
    expect(esc?.payload).toMatchObject({ from: "local/q", to: "cloud/c", reason: "error" });
  });

  it("con privacy local-only NUNCA usa la nube, aunque lo local falle", async () => {
    const local = mockProvider({ id: "local", local: true, script: [{ throw: "down" }] });
    const cloud = mockProvider({ id: "cloud", script: [say("no debería")] });
    const k = new Kipora({
      providers: [local, cloud],
      agents: [agent({ name: "a", instructions: "", privacy: "local-only", model: router({ tiers: ["local/q", "cloud/c"] }) })],
    });
    const r = await k.run("a", "datos sensibles");
    expect(r.status).toBe("failed");
    expect(cloud.calls).toHaveLength(0);
  });

  it("si el modelo se equivoca 2 veces con los argumentos, sube de nivel", async () => {
    const t = makeTools();
    const small = mockProvider({ id: "s", script: [callTool("consultar_pedido", { id: 1 }), callTool("consultar_pedido", { numero: 1 })] });
    const big = mockProvider({ id: "b", script: [callTool("consultar_pedido", { pedidoId: "1" }), say("ok")] });
    const k = new Kipora({
      providers: [small, big],
      agents: [agent({ name: "a", instructions: "", tools: [t.consultarPedido], model: router({ tiers: ["s/m", "b/m"] }) })],
    });
    const r = await k.run("a", "x");
    expect(r.output).toBe("ok");
    expect(small.calls).toHaveLength(2);
    expect(t.log.consultas).toBe(1);
    const esc = (await k.events(r.id)).find((e) => e.type === "model.escalated");
    expect(esc?.payload.reason).toBe("invalid_output");
  });

  it("una respuesta cortada (max_tokens): reintenta una vez, luego sube de nivel", async () => {
    const basura = { text: "ICU ICU ICU", toolCalls: [], usage: { inputTokens: 10, outputTokens: 1024 }, stopReason: "max_tokens" as const };
    const small = mockProvider({ id: "s", local: true, script: [basura, basura] });
    const big = mockProvider({ id: "b", script: [say("respuesta buena")] });
    const k = new Kipora({ providers: [small, big], agents: [agent({ name: "a", instructions: "", model: router({ tiers: ["s/m", "b/m"] }) })] });
    const r = await k.run("a", "x");
    expect(r.output).toBe("respuesta buena");
    expect(small.calls).toHaveLength(2);
    const esc = (await k.events(r.id)).find((e) => e.type === "model.escalated");
    expect(esc?.payload.detail).toMatch(/cortada/);

    // Sin otro nivel: falla de forma controlada en lugar de devolver basura
    const solo = mockProvider({ id: "s", local: true, script: [basura, basura] });
    const k2 = new Kipora({ providers: [solo], agents: [agent({ name: "a", instructions: "", model: router({ tiers: ["s/m"] }) })] });
    const r2 = await k2.run("a", "x");
    expect(r2.status).toBe("failed");
    expect(r2.output).toBeNull();
  });

  it("una llamada a herramienta mal formada en el texto: el reintento con el mismo modelo la arregla", async () => {
    const t = makeTools();
    const roto = say('spNeticiar_pedido {"pedidoId": "1234"}');
    const llm = mockProvider({ id: "l", local: true, script: [roto, callTool("consultar_pedido", { pedidoId: "1234" }), say("Enviado")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", tools: [t.consultarPedido], model: router({ tiers: ["l/m"] }) })] });
    const r = await k.run("a", "¿mi pedido?");
    expect(r).toMatchObject({ status: "completed", output: "Enviado" });
    const events = await k.events(r.id);
    expect(events.filter((e) => e.type === "model.failed")[0]?.payload.error).toMatch(/mal formada/);
    expect(events.some((e) => e.payload.rejected === true)).toBe(true);
    expect((await k.verify(r.id)).ok).toBe(true);
  });

  it("una respuesta normal sin JSON no se considera mal formada aunque haya tools", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "l", script: [say("¿Me das el número de pedido? Por ejemplo {1234}.")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", tools: [t.consultarPedido], model: router({ tiers: ["l/m"] }) })] });
    expect((await k.run("a", "hola")).status).toBe("completed");
  });

  it("un error transitorio del proveedor (500) se reintenta una vez con el mismo modelo", async () => {
    const local = mockProvider({ id: "local", local: true, script: [{ throw: "down" }, say("segunda vez bien")] });
    const cloud = mockProvider({ id: "cloud", script: [say("no debería")] });
    const k = new Kipora({ providers: [local, cloud], agents: [agent({ name: "a", instructions: "", model: router({ tiers: ["local/q", "cloud/c"] }) })] });
    const r = await k.run("a", "x");
    expect(r.output).toBe("segunda vez bien");
    expect(cloud.calls).toHaveLength(0);
    expect(local.calls).toHaveLength(2);
  });

  it("un timeout también provoca escalado", async () => {
    const slow = mockProvider({ id: "slow", local: true, script: [{ throw: "timeout" }] });
    const fast = mockProvider({ id: "fast", script: [say("rápido")] });
    const k = new Kipora({ providers: [slow, fast], agents: [agent({ name: "a", instructions: "", model: router({ tiers: ["slow/m", "fast/m"], timeoutMs: 50 }) })] });
    const r = await k.run("a", "x");
    expect(r.output).toBe("rápido");
    const failed = (await k.events(r.id)).find((e) => e.type === "model.failed");
    expect(failed?.payload.reason).toBe("timeout");
  });
});

describe("Kipora: seguridad y límites", () => {
  it("bloquea por política los argumentos no permitidos (monto > 100)", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "m", script: [callTool("reembolsar", { monto: 500 }), say("No pude")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", tools: [t.reembolsar], model: router({ tiers: ["m/x"] }) })] });
    const r = await k.run("a", "devuélveme 500");
    expect(t.log.reembolsos).toEqual([]);
    const blocked = (await k.events(r.id)).find((e) => e.type === "tool.blocked");
    expect(String(blocked?.payload.content)).toMatch(/supera el máximo/);
  });

  it("maxPerRun: la segunda llamada se bloquea", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "m", script: [callTool("reembolsar", { monto: 10 }), callTool("reembolsar", { monto: 20 }), say("fin")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", tools: [t.reembolsar], model: router({ tiers: ["m/x"] }) })] });
    await k.run("a", "x");
    expect(t.log.reembolsos).toEqual([10]);
  });

  it("una tool que el agente no tiene se bloquea", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "m", script: [callTool("borrar_todo", {}), say("fin")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", tools: [t.consultarPedido], model: router({ tiers: ["m/x"] }) })] });
    const r = await k.run("a", "x");
    expect(types(await k.events(r.id))).toContain("tool.blocked");
  });

  it("detecta bucles (misma tool y mismos argumentos 3 veces seguidas)", async () => {
    const t = makeTools();
    const same = callTool("consultar_pedido", { pedidoId: "1" });
    const llm = mockProvider({ id: "m", script: [same, same, same, say("nunca")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", tools: [t.consultarPedido], model: router({ tiers: ["m/x"] }) })] });
    const r = await k.run("a", "x");
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/Bucle/);
    expect(t.log.consultas).toBe(2);
  });

  it("corta de forma controlada al agotar el presupuesto", async () => {
    const t = makeTools();
    const usage = { inputTokens: 1_000_000, outputTokens: 0 }; // 1 USD por llamada con este precio
    const llm = mockProvider({
      id: "m", pricing: { default: { input: 1, output: 1 } },
      script: [
        callTool("consultar_pedido", { pedidoId: "1" }, "c1", usage),
        callTool("consultar_pedido", { pedidoId: "2" }, "c2", usage),
        say("nunca llega", usage),
      ],
    });
    const k = new Kipora({
      providers: [llm],
      agents: [agent({ name: "a", instructions: "", tools: [t.consultarPedido], model: router({ tiers: ["m/x"] }), budget: { maxUsd: 1.5, maxTokensPerCall: 100 } })],
    });
    const r = await k.run("a", "x");
    // Llamada 1: 1 USD. Llamada 2: la estimación previa era pequeña, se permite → 2 USD.
    // Llamada 3: ya se superó el límite → se corta antes de llamar.
    expect(r.status).toBe("failed");
    expect(r.costUsd).toBeCloseTo(2);
    expect(llm.calls).toHaveLength(2);
    expect(types(await k.events(r.id))).toContain("budget.exceeded");
  });

  it("respeta maxSteps", async () => {
    const t = makeTools();
    const llm = mockProvider({ id: "m", script: [callTool("consultar_pedido", { pedidoId: "1" }), callTool("consultar_pedido", { pedidoId: "2" }), say("fin")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", tools: [t.consultarPedido], model: router({ tiers: ["m/x"] }), budget: { maxSteps: 2 } })] });
    const r = await k.run("a", "x");
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/2 pasos/);
  });

  it("no guarda secretos en el ledger", async () => {
    const llm = mockProvider({ id: "m", script: [say("ok")] });
    const k = new Kipora({ providers: [llm], agents: [agent({ name: "a", instructions: "", model: router({ tiers: ["m/x"] }) })] });
    const r = await k.run("a", "mi api key es sk-proj-abcdefghijklmnopqrstuvwxyz123");
    const started = (await k.events(r.id))[0]!;
    expect(JSON.stringify(started.payload)).not.toContain("abcdefghijklmnopqrstuvwxyz123");
  });

  it("falla al arrancar si la configuración del agente es imposible", () => {
    const cloud = mockProvider({ id: "cloud", script: [] });
    expect(() => new Kipora({ providers: [cloud], agents: [agent({ name: "a", instructions: "", privacy: "local-only", model: router({ tiers: ["cloud/c"] }) })] })).toThrow(/local-only/);
  });
});
