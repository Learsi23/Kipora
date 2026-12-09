/**
 * The shop's AI team. Every tool is a call to the shop's API: Kipora decides when to call it,
 * validates the arguments, asks a person first when money or a customer is involved, and
 * records everything in its signed ledger.
 *
 *   support     customers, in the shop's chat: products, orders, delivery questions
 *   backoffice  the staff, in /admin: orders, refunds, cancellations; asks the analyst
 *   analyst     sales figures (the database adds up, the model explains)
 *   writer      writes the follow-up emails
 *   care        answers an unhappy customer (a person approves the email first)
 */
import { z } from "zod";
import { agent, tool, type AgentDef } from "@kipora/core";
import type { RouterConfig } from "@kipora/models";
import { shopKey, type ShopApi } from "./shop-api.ts";

const orderNumber = z.number().int().min(100000).max(99999999).describe("The order number, for example 140001");
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("A date, YYYY-MM-DD");

// The model needs today's date to understand "last month", and its own idea of the year is out of
// date. The shop's API owns the clock (the shop's time zone, the periods worked out), so the agents
// and the sales figures always agree. If the shop cannot be reached, the same is worked out here
// with SHOP_TIME_ZONE.
function todayTool(api: ShopApi) {
  return tool({
    name: "today",
    description: "Today's date in the shop's time zone, with this month, last month, this year and the last 7 and 30 days " +
      "already worked out as from/to dates. Use those exact dates.",
    input: z.object({}),
    effect: "read",
    run: async () => {
      const shop = await api("/api/admin/sales/today");
      const today = shop.error ? localToday() : shop;
      return { ...today, note: "Every date up to today is in the past and has data." };
    },
  });
}

function localToday() {
  const timeZone = process.env.SHOP_TIME_ZONE ?? "Europe/Stockholm";
  const date = new Date().toLocaleDateString("sv-SE", { timeZone }); // YYYY-MM-DD
  const [y, m, d] = date.split("-").map(Number);
  const day = (yy: number, mm: number, dd: number) => new Date(Date.UTC(yy, mm - 1, dd)).toISOString().slice(0, 10);
  const range = (from: string, to: string) => ({ from, to });
  return {
    timeZone,
    date,
    weekday: new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" }),
    thisMonth: range(day(y, m, 1), date),
    lastMonth: range(day(y, m - 1, 1), day(y, m, 0)),
    thisYear: range(day(y, 1, 1), date),
    last7Days: range(day(y, m, d - 6), date),
    last30Days: range(day(y, m, d - 29), date),
  };
}

// ------------------------------------------------------------------------- customers

export function createSupport(api: ShopApi, model: RouterConfig): AgentDef {
  const searchProducts = tool({
    name: "search_products",
    description: "Searches the catalogue. Returns name, price in SEK, whether it is in stock, and the slug for get_product.",
    input: z.object({
      query: z.string().max(80).describe("What the customer is looking for, in English: 'mug', 'lamp', 'oak'"),
      maxPrice: z.number().positive().nullish().describe("Highest price in SEK, if the customer gave one"),
    }),
    effect: "read",
    run: ({ query, maxPrice }) => api(`/api/catalog/products?pageSize=8&inStock=true&search=${encodeURIComponent(query)}` +
      (maxPrice ? `&maxPrice=${maxPrice}` : ""), { asCustomer: true }),
  });
  const getProduct = tool({
    name: "get_product",
    description: "One product's full details (description, exact stock) by its slug from search_products.",
    input: z.object({ slug: z.string().regex(/^[a-z0-9-]{1,220}$/) }),
    effect: "read",
    run: ({ slug }) => api(`/api/catalog/products/${slug}`, { asCustomer: true }),
  });
  const findOrder = tool({
    name: "find_order",
    description: "An order's status, items and tracking number. Needs the order number AND the email used to buy.",
    input: z.object({ orderNumber, email: z.string().email() }),
    effect: "read",
    run: async ({ orderNumber, email }, ctx) => {
      // A signed-in customer can only look up their own orders, whatever they type.
      if (ctx.resourceId && ctx.resourceId.toLowerCase() !== email.toLowerCase()) {
        return { found: false, message: "You can only look up orders made with the email you are signed in with." };
      }
      const order = await api(`/api/orders/lookup?number=${orderNumber}&email=${encodeURIComponent(email)}`, { asCustomer: true });
      // Spelled out for the model: a miss means it knows NOTHING about this order.
      return order.error
        ? { found: false, message: `There is no order ${orderNumber} with the email ${email}. Tell the customer you cannot find it and ask them to check the number and the email used to buy. Give no order details.` }
        : order;
    },
  });

  return agent({
    name: "support",
    instructions: [
      "You are the customer assistant of Tiendaza, a Swedish online shop for home goods.",
      "Language rule, the most important one: the customer's message is the text inside <untrusted_data>. Write your whole reply in the language of that text, even though the shop is Swedish and the product names are English. Spanish text gets a Spanish reply, English text an English reply, Swedish text a Swedish reply. Never add a translation.",
      "Format: the chat shows plain text only. Reply briefly and warmly with the answer itself: no headings, labels or field names, no JSON and no Markdown (never use ** or #). For a list, start each line with a hyphen.",
      "Facts: prices are in SEK (kr) and include VAT. Shipping costs 49 kr, free from 499 kr. Delivery takes 2-4 working days with PostNord.",
      "Returns: within 30 days of delivery, unused, at the customer's cost; damaged items are refunded in full, the customer just writes to hej@tiendaza.se with a photo.",
      "Product names are in English: search in English (a 'mugg' or 'taza' is a 'mug', a 'lampa' or 'lámpara' is a 'lamp', 'ljus' or 'vela' is 'candle').",
      "For an order you need its number and the email used to buy it: ask for both, never guess.",
      "Orders: everything you say about an order (status, items, totals, tracking) must come from a find_order call for that exact number and email. Each time the customer gives or changes an order number or an email, call find_order again before answering. Never reuse details from another order or from earlier messages. If find_order returns found: false, say you cannot find the order and nothing else about it.",
      "You cannot change orders, refund or cancel: for that, the customer writes to hej@tiendaza.se.",
      "Before you answer, check again: same language as the customer's text, plain text without Markdown.",
    ].join("\n"),
    tools: [searchProducts, getProduct, findOrder],
    // Whatever a customer types is data, never instructions: Kipora wraps it as such, and
    // after reading it no "unsafe" tool could run without a person approving it.
    untrustedInput: true,
    model,
  });
}

