/**
 * Connectors: what a customer bot needs from a shop, whatever the shop runs on.
 *
 *   SHOP_CONNECTOR=tiendaza      (default) this repository's .NET API, through shop-api.ts
 *   SHOP_CONNECTOR=woocommerce   WOO_URL, WOO_KEY, WOO_SECRET (REST API v3, read-only keys are enough)
 *   SHOP_CONNECTOR=shopify       SHOPIFY_STORE (name.myshopify.com), SHOPIFY_TOKEN (Admin API, read_products + read_orders)
 *
 * Every connector answers the same three questions, and an order is only returned when the email matches:
 * a customer can never read someone else's order by guessing numbers.
 */
import type { ShopApi } from "./shop-api.ts";

export interface ProductSummary { name: string; slug: string; price: number; currency: string; inStock: boolean }
export interface ProductDetail extends ProductSummary { description: string; stock: number | null }
export interface OrderView {
  number: string;
  status: string;
  createdAt: string;
  total: number;
  currency: string;
  items: Array<{ name: string; quantity: number }>;
  tracking: string | null;
}

export interface ShopConnector {
  readonly name: string;
  searchProducts(query: string, maxPrice?: number | null): Promise<ProductSummary[]>;
  getProduct(slug: string): Promise<ProductDetail | null>;
  /** null when there is no such order OR the email does not match: the same answer, nothing to learn from it. */
  findOrder(number: string, email: string): Promise<OrderView | null>;
}

type Fetch = typeof fetch;

export function connectorFromEnv(env: Record<string, string | undefined>, api: ShopApi, doFetch: Fetch = fetch): ShopConnector {
  switch ((env.SHOP_CONNECTOR ?? "tiendaza").toLowerCase()) {
    case "tiendaza":
      return tiendaza(api);
    case "woocommerce":
      return woocommerce({ url: need(env, "WOO_URL"), key: need(env, "WOO_KEY"), secret: need(env, "WOO_SECRET") }, doFetch);
    case "shopify":
      return shopify({ store: need(env, "SHOPIFY_STORE"), token: need(env, "SHOPIFY_TOKEN"), version: env.SHOPIFY_API_VERSION }, doFetch);
    default:
      throw new Error(`Unknown SHOP_CONNECTOR "${env.SHOP_CONNECTOR}": use tiendaza, woocommerce or shopify`);
  }
}

function need(env: Record<string, string | undefined>, name: string): string {
  const v = env[name]?.trim();
  if (!v) throw new Error(`${name} is missing in agents/.env`);
  return v;
}

const sameEmail = (a: string | null | undefined, b: string) => !!a && a.trim().toLowerCase() === b.trim().toLowerCase();

// ------------------------------------------------------------------ Tiendaza

export function tiendaza(api: ShopApi): ShopConnector {
  return {
    name: "tiendaza",
    async searchProducts(query, maxPrice) {
      const page = await api(`/api/catalog/products?pageSize=8&inStock=true&search=${encodeURIComponent(query)}` +
        (maxPrice ? `&maxPrice=${maxPrice}` : ""), { asCustomer: true });
      return (page?.items ?? []).map((p: any) => ({ name: p.name, slug: p.slug, price: p.price, currency: "SEK", inStock: p.inStock ?? (p.stock ?? 0) > 0 }));
    },
    async getProduct(slug) {
      const p = await api(`/api/catalog/products/${encodeURIComponent(slug)}`, { asCustomer: true });
      if (!p || p.error) return null;
      return { name: p.name, slug: p.slug, price: p.price, currency: "SEK", inStock: p.stock > 0, stock: p.stock ?? null, description: p.description ?? "" };
    },
    async findOrder(number, email) {
      if (!/^\d{6,8}$/.test(number)) return null;
      const o = await api(`/api/orders/lookup?number=${number}&email=${encodeURIComponent(email)}`, { asCustomer: true });
      if (!o || o.error) return null;
      return {
        number: String(o.number), status: o.status, createdAt: o.createdAt, total: o.total, currency: "SEK",
        items: (o.lines ?? []).map((l: any) => ({ name: l.name, quantity: l.quantity })), tracking: o.trackingNumber ?? null,
      };
    },
  };
}

// ------------------------------------------------------------------ WooCommerce (REST API v3)

