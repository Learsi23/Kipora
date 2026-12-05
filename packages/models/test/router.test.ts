import { describe, expect, it } from "vitest";
import { ModelRouter, mockProvider, openaiCompatible, router, say } from "../src/index.ts";

describe("ModelRouter", () => {
  const local = openaiCompatible({ id: "local", baseURL: "http://localhost:11434/v1" });
  const cloud = mockProvider({ id: "cloud", script: [], pricing: { default: { input: 1, output: 5 } } });

  it("detecta automáticamente que localhost es local y le pone precio 0", () => {
    expect(local.local).toBe(true);
    expect(openaiCompatible({ id: "o", baseURL: "https://api.openai.com/v1" }).local).toBe(false);
  });

  it("ordena los candidatos: niveles y luego fallback", () => {
    const r = new ModelRouter([local, cloud]);
    const cfg = router({ tiers: ["local/qwen2.5:14b", "cloud/medio"], fallback: ["cloud/grande"] });
    expect(r.candidates(cfg).map((c) => c.ref)).toEqual(["local/qwen2.5:14b", "cloud/medio", "cloud/grande"]);
  });

  it("local-only descarta los modelos de la nube", () => {
    const r = new ModelRouter([local, cloud]);
    const cfg = router({ tiers: ["local/qwen2.5:14b", "cloud/medio"] });
    expect(r.candidates(cfg, "local-only").map((c) => c.ref)).toEqual(["local/qwen2.5:14b"]);
    expect(() => r.candidates(router({ tiers: ["cloud/medio"] }), "local-only")).toThrow(/local-only/);
  });

  it("calcula el costo con el precio por millón de tokens", () => {
    const r = new ModelRouter([local, cloud]);
    const c = r.parse("cloud/medio");
    expect(r.cost(c, { inputTokens: 1_000_000, outputTokens: 200_000 })).toBeCloseTo(1 + 1);
    expect(r.cost(r.parse("local/x"), { inputTokens: 5000, outputTokens: 5000 })).toBe(0);
  });

  it("convierte un timeout en CallError con motivo 'timeout'", async () => {
    const slow = mockProvider({ id: "slow", script: [{ throw: "timeout" }] });
    const r = new ModelRouter([slow]);
    await expect(r.call(r.parse("slow/m"), { messages: [] }, 50)).rejects.toMatchObject({ reason: "timeout" });
  });

  it("convierte un proveedor caído en CallError con motivo 'error'", async () => {
    const down = mockProvider({ id: "down", script: [{ throw: "down" }, say("ok")] });
    const r = new ModelRouter([down]);
    await expect(r.call(r.parse("down/m"), { messages: [] })).rejects.toMatchObject({ reason: "error" });
    expect((await r.call(r.parse("down/m"), { messages: [] })).response.text).toBe("ok");
  });

  it("rechaza referencias mal escritas o proveedores desconocidos", () => {
    const r = new ModelRouter([local]);
    expect(() => r.parse("sin-barra")).toThrow(/proveedor\/modelo/);
    expect(() => r.parse("otro/modelo")).toThrow(/No hay ningún proveedor/);
  });
});
