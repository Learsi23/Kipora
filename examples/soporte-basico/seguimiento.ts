/**
 * Workflow de ejemplo (Fase 2, parte 3): seguimiento de un pedido después de la compra.
 *
 *  1. Consulta el pedido.                                    (paso)
 *  2. Espera un tiempo (días en la vida real).               (espera durable)
 *  3. El agente de soporte escribe al cliente; el email
 *     necesita aprobación humana.                            (agente hijo)
 *  4. Espera la valoración del cliente, como mucho 1 día.    (señal con plazo)
 *  5. Guarda la valoración.                                  (paso)
 */
import { z } from "zod";
import { workflow } from "@kipora/core";
import { pedidos } from "./agente.ts";

export const valoraciones: Array<{ pedidoId: string; nota: number | null }> = [];

export const seguimientoPedido = workflow({
  name: "seguimiento_pedido",
  description: "Escribe al cliente tras la compra y recoge su valoración",
  input: z.object({ pedidoId: z.string(), espera: z.string().default("3d") }),
  run: async (ctx, { pedidoId, espera }) => {
    const pedido = await ctx.step("consultar", () => {
      const p = pedidos[pedidoId];
      if (!p) throw new Error(`No existe el pedido ${pedidoId}`);
      return { ...p, pedidoId };
    });

    await ctx.sleep("esperar_entrega", espera);

    const email = await ctx.agent("escribir_cliente", "soporte",
      `Envía un email al cliente del pedido ${pedidoId} (estado: ${pedido.estado}) preguntando si todo llegó bien ` +
      "y pidiéndole una valoración del 1 al 5.");

    const valoracion = await ctx.waitForSignal<{ nota: number }>("valoracion", { timeout: "1d" });

    await ctx.step("guardar_valoracion", () => {
      valoraciones.push({ pedidoId, nota: valoracion?.nota ?? null });
      return true;
    });

    return { pedidoId, emailEnviado: email.status === "completed", nota: valoracion?.nota ?? null };
  },
});