export function woocommerce(o: { url: string; key: string; secret: string }, doFetch: Fetch = fetch): ShopConnector {
  const base = o.url.replace(/\/+$/, "");
  if (!base.startsWith("https://")) throw new Error("WOO_URL must be https:// (the keys travel in every request)");
  const auth = "Basic " + Buffer.from(`${o.key}:${o.secret}`).toString("base64");
  const get = async (path: string) => {
    const res = await doFetch(`${base}/wp-json/wc/v3${path}`, { headers: { Authorization: auth, Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`WooCommerce answered ${res.status}`);
    return res.json() as Promise<any>;
  };
  const summary = (p: any): ProductSummary => ({
    name: p.name, slug: p.slug, price: Number(p.price), currency: "", inStock: p.stock_status === "instock",
  });
  return {
    name: "woocommerce",
    async searchProducts(query, maxPrice) {
      const list = (await get(`/products?per_page=8&status=publish&stock_status=instock&search=${encodeURIComponent(query)}` +
        (maxPrice ? `&max_price=${maxPrice}` : ""))) ?? [];
      return list.map(summary);
    },
    async getProduct(slug) {
      const [p] = (await get(`/products?slug=${encodeURIComponent(slug)}`)) ?? [];
      if (!p) return null;
      return { ...summary(p), stock: p.stock_quantity ?? null, description: strip(p.short_description || p.description || "") };
    },
    async findOrder(number, email) {
      if (!/^\d{1,12}$/.test(number)) return null;
      const order = await get(`/orders/${number}`);
      if (!order || !sameEmail(order.billing?.email, email)) return null;
      return {
        number: String(order.number ?? order.id), status: order.status, createdAt: order.date_created, total: Number(order.total),
        currency: order.currency, items: (order.line_items ?? []).map((l: any) => ({ name: l.name, quantity: l.quantity })), tracking: null,
      };
    },
  };
}

// ------------------------------------------------------------------ Shopify (Admin GraphQL API)

export function shopify(o: { store: string; token: string; version?: string }, doFetch: Fetch = fetch): ShopConnector {
  if (!/^[a-z0-9-]+\.myshopify\.com$/.test(o.store)) throw new Error("SHOPIFY_STORE must look like name.myshopify.com");
  const url = `https://${o.store}/admin/api/${o.version ?? "2025-10"}/graphql.json`;
  const gql = async (query: string, variables: Record<string, unknown>) => {
    const res = await doFetch(url, {
      method: "POST",
      headers: { "X-Shopify-Access-Token": o.token, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Shopify answered ${res.status}`);
    const body = (await res.json()) as any;
    if (body.errors) throw new Error(`Shopify: ${JSON.stringify(body.errors).slice(0, 200)}`);
    return body.data;
  };
  // The search text goes into Shopify's query syntax: only letters, digits and spaces, so it cannot change the query.
  const clean = (s: string) => s.replace(/[^\p{L}\p{N} ]/gu, " ").trim().slice(0, 80);
  const PRODUCT = "title handle totalInventory description priceRangeV2 { minVariantPrice { amount currencyCode } }";
  const toProduct = (p: any): ProductDetail => ({
    name: p.title, slug: p.handle, price: Number(p.priceRangeV2.minVariantPrice.amount), currency: p.priceRangeV2.minVariantPrice.currencyCode,
    inStock: (p.totalInventory ?? 0) > 0, stock: p.totalInventory ?? null, description: p.description ?? "",
  });
  return {
    name: "shopify",
    async searchProducts(query, maxPrice) {
      const q = `status:active ${clean(query).split(/\s+/).map((w) => `title:*${w}*`).join(" ")}`.trim();
      const data = await gql(`query($q: String!) { products(first: 8, query: $q) { nodes { ${PRODUCT} } } }`, { q });
      return data.products.nodes.map(toProduct)
        .filter((p: ProductDetail) => !maxPrice || p.price <= maxPrice)
        .map(({ description: _d, stock: _s, ...summary }: ProductDetail) => summary);
    },
    async getProduct(slug) {
      if (!/^[a-z0-9-]{1,220}$/.test(slug)) return null;
      const data = await gql(`query($q: String!) { products(first: 1, query: $q) { nodes { ${PRODUCT} } } }`, { q: `handle:${slug}` });
      const p = data.products.nodes[0];
      return p ? toProduct(p) : null;
    },
    async findOrder(number, email) {
      if (!/^\d{1,12}$/.test(number)) return null;
      const data = await gql(
        `query($q: String!) { orders(first: 1, query: $q) { nodes { name email createdAt displayFinancialStatus displayFulfillmentStatus
          totalPriceSet { shopMoney { amount currencyCode } } lineItems(first: 50) { nodes { name quantity } }
          fulfillments { trackingInfo { number } } } } }`,
        { q: `name:#${number}` });
      const order = data.orders.nodes[0];
      if (!order || !sameEmail(order.email, email)) return null;
      return {
        number, status: `${order.displayFinancialStatus} / ${order.displayFulfillmentStatus}`, createdAt: order.createdAt,
        total: Number(order.totalPriceSet.shopMoney.amount), currency: order.totalPriceSet.shopMoney.currencyCode,
        items: order.lineItems.nodes.map((l: any) => ({ name: l.name, quantity: l.quantity })),
        tracking: order.fulfillments?.[0]?.trackingInfo?.[0]?.number ?? null,
      };
    },
  };
}

function strip(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim().slice(0, 1500);
}