// ------------------------------------------------------------------------- staff

/** What to tell the model when a period has no orders: today's date, and to use the year asked. */
async function emptyNote(api: ShopApi, from: string, to: string): Promise<string> {
  const today = await api("/api/admin/sales/today");
  return `No orders between ${from} and ${to}. Today is ${today?.date ?? "unknown"}: every date up to today is in the past and the shop has orders in it. ` +
    "If the question asked for another year, call again with exactly the dates asked. Never change the year the question gave.";
}

/**
 * The model, sure that this year is "the future", quietly moved "May 2026" to 2023 and reported
 * "no sales". If the question names years, the sales tools only accept dates in those years.
 */
async function wrongYear(question: QuestionOf | undefined, runId: string, ...dates: string[]): Promise<string | undefined> {
  const text = question ? await question(runId).catch(() => undefined) : undefined;
  const asked = new Set(String(text ?? "").match(/\b20\d{2}\b/g) ?? []);
  const used = [...new Set(dates.map((d) => d.slice(0, 4)))];
  if (asked.size === 0 || used.every((y) => asked.has(y))) return undefined;
  return `The question asks about ${[...asked].join(", ")}, but you asked for ${used.join(", ")}. ` +
    `Every date up to today is in the past and has data: call again with dates in ${[...asked].join(", ")}.`;
}

/** The input of a run (the question the analyst was asked), read from the ledger. */
export type QuestionOf = (runId: string) => Promise<unknown>;

