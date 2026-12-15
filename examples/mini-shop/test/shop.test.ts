import type { AddressInfo } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Kipora } from "@kipora/core";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { createApi, generateApiKey } from "@kipora/server";
import { createShopAgent } from "../shop-agent.ts";
import { createShopApi, openDatabase } from "../shop-api.ts";

// The real shop API on a real port; the model is scripted (no Ollama, no spend).
let server: ServerType;
let shopUrl = "";
const db = openDatabase();
beforeAll(async () => {
  server = await new Promise<ServerType>((resolve) => {
    const s = serve({ fetch: createShopApi(db).fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(s));
  });
  shopUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const admin = generateApiKey("team");
const post = (app: ReturnType<typeof createApi>, path: string, body: unknown) =>
  app.request(path, { method: "POST", headers: { authorization: `Bearer ${admin.key}`, "content-type": "application/json" }, body: JSON.stringify(body) });

describe("Ana's Shop", () => {
  it("the shop API never shows an order without its customer's email", async () => {
    expect((await fetch(`${shopUrl}/api/orders/1001?email=ana@example.com`)).status).toBe(200);
    expect((await fetch(`${shopUrl}/api/orders/1001?email=other@example.com`)).status).toBe(404);
  });

  it("the assistant looks up an order through the shop's API", async () => {
    const llm = mockProvider({ id: "m", script: [callTool("look_up_order", { orderId: "1002", email: "luis@example.com" }), say("Your order 1002 is with DHL.")] });
    const kipora = new Kipora({ providers: [llm], agents: [createShopAgent(shopUrl, router({ tiers: ["m/x"] }))] });
    const r = await kipora.run("shop", "Where is my order 1002? I am luis@example.com");
    expect(r.status).toBe("completed");
    const tool = (await kipora.events(r.id)).find((e) => e.type === "tool.completed")!;
    expect(String(tool.payload.content)).toContain("DHL-99887766"); // real data from the shop
  });

  it("a return waits for a person; once approved, it exists in the shop", async () => {
    const llm = mockProvider({
      id: "m",
      script: [callTool("request_return", { orderId: "1001", email: "ana@example.com", reason: "The mug arrived broken" }), say("Return opened: it will be picked up.")],
    });
    const kipora = new Kipora({ providers: [llm], agents: [createShopAgent(shopUrl, router({ tiers: ["m/x"] }))] });
    const app = createApi({ kipora, keys: [admin.entry] });

    const run = await (await post(app, "/runs", { agent: "shop", input: "I want to return order 1001, the mug arrived broken. ana@example.com" })).json();
    expect(run.status).toBe("paused");
    expect(await (await fetch(`${shopUrl}/api/returns`)).json()).toEqual([]); // nothing until approved

    const decided = await (await post(app, `/runs/${run.id}/approvals/${run.pause.stepKey}`, { approved: true, note: "ok" })).json();
    expect(decided).toMatchObject({ status: "completed", output: "Return opened: it will be picked up." });
    const returns = await (await fetch(`${shopUrl}/api/returns`)).json();
    expect(returns).toMatchObject([{ orderId: "1001", reason: "The mug arrived broken", status: "awaiting pickup" }]);
  });
});

describe("shop search", () => {
  it("finds products the way customers write: plural, case, several words", async () => {
    const names = async (q: string) => ((await (await fetch(`${shopUrl}/api/products?q=${encodeURIComponent(q)}`)).json()) as Array<{ name: string }>).map((p) => p.name);
    expect(await names("mugs")).toEqual(["Handmade ceramic mug"]);
    expect(await names("CERAMIC")).toEqual(["Handmade ceramic mug"]);
    expect(await names("do you sell backpacks or candles?")).toEqual(["Canvas backpack", "Lavender soy candle"]);
    expect(await names("")).toHaveLength(4);
  });
});
