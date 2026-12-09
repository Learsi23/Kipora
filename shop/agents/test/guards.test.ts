import { describe, expect, it } from "vitest";
import { botGuard, parseAmount, pricesFromTools } from "../bots.ts";
import { unknownNumber } from "../staff.ts";

const call = (tool: string, content: unknown, args: unknown = {}) => ({ tool, args, ok: true, content: JSON.stringify(content) });
const mugs = call("search_products", [{ name: "Alpine Ash Camping Mug", price: 190.9 }], { query: "mug", maxPrice: 200 });

describe("parseAmount", () => {
  it("reads Swedish, Spanish and English ways of writing money", () => {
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
    expect(pricesFromTools("- Taza de flores, 199 kr", [mugs])).toMatch(/199 kr/);
  });

  it("a limit the visitor gave is not a price", () => {
    expect(pricesFromTools("Busco tazas de menos de 300 kr para ti.", [])).toBeUndefined();
  });

  it("without a product search, the reason tells the model which tool to call", () => {
    expect(pricesFromTools('- Taza "Alegre" por 159 kr', [call("search_knowledge", [])])).toMatch(/call search_products/i);
  });

  it("recalled passages count as known", () => {
    expect(pricesFromTools("El envío cuesta 49 kr.", [call("recall:shop-documents", "El envío cuesta 49 kr.")])).toBeUndefined();
  });
});

describe("bot guard: promises", () => {
  it('"a person will contact you" needs a successful hand_off', () => {
    expect(botGuard("Un miembro de nuestro equipo se pondrá en contacto contigo.", [])).toMatch(/hand_off/);
    expect(botGuard("Vale, pasaré tu consulta al equipo.", [])).toMatch(/hand_off/);
    expect(botGuard("Un miembro del equipo se pondrá en contacto contigo.", [call("hand_off", { ok: true })])).toBeUndefined();
  });

  it('"your return is registered" needs request_return', () => {
    expect(botGuard("He registrado tu solicitud de devolución.", [])).toMatch(/request_return/);
    expect(botGuard("He registrado tu solicitud de devolución.", [call("request_return", { ok: true })])).toBeUndefined();
  });

  it("a failed hand_off does not count", () => {
    expect(botGuard("Te contactaremos por email.", [call("hand_off", { error: "down" })])).toMatch(/hand_off/);
  });
});

describe("briefing guard: figures", () => {
  const known = ["210355.60", "317", "365", "572", "4.21", "30"];
  it("accepts the shop's figures, rounded or with separators, and ignores dates", () => {
    expect(unknownNumber("Hoy: 317 pedidos, 210 355,60 kr.", known)).toBeUndefined();
    expect(unknownNumber("Ingresos 210.356 kr, valoración 4,21.", known)).toBeUndefined();
    expect(unknownNumber("Resumen 2026-12-08 a las 08:30: 365 por enviar.", known)).toBeUndefined();
  });

  it("rejects a figure no tool gave", () => {
    expect(unknownNumber("Venta de hoy: 43 unidades.", known)).toBe("43");
  });
});
