/**
 * Agente de soporte de una tienda online: el ejemplo usado en las guías.
 * Se comparte entre la demo sin conexión (demo-offline.ts) y la demo con Ollama (demo-ollama.ts).
 */
import { z } from "zod";
import { agent, tool } from "@kipora/core";
import type { RouterConfig } from "@kipora/models";

// Una "base de datos" de mentira para el ejemplo.
export const pedidos: Record<string, { estado: string; transportista: string; total: number; email: string }> = {
  "1234": { estado: "enviado", transportista: "Correos", total: 59.9, email: "ana@ejemplo.com" },
  "5678": { estado: "en preparación", transportista: "-", total: 120, email: "luis@ejemplo.com" },
};

export const emailsEnviados: Array<{ para: string; asunto: string }> = [];

export const consultarPedido = tool({
  name: "consultar_pedido",
  description: "Obtiene el estado, el transportista y el total de un pedido a partir de su número.",
  input: z.object({ pedidoId: z.string().describe("Número de pedido, por ejemplo 1234") }),
  effect: "read",
  run: async ({ pedidoId }) => pedidos[pedidoId] ?? { error: `No existe el pedido ${pedidoId}` },
});

export const enviarEmail = tool({
  name: "enviar_email",
  description: "Envía un email al cliente del pedido.",
  input: z.object({ pedidoId: z.string(), asunto: z.string(), cuerpo: z.string() }),
  effect: "unsafe",
  policy: { maxPerRun: 1 },
  run: async ({ pedidoId, asunto }, ctx) => {
    const p = pedidos[pedidoId];
    if (!p) throw new Error(`No existe el pedido ${pedidoId}`);
    // En un sistema real: mailer.send({ ..., idempotencyKey: ctx.idempotencyKey })
    emailsEnviados.push({ para: p.email, asunto });
    return `Email enviado a ${p.email} (clave ${ctx.idempotencyKey})`;
  },
});

// La misma herramienta, pero un humano debe aprobar cada email antes de enviarlo (Fase 2).
export const enviarEmailConAprobacion = tool({ ...enviarEmail, policy: { maxPerRun: 1, approval: true } });

export function crearAgenteSoporte(model: RouterConfig, opciones: { aprobarEmails?: boolean } = {}) {
  return agent({
    name: "soporte",
    instructions:
      "Eres el agente de soporte de una tienda online. Responde en español, breve y amable. " +
      "Usa consultar_pedido para saber el estado de un pedido. Solo envía un email si el cliente lo pide.",
    tools: [consultarPedido, opciones.aprobarEmails ? enviarEmailConAprobacion : enviarEmail],
    model,
    budget: { maxUsd: 0.05, maxSteps: 6 },
  });
}
