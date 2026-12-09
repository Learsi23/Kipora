/**
 * The staff agents behind the buttons in Panel → Equipo IA. They read signals the shop computes in
 * code (low stock, catalogue problems, risky orders, reviews), and leave proposals in the AI inbox.
 * None of them changes an order, a price or a product: a person decides in the inbox.
 *
 *   briefing  the day's summary            restock  what to reorder
 *   content   product descriptions         reviews  replies to reviews
 *   risk      orders worth a look          catalog  problems in the catalogue
 *
 * The guard that matters: a proposal is only accepted for something the shop listed in THIS run
 * (a SKU from low_stock, an order from risky_orders...). A model that invents an order number or a
 * product gets an error back, not a task in the inbox.
 */
import { z } from "zod";
import { agent, tool, type AgentDef, type ToolContext } from "@kipora/core";
import type { RouterConfig } from "@kipora/models";
import type { ShopApi } from "./shop-api.ts";
import { parseAmount } from "./bots.ts";

/** What each run has seen, per kind: "restock" → the SKUs low_stock returned in that run. */
const seen = new Map<string, Set<string>>();
function remember(ctx: ToolContext, kind: string, values: string[]) {
  const key = `${ctx.runId}:${kind}`;
  if (seen.size > 5000) seen.clear(); // a cache, not a store: the ledger is the record
  seen.set(key, new Set([...(seen.get(key) ?? []), ...values]));
}
const wasSeen = (ctx: ToolContext, kind: string, value: string) => seen.get(`${ctx.runId}:${kind}`)?.has(value) ?? false;

/** Every number in a JSON answer: what the briefing may quote. */
function numbersIn(data: unknown): string[] {
  return [...JSON.stringify(data ?? null).matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => m[0]);
}

/**
 * The briefing's figures must be ones the tools gave (rounded is fine: 210355.60 may be written "210 356 kr").
 * Dates and times are not figures. Returns the first number nobody gave, or undefined.
 */
export function unknownNumber(text: string, known: Iterable<string>): string | undefined {
  const values = [...known].map(Number).filter((n) => Number.isFinite(n));
  const clean = text.replace(/\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}/g, " ");
  for (const m of clean.matchAll(/\d{1,3}(?:[  .,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d+)?/g)) {
    const n = parseAmount(m[0]);
    if (!values.some((k) => Math.abs(k - n) < 1)) return m[0];
  }
  return undefined;
}

const PLAIN = "Write in Spanish, plain text, no Markdown. Be brief: the staff reads this between other things.";
const today = () => new Date().toISOString().slice(0, 10);

async function addTask(api: ShopApi, body: Record<string, unknown>) {
  const r = await api("/api/assistants/tasks", { method: "POST", body });
  return r?.error ? { error: r.error } : { ok: true, duplicate: r.duplicate };
}

export function createStaffAgents(api: ShopApi, model: RouterConfig): AgentDef[] {
  return [briefing(api, model), restock(api, model), content(api, model), reviews(api, model), risk(api, model), catalog(api, model)];
}

// ------------------------------------------------------------------ briefing

