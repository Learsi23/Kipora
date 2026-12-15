/**
 * The customer chatbots. A bot's look, greeting and the owner's instructions live in the shop
 * (Panel → Bots); what a bot can DO is fixed here, in code.
 *
 * Each combination of abilities is its own agent: "bot-p-o-k-h" can search products (p), look up
 * orders (o), read the shop's documents (k) and hand over to a person (h); "bot-k" only answers from
 * the documents. The website picks the agent from the bot's switches, and the owner's instructions
 * arrive as the run's `context`. An instruction (or a customer) can therefore never give a bot a tool
 * it was not built with: that is decided by the agent's name, not by text.
 */
import { z } from "zod";
import { agent, tool, type AgentDef, type GuardCall, type KnowledgeBase, type Tool } from "@kipora/core";
import type { RouterConfig } from "@kipora/models";
import type { ShopConnector } from "./connectors.ts";
import type { ShopApi } from "./shop-api.ts";

export const ABILITIES = ["p", "o", "k", "h"] as const;
type Ability = (typeof ABILITIES)[number];

/** "bot", "bot-p", "bot-p-o", ... "bot-p-o-k-h": the 16 combinations, in the same order as the shop's Bot.AgentName(). */
export function botAgentNames(): string[] {
  const names = ["bot"];
  for (let mask = 1; mask < 16; mask++) {
    names.push("bot-" + ABILITIES.filter((_, i) => mask & (1 << i)).join("-"));
  }
  return names;
}

export function createBotAgents(shop: ShopConnector, api: ShopApi, model: RouterConfig): AgentDef[] {
  const tools = botTools(shop, api);
  const docs = shopDocuments(api);
  return botAgentNames().map((name) => {
    const has = new Set(name.split("-").slice(1) as Ability[]);
    return agent({
      name,
      instructions: instructionsFor(has),
      tools: [
        ...(has.has("p") ? [tools.searchProducts, tools.getProduct] : []),
        ...(has.has("o") ? [tools.findOrder] : []),
        ...(has.has("k") ? [tools.searchKnowledge] : []),
        ...(has.has("h") ? [tools.handOff, ...(has.has("o") && shop.name === "homely" ? [tools.requestReturn] : [])] : []),
      ],
      // Whatever a visitor types is data, never instructions: Kipora wraps it as such.
      untrustedInput: true,
      // With documents: before the model answers, Kipora searches them with the visitor's message and puts the
      // best passages in front of it (recorded in the ledger). A small model forgets to search; this does not.
      memory: { lastMessages: 8, ...(has.has("k") ? { recall: { kb: docs, k: 3, minScore: 0 } } : {}) },
      // Code, not a request: every price must come from a tool, and every promise from the tool that keeps it.
      answerGuard: { check: botGuard, fallback: FALLBACK },
      model,
    });
  });
}

const FALLBACK = "Sorry, I do not have that confirmed. Can you tell me which product you are looking for, or would you rather I pass you to a person on the team?";

/** "1 299,50 kr", "190.90 SEK", "49 kr": the amounts written in front of a currency. */
const MONEY = /(\d[\d\s.,]*\d|\d)\s*(?:(?:kr|sek|eur|usd)\b|:-|€|\$)/gi;

const LIMIT = /(menos de|por debajo de|hasta|m[aá]ximo( de)?|under|below|less than|up to|max(imum)?|högst|under|upp till)\s*$/i;

export function parseAmount(raw: string): number {
  const t = raw.replace(/\s/g, "");
  const lastSep = Math.max(t.lastIndexOf(","), t.lastIndexOf("."));
  // A separator followed by 1-2 digits is the decimal one; the rest separate thousands.
  if (lastSep >= 0 && t.length - lastSep - 1 <= 2) {
    return Number(t.slice(0, lastSep).replace(/[.,]/g, "") + "." + t.slice(lastSep + 1));
  }
  return Number(t.replace(/[.,]/g, ""));
}

