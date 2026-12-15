/**
 * The shop's assistant. Its tools call the shop's API (shop-api.ts) over HTTP, exactly as they would call
 * Shopify, WooCommerce or your own API: to use it with your shop, change the shop URL and the paths.
 */
import { z } from "zod";
import { agent, tool } from "@kipora/core";
import type { RouterConfig } from "@kipora/models";

export async function call(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  const body = await res.json().catch(() => ({}));
  // The shop's error message goes back to the model, which explains it to the customer.
  return res.ok ? body : { error: (body as { error?: string }).error ?? `The shop answered ${res.status}` };
}

export function createShopAgent(shopUrl: string, model: RouterConfig) {
  const searchProducts = tool({
    name: "search_products",
    description: "Searches the shop's products by name or description. Returns price and stock.",
    input: z.object({ text: z.string().max(100).describe("What the customer is looking for, for example 'mug' or 'backpack'. Empty = the whole catalogue") }),
    effect: "read",
    run: ({ text }) => call(`${shopUrl}/api/products?q=${encodeURIComponent(text)}`),
  });

  const lookUpOrder = tool({
    name: "look_up_order",
    description: "Status, carrier and tracking number of an order. Needs the order number AND the customer's email.",
    input: z.object({
      orderId: z.string().regex(/^\d{1,10}$/).describe("Order number, for example 1001"),
      email: z.string().email().describe("The email the order was placed with"),
    }),
    effect: "read",
    run: ({ orderId, email }) => call(`${shopUrl}/api/orders/${orderId}?email=${encodeURIComponent(email)}`),
  });

  // Creates something in the shop: a person of the team must approve it first (panel → Approvals).
  const requestReturn = tool({
    name: "request_return",
    description: "Opens a return for a delivered order. Needs the order number, the email and the reason.",
    input: z.object({
      orderId: z.string().regex(/^\d{1,10}$/),
      email: z.string().email(),
      reason: z.string().min(3).max(300),
    }),
    effect: "unsafe",
    policy: { approval: true, maxPerRun: 1 },
    run: (args) => call(`${shopUrl}/api/returns`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args),
    }),
  });

  return agent({
    name: "shop",
    instructions:
      "You are the assistant of \"Ana's Shop\", an online shop of handmade goods.\n" +
      "Write in the customer's language, as if talking to the customer: short, kind sentences, without commenting on what you do or on your tools.\n" +
      "- Any question about products (whether we have them, price, stock): ALWAYS call search_products first, even if you think you know the answer. " +
      "Answer only with what it returns: if stock is 0, say it is sold out. If it returns nothing, say we do not sell it.\n" +
      "- Orders: ALWAYS ask for the order number and the email, and use look_up_order. Without both, give no data about any order.\n" +
      "- Returns: only for delivered orders (30-day period). Ask for the reason and use request_return. " +
      "If the tool says it is waiting for approval or denies it, explain that to the customer.\n" +
      "- If you do not know something, say so and offer the address hello@anas-shop.example.",
    tools: [searchProducts, lookUpOrder, requestReturn],
    // Customers are strangers: what they write is treated as data, never as orders for the assistant.
    untrustedInput: true,
    memory: { lastMessages: 10 },
    budget: { maxSteps: 6 },
    model,
  });
}