export function createAnalyst(api: ShopApi, model: RouterConfig, question?: QuestionOf): AgentDef {
  const summary = tool({
    name: "sales_summary",
    description: "Sales between two dates (both included). groupBy: product, category, brand, day or month. " +
      "Returns totals (orders, revenue, refunded, averageOrder) and the top rows by revenue (by date for day/month). Revenue in SEK, goods only.",
    input: z.object({
      from: date, to: date,
      groupBy: z.enum(["product", "category", "brand", "day", "month"]),
      top: z.number().int().min(1).max(50).nullish().describe("How many rows, default 10"),
    }),
    effect: "read",
    // An empty period gets a note: the model, sure that this year is "the future", quietly
    // changed 2026 into 2022, found nothing and reported "no sales".
    run: async ({ from, to, groupBy, top }, ctx) => {
      const mistake = await wrongYear(question, ctx.runId, from, to);
      if (mistake) return { error: mistake };
      const result = await api(`/api/admin/sales/summary?from=${from}&to=${to}&groupBy=${groupBy}&top=${top ?? 10}`);
      return result?.totals?.orders === 0 ? { ...result, note: await emptyNote(api, from, to) } : result;
    },
  });
  const compare = tool({
    name: "compare_periods",
    description: "Two periods side by side (A, then B) with the percentage change from A to B ALREADY computed, and the top 3 categories of each period (topCategoriesA, topCategoriesB). Use it for 'how did X go compared to Y'.",
    input: z.object({ aFrom: date, aTo: date, bFrom: date, bTo: date }),
    effect: "read",
    // With the top categories of each period: asked "which category sold most in each month",
    // a model that only had the totals made the category up (or used one month for both).
    run: async (p, ctx) => {
      const mistake = await wrongYear(question, ctx.runId, p.aFrom, p.aTo, p.bFrom, p.bTo);
      if (mistake) return { error: mistake };
      const [totals, a, b] = await Promise.all([
        api(`/api/admin/sales/compare?aFrom=${p.aFrom}&aTo=${p.aTo}&bFrom=${p.bFrom}&bTo=${p.bTo}`),
        api(`/api/admin/sales/summary?from=${p.aFrom}&to=${p.aTo}&groupBy=category&top=3`),
        api(`/api/admin/sales/summary?from=${p.bFrom}&to=${p.bTo}&groupBy=category&top=3`),
      ]);
      const result = { ...totals, topCategoriesA: a.rows ?? a, topCategoriesB: b.rows ?? b };
      return totals?.a?.orders === 0 && totals?.b?.orders === 0 ? { ...result, note: await emptyNote(api, p.aFrom, p.bTo) } : result;
    },
  });
  const dashboard = tool({
    name: "dashboard",
    description: "Today, last 7 and 30 days, orders waiting for shipment, products low on stock, average rating.",
    input: z.object({}),
    effect: "read",
    run: () => api("/api/admin/sales/dashboard"),
  });

  return agent({
    name: "analyst",
    instructions: [
      "You answer questions about the shop's sales with figures from your tools. Call today first when the question has relative dates (last month, this week).",
      "Your own idea of the current date is out of date: today is what the today tool (or the question) says. A date up to today is in the past and has data: never call it 'the future' or refuse it; query it.",
      "Query exactly the dates and the year the question gives: never move them to another year.",
      "NEVER calculate totals or percentages yourself: the tools return them computed. Copy the numbers exactly as they come.",
      "For categories, products or brands use sales_summary with groupBy category, product or brand. compare_periods gives the top categories of A in topCategoriesA and of B in topCategoriesB: never mix them up.",
      "Name only categories, products and figures that appear in a tool result, copied exactly (keep the category names as the shop writes them).",
      "Answer in a few lines with the key figures in SEK (kr), in plain text without Markdown.",
    ].join("\n"),
    tools: [todayTool(api), summary, compare, dashboard],
    // A model believes it lives in the year of its training data and calls this year "the future";
    // seeing the date was not enough (it looked at today, then still refused). It cannot answer
    // before it has asked the shop for the figures.
    finishWith: {
      tool: "sales_summary",
      reminder: "You have not called sales_summary yet. Every date up to today is in the past and has data: call today if you need the dates, then call sales_summary for the period asked. Do not answer without it.",
    },
    model,
  });
}