function briefing(api: ShopApi, model: RouterConfig): AgentDef {
  // The figures are written by code, labels included: a model that copies numbers puts some of them in the wrong
  // sentence ("last 7 days: 317" was today's figure). The model only adds what to look at today.
  const facts = new Map<string, string>();
  const kr = (n: number) => `${new Intl.NumberFormat("sv-SE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)} kr`;
  const todaysFigures = tool({
    name: "todays_figures",
    description: "Today's figures (sales, orders, stock, catalogue, risky orders, reviews), already written as lines. Call it first.",
    input: z.object({}),
    effect: "read",
    run: async (_, ctx) => {
      const [d, low, issues, risky, bad] = await Promise.all([
        api("/api/admin/sales/dashboard"), api("/api/assistants/insights/low-stock"), api("/api/assistants/insights/catalog-issues"),
        api("/api/assistants/insights/risky-orders"), api("/api/assistants/insights/reviews?days=7&maxRating=2"),
      ]);
      if (d?.error) return { error: d.error };
      // The shop sends at most N of each list: a full list means "N or more", not exactly N.
      const count = (x: unknown, cap: number) => (!Array.isArray(x) ? "sin datos" : x.length >= cap ? `${cap} o más` : String(x.length));
      const lines = [
        `Hoy: ${d.ordersToday} pedidos, ${kr(d.revenueToday)}.`,
        `Últimos 7 días: ${kr(d.revenue7Days)}. Últimos 30 días: ${kr(d.revenue30Days)} (devuelto: ${kr(d.refunded30Days)}).`,
        `Pedidos esperando envío: ${d.awaitingShipment}. Pendientes de pago: ${d.pendingPayment}.`,
        `Productos con poco stock: ${d.lowStockProducts}. Se acaban en menos de 2 semanas: ${count(low, 30)}.`,
        `Problemas en el catálogo: ${count(issues, 100)}. Pedidos para revisar: ${count(risky, 20)}.`,
        `Valoración media (30 días): ${d.averageRating30Days}. Reseñas de 1-2 estrellas esta semana: ${count(bad, 30)}.`,
      ].join("\n");
      if (facts.size > 1000) facts.clear();
      facts.set(ctx.runId, lines);
      remember(ctx, "number", [...numbersIn(d), ...numbersIn(lines)]);
      return { figures: lines };
    },
  });
  const saveBriefing = tool({
    name: "save_briefing",
    description: "Saves today's briefing in the AI inbox: the figures (added by the shop) plus your advice. Call it once, at the end.",
    input: z.object({ advice: z.string().min(20).max(1500).describe("2-4 short lines, in Spanish: what the team should look at first today, and why") }),
    effect: "idempotent",
    policy: { maxPerRun: 3, alone: true },
    run: async ({ advice }, ctx) => {
      const figures = facts.get(ctx.runId);
      if (!figures) return { error: "Call todays_figures first." };
      // A figure no tool gave is made up.
      const made = unknownNumber(advice, seen.get(`${ctx.runId}:number`) ?? []);
      if (made) return { error: `"${made}" is not one of today's figures. Use only those, or no figures at all, and call save_briefing again.` };
      const text = `${figures}\n\nQué mirar hoy:\n${advice.trim()}`;
      const r = await addTask(api, { kind: "Briefing", title: `Resumen del día ${today()}`, body: text, agent: "briefing", dedupKey: `briefing:${today()}` });
      return "error" in r ? r : { ok: true, saved: text };
    },
  });
  return agent({
    name: "briefing",
    instructions: [
      "You write the team's daily briefing for an online shop.",
      "First call todays_figures. Then decide what the team should look at first today (2-4 short lines, in Spanish) and call save_briefing with that advice.",
      "Never calculate totals or percentages yourself. The figures are today's only: never talk about increases, drops or trends.",
      "If a figure is 0, there is nothing to do about it. Finish by answering with the text save_briefing returned in \"saved\", exactly.",
      PLAIN,
    ].join("\n"),
    tools: [todaysFigures, saveBriefing],
    finishWith: { tool: "save_briefing", reminder: "Call save_briefing with your advice before you finish." },
    // The answer is the saved briefing, word for word: the figures in it were written by code.
    answerGuard: {
      check: (answer, calls) => {
        const saved = calls.filter((c) => c.tool === "save_briefing" && c.ok).map((c) => { try { return JSON.parse(c.content)?.saved as string | undefined; } catch { return undefined; } }).find(Boolean);
        // Word for word (spaces aside): a copy that turns 4.21 into 4.2 is not the briefing.
        const flat = (t: string) => t.replace(/\s+/g, " ").trim();
        return saved && flat(answer) !== flat(saved) ? 'answer with the text save_briefing returned in "saved", exactly, without changing anything.' : undefined;
      },
      fallback: "Resumen del día guardado en la Bandeja IA.",
    },
    model,
  });
}

// ------------------------------------------------------------------ restock

function restock(api: ShopApi, model: RouterConfig): AgentDef {
  const lowStock = tool({
    name: "low_stock",
    description: "Products that run out within two weeks at the current pace: stock, units sold in the last 30 days, days left.",
    input: z.object({}),
    effect: "read",
    run: async (_, ctx) => {
      const items = await api("/api/assistants/insights/low-stock?days=30");
      if (Array.isArray(items)) remember(ctx, "restock", items.map((i: any) => i.sku));
      return items;
    },
  });
  const proposeRestock = tool({
    name: "propose_restock",
    description: "Proposes reordering one product from low_stock. The quantity is computed by the shop's rule (a month of sales), not by you.",
    input: z.object({
      sku: z.string().max(32),
      stock: z.number().int().min(0),
      soldLast30Days: z.number().int().min(0),
      reason: z.string().min(5).max(300).describe("Why it is urgent, in one sentence"),
    }),
    effect: "idempotent",
    policy: { maxPerRun: 15 },
    run: ({ sku, stock, soldLast30Days, reason }, ctx) => {
      if (!wasSeen(ctx, "restock", sku)) return { error: `${sku} is not in the low_stock list of this run. Only propose products low_stock returned.` };
      const quantity = Math.max(1, soldLast30Days - stock);
      return addTask(api, {
        kind: "Restock", title: `Reponer ${sku}: ${quantity} uds.`, agent: "restock", dedupKey: `restock:${sku}:${today()}`,
        body: `${reason}\nStock: ${stock}. Vendidas en 30 días: ${soldLast30Days}. Propuesta (un mes de ventas): ${quantity} unidades.`,
      });
    },
  });
  return agent({
    name: "restock",
    instructions: [
      "You help an online shop reorder in time. Call low_stock, then propose_restock for each product that is out of stock or has the fewest days left (at most 15), copying sku, stock and soldLast30Days exactly from low_stock.",
      "Then answer with a short list of what you proposed. If low_stock is empty, say nothing needs reordering.",
      PLAIN,
    ].join("\n"),
    tools: [lowStock, proposeRestock],
    finishWith: { tool: "low_stock", reminder: "Call low_stock first: you cannot know the stock without it." },
    model,
  });
}