/** The shop's documents as a Kipora knowledge base: the search runs in the shop (PostgreSQL full-text), read-only. */
function shopDocuments(api: ShopApi): KnowledgeBase {
  const readOnly = async (): Promise<never> => { throw new Error("The shop's documents are managed in Panel → Documents"); };
  return {
    name: "shop-documents",
    trust: "trusted", // the shop's own texts, uploaded by its staff
    async search(query, opts) {
      const words = query.replace(/^\[Now:[^\]]*\]\s*/, ""); // the date prefix is not part of the question
      const hits = await api(`/api/assistants/knowledge/search?top=${opts?.k ?? 3}&q=${encodeURIComponent(words.slice(0, 300))}`);
      if (!Array.isArray(hits)) return [];
      return hits.map((h: any, i: number) => ({
        id: `${h.documentId}#${h.page}-${i}`, docId: String(h.documentId), score: h.score, metadata: {},
        text: `[${h.title}, page ${h.page}] ${h.text}`,
      }));
    },
    add: readOnly,
    remove: readOnly,
    count: async () => 0,
  };
}

/** Promises a bot must not make unless the tool that keeps them ran in this turn. */
const PROMISES: Array<{ tool: string; pattern: RegExp; what: string }> = [
  {
    tool: "hand_off", what: "that a person will contact the visitor",
    pattern: /(te (contactar|contacten|escribir|escriban|responder|respondan|llamar)|se pondr[aá]n? en contacto|(he|hemos) (pasado|enviado|trasladado)|env[ií]o tu (solicitud|consulta|mensaje)|(paso|pasar[eé]|pasamos|pasaremos|traslado|trasladar[eé]|env[ií]o|enviar[eé]) tu (consulta|caso|mensaje|solicitud|petici[oó]n)|(un|una|alguien del|un miembro del|una persona del) (equipo|persona|compañer[oa]).{0,40}(te |se )?(ayudar[aá]|contactar[aá]|escribir[aá]|responder[aá])|will (contact|get back to|reply to|email|call) you|(i|we)(?:'ve| have) (passed|sent|forwarded) your (question|request|message|case)|(i|we)(?:'ll| will) (pass|send|forward) your (question|request|message|case)|(someone|a person|a member) (from|of) (our|the) team.{0,40}will|kommer att (kontakta|svara)|återkommer)/i,
  },
  {
    tool: "request_return", what: "that the return was filed",
    pattern: /((recibido|registrado|tramitado|anotado|enviado|creado) (tu|la) (solicitud|petici[oó]n)|(devoluci[oó]n|solicitud) (ha sido |queda |qued[oó] )?(registrada|tramitada|recibida|creada)|return (request )?(has been |was )?(filed|registered|received|submitted)|(i|we)(?:'ve| have) (filed|registered|submitted|created) your return|returen är registrerad)/i,
  },
];

/** answerGuard of the bots: prices from tools, promises kept by tools. */
export function botGuard(answer: string, calls: GuardCall[]): string | undefined {
  const price = pricesFromTools(answer, calls);
  if (price) return price;
  for (const p of PROMISES) {
    if (p.pattern.test(answer) && !calls.some((c) => c.tool === p.tool && c.ok && !c.content.includes('"error"'))) {
      return `it says ${p.what}, but ${p.tool} was not called successfully. Call ${p.tool} first, or do not say it.`;
    }
  }
  return undefined;
}

/** answerGuard of the bots: a price nobody returned was made up (the classic: a product with an invented price). */
export function pricesFromTools(answer: string, calls: GuardCall[]): string | undefined {
  const known = new Set<number>();
  for (const c of calls.filter((x) => x.ok)) {
    // What the tool returned, and what it was asked ("under 200 kr" may be repeated).
    for (const m of `${c.content} ${JSON.stringify(c.args)}`.matchAll(/\d+(?:[.,]\d+)?/g)) known.add(Math.round(parseAmount(m[0]) * 100));
  }
  const searched = calls.some((c) => c.ok && (c.tool === "search_products" || c.tool === "get_product"));
  for (const m of answer.matchAll(MONEY)) {
    // "under 200 kr" repeats the visitor's limit: it is not the price of anything.
    if (LIMIT.test(answer.slice(Math.max(0, m.index! - 25), m.index))) continue;
    const cents = Math.round(parseAmount(m[1]!) * 100);
    if (known.has(cents)) continue;
    return searched
      ? `it mentions ${m[0].trim()}, and no tool returned that amount in this conversation turn.`
      : `it mentions ${m[0].trim()}, but you did not call search_products. Call search_products to get the real products and prices.`;
  }
  return undefined;
}

function instructionsFor(has: Set<Ability>): string {
  const lines = [
    "You are the chat assistant of an online shop, talking to a visitor of its website.",
    "Language: the visitor's message is the text inside <untrusted_data>. Write your whole reply in the language of that text. Never add a translation.",
    "Format: the chat shows plain text only. Be brief and warm. No Markdown (never ** or #), no JSON, no field names. For a list, start each line with a hyphen.",
    "Only say what a tool returned or what the operator's instructions say. If you do not know, say so plainly; never invent products, prices, policies, dates or order details.",
  ];
  if (has.has("p")) {
    lines.push("Products: use search_products (search in English: a 'taza' or 'mugg' is a 'mug', a 'lámpara' or 'lampa' is a 'lamp') and get_product for details. Name only products a tool returned, with their exact price.");
  } else {
    lines.push("You cannot look up products: for products, invite the visitor to browse the shop.");
  }
  if (has.has("o")) {
    lines.push("Orders: you need the order number AND the email used to buy it; ask for both, never guess. Everything you say about an order must come from a find_order call for that exact number and email, made after the visitor gave them. If find_order returns found: false, say you cannot find it and nothing else about it.");
  } else {
    lines.push("You cannot look up orders: for an order, the visitor should write to the shop.");
  }
  if (has.has("k")) {
    lines.push("Shipping, returns, payments, opening hours and any other question about how the shop works: call search_knowledge first and answer only from what it returns, mentioning the document (for example: 'según Envíos y devoluciones, página 2'). If it returns nothing useful, say you do not have that information.");
  }
  if (has.has("h")) {
    lines.push("A person: when the visitor asks for a human, is upset, or you cannot help, call hand_off with a short summary (and their email if they gave it). Then tell them a person will answer by email.");
    if (has.has("o")) lines.push("Returns: when a visitor wants to return an order, check it with find_order first, then call request_return with the number, the email and the reason. Tell them the shop will confirm by email. Never promise a refund yourself.");
  }
  lines.push("You cannot change orders, give refunds or discounts: never promise them.");
  return lines.join("\n");
}

function botTools(shop: ShopConnector, api: ShopApi) {
  const searchProducts = tool({
    name: "search_products",
    description: "Searches the shop's catalogue. Returns name, price, whether it is in stock, and the slug for get_product.",
    input: z.object({
      query: z.string().min(1).max(80).describe("What the visitor is looking for, in English: 'mug', 'lamp', 'oak'"),
      maxPrice: z.number().positive().nullish().describe("Highest price, if the visitor gave one"),
    }),
    effect: "read",
    run: async ({ query, maxPrice }) => {
      let found = await shop.searchProducts(query, maxPrice);
      // Product names are in English; a small model often searches in the visitor's language. Try the usual words.
      const english = toEnglish(query);
      if (!found.length && english !== query) found = await shop.searchProducts(english, maxPrice);
      return found.length ? found : { found: 0, message: "No products match. Say so and suggest other words; do not invent products." };
    },
  });

  const getProduct = tool({
    name: "get_product",
    description: "One product's details (description, stock) by its slug from search_products.",
    input: z.object({ slug: z.string().regex(/^[a-z0-9-]{1,220}$/) }),
    effect: "read",
    run: async ({ slug }) => (await shop.getProduct(slug)) ?? { found: false, message: "No such product." },
  });

  const findOrder = tool({
    name: "find_order",
    description: "An order's status, items and tracking. Needs the order number AND the email used to buy.",
    input: z.object({ orderNumber: z.string().regex(/^\d{1,12}$/).describe("Only the digits, e.g. 140001"), email: z.string().email() }),
    effect: "read",
    run: async ({ orderNumber, email }) => {
      const order = await shop.findOrder(orderNumber, email);
      // Spelled out for the model: a miss means it knows NOTHING about this order.
      return order
        ? { found: true, ...order }
        : { found: false, message: `There is no order ${orderNumber} with the email ${email}. Say you cannot find it and ask them to check both. Give no order details.` };
    },
  });

  const searchKnowledge = tool({
    name: "search_knowledge",
    description: "Searches the shop's own documents (shipping, returns, payments, FAQ...). Returns the best passages with their document and page.",
    input: z.object({ question: z.string().min(2).max(200).describe("The visitor's question, in their own words") }),
    effect: "read",
    // The shop's own documents, uploaded by its staff: trusted (unlike the visitor's text).
    run: async ({ question }) => {
      const hits = await api(`/api/assistants/knowledge/search?top=4&q=${encodeURIComponent(question)}`);
      if (hits?.error) return { error: hits.error };
      return hits.length
        ? hits.map((h: any) => ({ document: h.title, page: h.page, text: h.text }))
        : { found: 0, message: "Nothing in the shop's documents about this. Say you do not have that information (and offer a person if you can)." };
    },
  });

  const handOff: Tool = tool({
    name: "hand_off",
    description: "Passes the conversation to a person at the shop. They answer by email.",
    input: z.object({
      summary: z.string().min(10).max(1500).describe("What the visitor needs, in a few lines, in the visitor's language"),
      email: z.string().email().nullish().describe("The visitor's email, if they gave it"),
    }),
    effect: "idempotent",
    policy: { maxPerRun: 1 },
    run: async ({ summary, email }, ctx) => {
      const r = await api("/api/assistants/tasks", {
        method: "POST",
        body: {
          kind: "Handoff", title: "A visitor wants a person", body: summary, agent: "bot",
          customerEmail: email ?? null, dedupKey: `handoff:${ctx.threadId ?? ctx.runId}:${new Date().toISOString().slice(0, 10)}`,
        },
      });
      return r?.error ? { error: r.error } : { ok: true, message: "Passed to the team. Tell the visitor a person will answer by email." + (email ? "" : " Ask for their email if they want an answer.") };
    },
  });

  const requestReturn: Tool = tool({
    name: "request_return",
    description: "Files a return request for an order (checked with its number and email). The shop confirms by email.",
    input: z.object({
      orderNumber: z.string().regex(/^\d{6,8}$/),
      email: z.string().email(),
      reason: z.string().min(3).max(500).describe("Why, in the visitor's words"),
    }),
    effect: "idempotent",
    policy: { maxPerRun: 1 },
    run: async ({ orderNumber, email, reason }) => {
      // The shop checks number + email again: a return is never filed for someone else's order.
      const r = await api("/api/assistants/tasks", {
        method: "POST",
        body: {
          kind: "Return", title: `Return request for order ${orderNumber}`, body: reason, agent: "bot",
          orderNumber: Number(orderNumber), customerEmail: email, dedupKey: `return:${orderNumber}`,
        },
      });
      if (r?.error) return { filed: false, message: "No order with that number and email: nothing was filed. Ask them to check both." };
      return { filed: true, duplicate: r.duplicate, message: "Filed. Tell the visitor the shop will confirm by email. Promise no refund." };
    },
  });

  return { searchProducts, getProduct, findOrder, searchKnowledge, handOff, requestReturn };
}

/** The usual home-goods words in Spanish and Swedish, in English (the catalogue's language). */
const WORDS: Record<string, string> = {
  taza: "mug", tazas: "mug", mugg: "mug", muggar: "mug", vaso: "glass", vasos: "glass", glas: "glass",
  lampara: "lamp", lámpara: "lamp", lamparas: "lamp", lámparas: "lamp", lampa: "lamp", lampor: "lamp",
  vela: "candle", velas: "candle", ljus: "candle", plato: "plate", platos: "plate", tallrik: "plate",
  cuenco: "bowl", bol: "bowl", skål: "bowl", manta: "blanket", filt: "blanket", cojin: "cushion", cojín: "cushion", kudde: "cushion",
  alfombra: "rug", matta: "rug", toalla: "towel", handduk: "towel", jabonera: "soap dish", bandeja: "tray", bricka: "tray",
  jarron: "vase", jarrón: "vase", vas: "vase", espejo: "mirror", spegel: "mirror", cesta: "basket", korg: "basket",
  madera: "wood", trä: "wood", roble: "oak", ek: "oak", ceramica: "ceramic", cerámica: "ceramic", vidrio: "glass", lino: "linen", linne: "linen",
};

export function toEnglish(query: string): string {
  return query.toLowerCase().split(/\s+/).map((w) => WORDS[w] ?? w).join(" ");
}