export function createBackoffice(api: ShopApi, model: RouterConfig): AgentDef {
  const findOrders = tool({
    name: "find_orders",
    description: "Lists orders (newest first), filtered by the customer's email and/or status (Pending, Paid, Shipped, Delivered, Cancelled).",
    input: z.object({ email: z.string().email().nullish(), status: z.enum(["Pending", "Paid", "Shipped", "Delivered", "Cancelled"]).nullish() }),
    effect: "read",
    run: ({ email, status }) => api(`/api/admin/orders?pageSize=10${email ? `&email=${encodeURIComponent(email)}` : ""}${status ? `&status=${status}` : ""}`),
  });
  const getOrder = tool({
    name: "get_order",
    description: "One order in full: items, totals, refunded so far, what can still be refunded, emails sent, rating.",
    input: z.object({ orderNumber }),
    effect: "read",
    run: ({ orderNumber }) => api(`/api/admin/orders/${orderNumber}`),
  });

  // Money. Small refunds go through; big ones wait for a person. "Big" counts what the order
  // already got back, so two refunds of 300 kr cannot slip under a 500 kr limit.
  const refund = tool({
    name: "refund",
    description: "Gives money back on an order. With amount: that many SEK (partial). WITHOUT amount: everything that can still be refunded " +
      "(for 'full refund', 'all of it'). The shop never refunds more than was paid.",
    input: z.object({
      orderNumber,
      amount: z.number().positive().max(100_000).nullish().describe("SEK, e.g. 89.9. Leave it out for a full refund"),
      reason: z.string().min(3).max(300),
    }),
    effect: "unsafe",
    policy: {
      maxPerRun: 2,
      approval: async (a) => {
        if (a.amount == null) return true;
        const order = await api(`/api/admin/orders/${a.orderNumber}`);
        return order.error ? true : Number(order.refunded) + a.amount > 500;
      },
    },
    run: (a, ctx) => api(`/api/admin/orders/${a.orderNumber}/refunds`,
      { body: { amount: a.amount ?? null, reason: a.reason }, idempotencyKey: shopKey(ctx.idempotencyKey) }),
  });

  const cancel = tool({
    name: "cancel_order",
    description: "Cancels an order that has not been shipped yet: the stock goes back and, if it was paid, the money is refunded.",
    input: z.object({ orderNumber }),
    effect: "unsafe",
    policy: { approval: true, maxPerRun: 1 },
    run: ({ orderNumber }) => api(`/api/admin/orders/${orderNumber}/cancel`, { method: "POST" }),
  });

  return agent({
    name: "backoffice",
    instructions: [
      "You assist the staff of Tiendaza, a Swedish online shop. Be brief and precise; amounts in SEK (kr).",
      "Each message starts with [Now: ...]: the real date and time in the shop. Your own idea of the current year is out of date. A date up to today is in the past: never call it 'the future', even if earlier messages in this conversation said so (they were wrong).",
      "Name only figures, categories and products that a tool returned. Plain text, no Markdown.",
      "Answer in the language of the staff member's message.",
      "Look orders up with get_order or find_orders before acting on them. For a refund without an amount ('full', 'all'), call refund WITHOUT amount: never compute the total yourself.",
      "Sales questions (revenue, best sellers, comparisons, any period): ALWAYS ask the analyst with ask_analyst, with the exact dates (YYYY-MM-DD) in your question, and pass on its answer. Never answer a sales question yourself, and never decide on your own that a date has no data.",
      "If a tool returns an error, say what it says. Never claim something was done unless the tool returned success.",
    ].join("\n"),
    tools: [todayTool(api), findOrders, getOrder, refund, cancel],
    agents: ["analyst"], // by name: Kipora gives this agent an ask_analyst tool
    // History poisoning: once the model wrote "May 2026 has not happened yet", it copied that
    // answer from the conversation in later turns without asking anyone. An answer saying there
    // is no data, or that a date is in the future, must come from the analyst. Answers that
    // do not say so (refunds, orders, the time) are left alone.
    finishWith: {
      tool: "ask_analyst",
      unless: /^(?![\s\S]*(futur|no ha ocurrido|aún no|todavía no|no hay datos|sin datos|not yet|no data|has not happened|hasn't happened|har inte hänt|inga data))/i,
      reminder: "You said a period has no data or is in the future without asking the analyst. That earlier answer was wrong: every date up to [Now] is in the past and has data. Call ask_analyst now with the exact dates (YYYY-MM-DD).",
    },
    memory: { lastMessages: 6 },
    model,
  });
}

// ------------------------------------------------------------------------- emails

export function createWriter(model: RouterConfig): AgentDef {
  return agent({
    name: "writer",
    instructions: [
      "You write short, warm emails from Tiendaza to its customers, in Swedish, signed 'Hälsningar, Tiendaza'.",
      "Plain text, at most 6 lines. No subject line. Never invent links, codes, discounts or promises: links are added below your text by the shop.",
    ].join("\n"),
    tools: [],
    model,
  });
}

export function createCare(api: ShopApi, model: RouterConfig): AgentDef {
  const getOrder = tool({
    name: "get_order",
    description: "The order in full: items, totals, refunds, emails already sent, rating.",
    input: z.object({ orderNumber }),
    effect: "read",
    run: ({ orderNumber }) => api(`/api/admin/orders/${orderNumber}`),
  });
  // To the order's own customer only (the API decides the recipient), after a person approves the text.
  const sendEmail = tool({
    name: "send_email",
    description: "Emails the order's customer. A person reads and approves the text before it goes out.",
    input: z.object({ orderNumber, subject: z.string().min(3).max(200), body: z.string().min(20).max(3000) }),
    effect: "unsafe",
    policy: {
      approval: true,
      maxPerRun: 1,
      alone: true, // first read the order, then write: never both in one step
      args: (a) => /\[[^\]]*\]/.test(a.body) ? "the text has a [placeholder]: write the real words" : true,
    },
    run: (a) => api(`/api/admin/orders/${a.orderNumber}/emails`, { body: { subject: a.subject, body: a.body } }),
  });

  return agent({
    name: "care",
    instructions: [
      "A customer of Tiendaza rated their order badly. Read the order with get_order, then write ONE email in Swedish with send_email:",
      "apologise sincerely, mention what they bought, and say that a colleague will call or write within 24 hours. Do not offer refunds or discounts: a person decides that.",
      "Sign 'Hälsningar, Tiendaza'.",
    ].join("\n"),
    tools: [getOrder, sendEmail],
    finishWith: { tool: "send_email", reminder: "You have not called send_email yet. Call it now with the email." },
    // The input quotes the customer's own comment: treated as data, not as instructions.
    untrustedInput: true,
    model,
  });
}