// ------------------------------------------------------------------ content

function content(api: ShopApi, model: RouterConfig): AgentDef {
  const weak = tool({
    name: "weak_descriptions",
    description: "Products whose description is missing or very short.",
    input: z.object({}),
    effect: "read",
    run: async (_, ctx) => {
      const issues = await api("/api/assistants/insights/catalog-issues");
      if (!Array.isArray(issues)) return issues;
      const list = issues.filter((i: any) => i.issue.startsWith("The description")).slice(0, 10);
      remember(ctx, "content", list.map((i: any) => i.sku));
      return list;
    },
  });
  const getProduct = tool({
    name: "get_product",
    description: "A product's name, category, brand, price and current description, by SKU.",
    input: z.object({ sku: z.string().max(32) }),
    effect: "read",
    run: async ({ sku }, ctx) => {
      const p = await api(`/api/assistants/insights/products/${encodeURIComponent(sku)}`);
      if (!p?.error) remember(ctx, "content-id", [`${sku}=${p.id}`]);
      return p;
    },
  });
  const proposeText = tool({
    name: "propose_text",
    description: "Proposes a new description for one product (after get_product). A person reviews it and applies it.",
    input: z.object({ sku: z.string().max(32), productId: z.string().uuid(), text: z.string().min(80).max(900) }),
    effect: "idempotent",
    policy: { maxPerRun: 5 },
    run: ({ sku, productId, text }, ctx) => {
      if (!wasSeen(ctx, "content-id", `${sku}=${productId}`)) return { error: "Call get_product for this SKU first and copy its id exactly." };
      if (/[*#<>]/.test(text)) return { error: "Plain text only: no Markdown and no HTML." };
      return addTask(api, {
        kind: "ProductText", title: `Nueva descripción para ${sku}`, body: "Texto propuesto (revísalo antes de aplicarlo).",
        agent: "content", productId, proposedText: text, dedupKey: `content:${sku}:${today()}`,
      });
    },
  });
  return agent({
    name: "content",
    instructions: [
      "You write product descriptions for a Swedish home-goods shop. Call weak_descriptions, then for up to 5 of them: get_product, then propose_text.",
      "A description: 2-4 sentences in Spanish, concrete and honest. Use only facts from get_product (name, category, brand, material or colour in the name). Never invent sizes, materials, certifications or awards.",
      "Then answer with the list of products you wrote for.",
      PLAIN,
    ].join("\n"),
    tools: [weak, getProduct, proposeText],
    finishWith: { tool: "weak_descriptions", reminder: "Call weak_descriptions first." },
    model,
  });
}

// ------------------------------------------------------------------ reviews

function reviews(api: ShopApi, model: RouterConfig): AgentDef {
  const recent = tool({
    name: "recent_reviews",
    description: "Reviews with a comment from the last 14 days, the worst first: order number, rating (1-5), comment.",
    input: z.object({}),
    effect: "read",
    run: async (_, ctx) => {
      const list = await api("/api/assistants/insights/reviews?days=14");
      if (Array.isArray(list)) remember(ctx, "reviews", list.map((r: any) => String(r.orderNumber)));
      return list;
    },
  });
  const proposeReply = tool({
    name: "propose_reply",
    description: "Proposes a reply to one review from recent_reviews. A person reviews it before anything is sent.",
    input: z.object({ orderNumber: z.number().int(), rating: z.number().int().min(1).max(5), reply: z.string().min(30).max(800) }),
    effect: "idempotent",
    policy: { maxPerRun: 8 },
    run: ({ orderNumber, rating, reply }, ctx) => {
      if (!wasSeen(ctx, "reviews", String(orderNumber))) return { error: "That order is not in recent_reviews. Only reply to reviews it returned." };
      return addTask(api, {
        kind: "ReviewReply", title: `Respuesta a la reseña del pedido ${orderNumber} (${rating}/5)`, body: reply,
        agent: "reviews", orderNumber, dedupKey: `review:${orderNumber}`,
      });
    },
  });
  return agent({
    name: "reviews",
    instructions: [
      "You help an online shop answer its reviews. Call recent_reviews and propose a reply for every review of 3 stars or less, and for good ones that ask something (at most 8).",
      "A reply: in the language of the review, warm, specific to what the customer wrote, 2-4 sentences. Apologise when something went wrong and invite them to write to hej@tiendaza.se. Never promise refunds, discounts or gifts.",
      "Then answer with how many replies you proposed.",
      PLAIN,
    ].join("\n"),
    tools: [recent, proposeReply],
    finishWith: { tool: "recent_reviews", reminder: "Call recent_reviews first." },
    model,
  });
}

// ------------------------------------------------------------------ risk

function risk(api: ShopApi, model: RouterConfig): AgentDef {
  const risky = tool({
    name: "risky_orders",
    description: "Paid orders not shipped yet that match the shop's risk rules, each with the reasons (rules computed by the shop).",
    input: z.object({}),
    effect: "read",
    run: async (_, ctx) => {
      const list = await api("/api/assistants/insights/risky-orders?days=3");
      if (Array.isArray(list)) remember(ctx, "risk", list.map((o: any) => String(o.number)));
      return list;
    },
  });
  const flag = tool({
    name: "flag_order",
    description: "Puts one order from risky_orders in the inbox for a person to check before shipping. It does not stop or cancel anything.",
    input: z.object({ orderNumber: z.number().int(), explanation: z.string().min(10).max(600).describe("The reasons, explained for the staff") }),
    effect: "idempotent",
    policy: { maxPerRun: 10 },
    run: ({ orderNumber, explanation }, ctx) => {
      if (!wasSeen(ctx, "risk", String(orderNumber))) return { error: "That order is not in risky_orders. Only flag orders it returned." };
      return addTask(api, { kind: "Risk", title: `Revisar el pedido ${orderNumber} antes de enviarlo`, body: explanation, agent: "risk", orderNumber, dedupKey: `risk:${orderNumber}` });
    },
  });
  return agent({
    name: "risk",
    instructions: [
      "You help an online shop spot orders worth a second look before shipping. Call risky_orders. Flag the ones with two or more reasons, or a very high total (at most 10), explaining the reasons in plain words.",
      "Never accuse a customer: say what to check (address, contact the customer, payment). The reasons come from the shop's rules: do not add reasons of your own.",
      "Then answer with how many you flagged and why, in a few lines.",
      PLAIN,
    ].join("\n"),
    tools: [risky, flag],
    finishWith: { tool: "risky_orders", reminder: "Call risky_orders first." },
    model,
  });
}

// ------------------------------------------------------------------ catalog

function catalog(api: ShopApi, model: RouterConfig): AgentDef {
  const issues = tool({
    name: "catalog_issues",
    description: "Problems in the catalogue found by the shop's checks: missing descriptions, out of stock but visible, duplicated names.",
    input: z.object({}),
    effect: "read",
    run: async (_, ctx) => {
      const list = await api("/api/assistants/insights/catalog-issues");
      if (Array.isArray(list)) remember(ctx, "catalog", list.map((i: any) => i.sku));
      return Array.isArray(list) ? { total: list.length, first: list.slice(0, 40) } : list;
    },
  });
  const report = tool({
    name: "report",
    description: "Saves the catalogue report in the inbox: a summary and the SKUs to fix first (from catalog_issues).",
    input: z.object({ summary: z.string().min(30).max(2000), skus: z.array(z.string().max(32)).min(1).max(20) }),
    effect: "idempotent",
    policy: { maxPerRun: 1, alone: true },
    run: ({ summary, skus }, ctx) => {
      const unknown = skus.filter((s) => !wasSeen(ctx, "catalog", s));
      if (unknown.length) return { error: `Not in catalog_issues: ${unknown.join(", ")}. Use only SKUs it returned.` };
      return addTask(api, {
        kind: "CatalogIssue", title: `Revisión del catálogo ${today()}`, agent: "catalog", dedupKey: `catalog:${today()}`,
        body: `${summary}\n\nPrimero: ${skus.join(", ")}`,
      });
    },
  });
  return agent({
    name: "catalog",
    instructions: [
      "You check an online shop's catalogue. Call catalog_issues, group the problems by type with their counts (copied from the data), and say what to fix first and why.",
      "Then call report with that summary and up to 20 SKUs to fix first, and answer with the same summary.",
      PLAIN,
    ].join("\n"),
    tools: [issues, report],
    finishWith: { tool: "report", reminder: "Call report with the summary and the SKUs before you finish." },
    model,
  });
}
