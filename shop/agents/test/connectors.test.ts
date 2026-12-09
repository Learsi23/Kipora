import { describe, expect, it } from "vitest";
import { connectorFromEnv, shopify, tiendaza, woocommerce } from "../connectors.ts";

// No real shop is called: fetch is a fake that records what was asked and answers like the real API would.
function fakeFetch(answer: (url: string, init: RequestInit) => { status?: number; body: unknown }) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const doFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const { status = 200, body } = answer(url, init);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { doFetch, calls };
}

describe("Tiendaza connector", () => {
  it("searches as a customer (no key) and maps the catalogue", async () => {
    const asked: Array<[string, unknown]> = [];
    const api = async (path: string, init?: unknown) => {
      asked.push([path, init]);
      return { items: [{ name: "Mug", slug: "mug", price: 99, inStock: true }] };
    };
    const shop = tiendaza(api);
    expect(await shop.searchProducts("mug", 200)).toEqual([{ name: "Mug", slug: "mug", price: 99, currency: "SEK", inStock: true }]);
    expect(asked[0]![0]).toContain("maxPrice=200");
    expect(asked[0]![1]).toMatchObject({ asCustomer: true });
  });

  it("never looks up a malformed order number", async () => {
    const shop = tiendaza(async () => {
      throw new Error("should not be called");
    });
    expect(await shop.findOrder("12; drop", "a@b.c")).toBeNull();
  });
});

describe("WooCommerce connector", () => {
  const order = { id: 7, number: "1007", status: "processing", date_created: "2026-12-01", total: "250.00", currency: "EUR", billing: { email: "Ana@Example.com" }, line_items: [{ name: "Lamp", quantity: 1 }] };

  it("refuses plain http: the keys travel in every request", () => {
    expect(() => woocommerce({ url: "http://shop.example", key: "ck", secret: "cs" })).toThrow(/https/);
  });

  it("sends Basic auth and maps products", async () => {
    const { doFetch, calls } = fakeFetch(() => ({ body: [{ name: "Lamp", slug: "lamp", price: "240", stock_status: "instock" }] }));
    const shop = woocommerce({ url: "https://shop.example/", key: "ck_1", secret: "cs_1" }, doFetch);
    expect(await shop.searchProducts("lamp", 300)).toEqual([{ name: "Lamp", slug: "lamp", price: 240, currency: "", inStock: true }]);
    expect(calls[0]!.url).toBe("https://shop.example/wp-json/wc/v3/products?per_page=8&status=publish&stock_status=instock&search=lamp&max_price=300");
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe("Basic " + Buffer.from("ck_1:cs_1").toString("base64"));
  });

  it("gives an order only with the email it was bought with (case does not matter)", async () => {
    const { doFetch } = fakeFetch(() => ({ body: order }));
    const shop = woocommerce({ url: "https://shop.example", key: "ck", secret: "cs" }, doFetch);
    expect(await shop.findOrder("7", "ana@example.com")).toMatchObject({ number: "1007", total: 250, items: [{ name: "Lamp", quantity: 1 }] });
    expect(await shop.findOrder("7", "someone@else.com")).toBeNull();
  });

  it("a missing order is null, not an error", async () => {
    const { doFetch } = fakeFetch(() => ({ status: 404, body: { code: "not_found" } }));
    const shop = woocommerce({ url: "https://shop.example", key: "ck", secret: "cs" }, doFetch);
    expect(await shop.findOrder("8", "ana@example.com")).toBeNull();
  });
});

describe("Shopify connector", () => {
  const product = { title: "Candle", handle: "candle", totalInventory: 3, description: "Soy wax", priceRangeV2: { minVariantPrice: { amount: "129.0", currencyCode: "SEK" } } };

  it("checks the store name", () => {
    expect(() => shopify({ store: "evil.com/x", token: "t" })).toThrow(/myshopify/);
  });

  it("cleans the search text before it goes into Shopify's query syntax", async () => {
    const { doFetch, calls } = fakeFetch(() => ({ body: { data: { products: { nodes: [product] } } } }));
    const shop = shopify({ store: "demo.myshopify.com", token: "shpat_x" }, doFetch);
    const found = await shop.searchProducts('candle" OR status:draft', 200);
    expect(found).toEqual([{ name: "Candle", slug: "candle", price: 129, currency: "SEK", inStock: true }]);
    const sent = JSON.parse(String(calls[0]!.init.body));
    expect(sent.variables.q).toBe("status:active title:*candle* title:*OR* title:*status* title:*draft*");
    expect((calls[0]!.init.headers as Record<string, string>)["X-Shopify-Access-Token"]).toBe("shpat_x");
  });

  it("filters by price on our side and gives an order only with the right email", async () => {
    const order = { name: "#1001", email: "ana@example.com", createdAt: "2026-12-01", displayFinancialStatus: "PAID", displayFulfillmentStatus: "UNFULFILLED", totalPriceSet: { shopMoney: { amount: "99.0", currencyCode: "SEK" } }, lineItems: { nodes: [{ name: "Candle", quantity: 1 }] }, fulfillments: [] };
    const { doFetch } = fakeFetch((_url, init) => ({
      body: { data: String(init.body).includes("orders") ? { orders: { nodes: [order] } } : { products: { nodes: [product] } } },
    }));
    const shop = shopify({ store: "demo.myshopify.com", token: "t" }, doFetch);
    expect(await shop.searchProducts("candle", 100)).toEqual([]);
    expect(await shop.findOrder("1001", "ANA@example.com")).toMatchObject({ number: "1001", status: "PAID / UNFULFILLED", total: 99 });
    expect(await shop.findOrder("1001", "other@example.com")).toBeNull();
  });

  it("GraphQL errors are errors, not empty results", async () => {
    const { doFetch } = fakeFetch(() => ({ body: { errors: [{ message: "Access denied" }] } }));
    const shop = shopify({ store: "demo.myshopify.com", token: "t" }, doFetch);
    await expect(shop.searchProducts("x")).rejects.toThrow(/Access denied/);
  });
});

describe("connectorFromEnv", () => {
  it("chooses by SHOP_CONNECTOR and says which setting is missing", () => {
    const api = async () => ({});
    expect(connectorFromEnv({}, api).name).toBe("tiendaza");
    expect(() => connectorFromEnv({ SHOP_CONNECTOR: "woocommerce", WOO_URL: "https://x.example" }, api)).toThrow(/WOO_KEY/);
    expect(() => connectorFromEnv({ SHOP_CONNECTOR: "magento" }, api)).toThrow(/Unknown/);
  });
});
