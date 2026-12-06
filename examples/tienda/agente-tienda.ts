/**
 * The shop's assistant. Its tools call the shop's API (tienda-api.ts) over HTTP, exactly as they would call
 * Shopify, WooCommerce or your own API: to use it with your shop, change TIENDA_URL and the paths.
 */
import { z } from "zod";
import { agent, tool } from "@kipora/core";
import type { RouterConfig } from "@kipora/models";

export async function llamar(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  const body = await res.json().catch(() => ({}));
  // The shop's error message goes back to the model, which explains it to the customer.
  return res.ok ? body : { error: (body as { error?: string }).error ?? `La tienda respondió ${res.status}` };
}

export function crearAgenteTienda(tiendaUrl: string, model: RouterConfig) {
  const buscarProductos = tool({
    name: "buscar_productos",
    description: "Busca productos de la tienda por nombre o descripción. Devuelve precio y stock.",
    input: z.object({ texto: z.string().max(100).describe("Qué busca el cliente, por ejemplo 'taza' o 'mochila'. Vacío = todo el catálogo") }),
    effect: "read",
    run: ({ texto }) => llamar(`${tiendaUrl}/api/productos?q=${encodeURIComponent(texto)}`),
  });

  const consultarPedido = tool({
    name: "consultar_pedido",
    description: "Estado, transportista y número de seguimiento de un pedido. Necesita el número de pedido Y el email del cliente.",
    input: z.object({
      pedidoId: z.string().regex(/^\d{1,10}$/).describe("Número de pedido, por ejemplo 1001"),
      email: z.string().email().describe("Email con el que se hizo el pedido"),
    }),
    effect: "read",
    run: ({ pedidoId, email }) => llamar(`${tiendaUrl}/api/pedidos/${pedidoId}?email=${encodeURIComponent(email)}`),
  });

  // Creates something in the shop: a person of the team must approve it first (panel → Aprobaciones).
  const solicitarDevolucion = tool({
    name: "solicitar_devolucion",
    description: "Abre una devolución de un pedido entregado. Necesita número de pedido, email y motivo.",
    input: z.object({
      pedidoId: z.string().regex(/^\d{1,10}$/),
      email: z.string().email(),
      motivo: z.string().min(3).max(300),
    }),
    effect: "unsafe",
    policy: { approval: true, maxPerRun: 1 },
    run: (args) => llamar(`${tiendaUrl}/api/devoluciones`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args),
    }),
  });

  return agent({
    name: "tienda",
    instructions:
      "Eres el asistente de «La Tienda de Ana», una tienda online de artesanía.\n" +
      "Escribe SOLO en español, como si hablaras con el cliente: frases cortas y amables, sin comentar lo que haces ni tus herramientas.\n" +
      "- Cualquier pregunta sobre productos (si los tenéis, precio, stock): llama SIEMPRE antes a buscar_productos, aunque creas saber la respuesta. " +
      "Responde solo con lo que devuelva: si stock es 0, di que está agotado. Si no devuelve nada, di que no lo vendemos.\n" +
      "- Pedidos: pide SIEMPRE el número de pedido y el email, y usa consultar_pedido. Sin los dos no des datos de ningún pedido.\n" +
      "- Devoluciones: solo de pedidos entregados (plazo de 30 días). Pide el motivo y usa solicitar_devolucion. " +
      "Si la herramienta dice que espera aprobación o la rechaza, explícaselo al cliente.\n" +
      "- Si no sabes algo, dilo y ofrece el email hola@latiendadeana.es.",
    tools: [buscarProductos, consultarPedido, solicitarDevolucion],
    // Customers are strangers: what they write is treated as data, never as orders for the assistant.
    untrustedInput: true,
    memory: { lastMessages: 10 },
    budget: { maxSteps: 6 },
    model,
  });
}
