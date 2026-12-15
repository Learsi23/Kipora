import { describe, expect, it } from "vitest";
import { botGuard, parseAmount, pricesFromTools } from "../bots.ts";
import { unknownNumber } from "../staff.ts";

const call = (tool: string, content: unknown, args: unknown = {}) => ({ tool, args, ok: true, content: JSON.stringify(content) });
const mugs = call("search_products", [{ name: "Alpine Ash Camping Mug", price: 190.9 }], { query: "mug", maxPrice: 200 });

describe("parseAmount", () => {
  it("reads the Swedish and English ways of writing money", () => {
    expect(parseAmount("1 299,50")).toBe(1299.5);
    expect(parseAmount("1.299")).toBe(1299);
    expect(parseAmount("190.90")).toBe(190.9);
    expect(parseAmount("190,90")).toBe(190.9);
  });
});

describe("bot guard: prices", () => {
  it("accepts a price a tool returned, however it is written", () => {
    expect(pricesFromTools("- Alpine Ash Camping Mug, 190,90 kr", [mugs])).toBeUndefined();
    expect(pricesFromTools("Alpine Ash Camping Mug: 190.90 SEK", [mugs])).toBeUndefined();
  });

  it("rejects a price nobody returned", () => {
    expect(pricesFromTools("- Flower mug, 199 kr", [mugs])).toMatch(/199 kr/);
  });

  it("a limit the visitor gave is not a price", () => {
    expect(pricesFromTools("I am looking for mugs under 300 kr for you.", [])).toBeUndefined();
  });

  it("without a product search, the reason tells the model which tool to call", () => {
    expect(pricesFromTools('- "Happy" mug for 159 kr', [call("search_knowledge", [])])).toMatch(/call search_products/i);
  });

  it("recalled passages count as known", () => {
    expect(pricesFromTools("Shipping costs 49 kr.", [call("recall:shop-documents", "Shipping costs 49 kr.")])).toBeUndefined();
  });
});

describe("bot guard: promises", () => {
  it('"a person will contact you" needs a successful hand_off', () => {
    expect(botGuard("Someone from our team will contact you soon.", [])).toMatch(/hand_off/);
    expect(botGuard("OK, I have passed your question to the team.", [])).toMatch(/hand_off/);
    expect(botGuard("Someone from our team will contact you soon.", [call("hand_off", { ok: true })])).toBeUndefined();
  });

  it('"your return is registered" needs request_return', () => {
    expect(botGuard("I have registered your return.", [])).toMatch(/request_return/);
    expect(botGuard("Your return request has been registered.", [call("request_return", { ok: true })])).toBeUndefined();
  });

  it("a failed hand_off does not count", () => {
    expect(botGuard("We will email you.", [call("hand_off", { error: "down" })])).toMatch(/hand_off/);
  });

  // The shop's customers also write in Spanish and Swedish (language-support data in bots.ts): these answers are not English on purpose.
  it("recognises the same promises in Spanish and Swedish", () => {
    expect(botGuard("Un miembro del equipo se pondrá en contacto contigo.", [])).toMatch(/hand_off/);
    expect(botGuard("He registrado tu solicitud de devolución.", [])).toMatch(/request_return/);
    expect(botGuard("Vi återkommer till dig i morgon.", [])).toMatch(/hand_off/);
  });
});

describe("briefing guard: figures", () => {
  const known = ["210355.60", "317", "365", "572", "4.21", "30"];
  it("accepts the shop's figures, rounded or with separators, and ignores dates", () => {
    expect(unknownNumber("Today: 317 orders, 210 355,60 kr.", known)).toBeUndefined();
    expect(unknownNumber("Revenue 210,356 kr, rating 4.21.", known)).toBeUndefined();
    expect(unknownNumber("Briefing 2026-12-08 at 08:30: 365 to ship.", known)).toBeUndefined();
  });

  it("rejects a figure no tool gave", () => {
    expect(unknownNumber("Sales today: 43 units.", known)).toBe("43");
  });
});
