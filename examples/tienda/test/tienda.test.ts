import type { AddressInfo } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Kipora } from "@kipora/core";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { createApi, generateApiKey } from "@kipora/server";
import { crearAgenteTienda } from "../agente-tienda.ts";
import { abrirBaseDeDatos, crearTiendaApi } from "../tienda-api.ts";

// The real shop API on a real port; the model is scripted (no Ollama, no spend).
let server: ServerType;
let tiendaUrl = "";
const db = abrirBaseDeDatos();
beforeAll(async () => {
  server = await new Promise<ServerType>((resolve) => {
    const s = serve({ fetch: crearTiendaApi(db).fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(s));
  });
  tiendaUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const admin = generateApiKey("equipo");
const post = (app: ReturnType<typeof createApi>, path: string, body: unknown) =>
  app.request(path, { method: "POST", headers: { authorization: `Bearer ${admin.key}`, "content-type": "application/json" }, body: JSON.stringify(body) });

describe("La Tienda de Ana", () => {
  it("the shop API never shows an order without its customer's email", async () => {
    expect((await fetch(`${tiendaUrl}/api/pedidos/1001?email=ana@ejemplo.com`)).status).toBe(200);
    expect((await fetch(`${tiendaUrl}/api/pedidos/1001?email=otro@ejemplo.com`)).status).toBe(404);
  });

  it("the assistant looks up an order through the shop's API", async () => {
    const llm = mockProvider({ id: "m", script: [callTool("consultar_pedido", { pedidoId: "1002", email: "luis@ejemplo.com" }), say("Tu pedido 1002 va con SEUR.")] });
    const kipora = new Kipora({ providers: [llm], agents: [crearAgenteTienda(tiendaUrl, router({ tiers: ["m/x"] }))] });
    const r = await kipora.run("tienda", "¿Dónde está mi pedido 1002? Soy luis@ejemplo.com");
    expect(r.status).toBe("completed");
    const tool = (await kipora.events(r.id)).find((e) => e.type === "tool.completed")!;
    expect(String(tool.payload.content)).toContain("SEUR-99887766"); // real data from the shop
  });

  it("a return waits for a person; once approved, it exists in the shop", async () => {
    const llm = mockProvider({
      id: "m",
      script: [callTool("solicitar_devolucion", { pedidoId: "1001", email: "ana@ejemplo.com", motivo: "La taza llegó rota" }), say("Devolución abierta: pasarán a recogerla.")],
    });
    const kipora = new Kipora({ providers: [llm], agents: [crearAgenteTienda(tiendaUrl, router({ tiers: ["m/x"] }))] });
    const app = createApi({ kipora, keys: [admin.entry] });

    const run = await (await post(app, "/runs", { agent: "tienda", input: "Quiero devolver el pedido 1001, la taza llegó rota. ana@ejemplo.com" })).json();
    expect(run.status).toBe("paused");
    expect(await (await fetch(`${tiendaUrl}/api/devoluciones`)).json()).toEqual([]); // nothing until approved

    const decided = await (await post(app, `/runs/${run.id}/approvals/${run.pause.stepKey}`, { approved: true, note: "ok" })).json();
    expect(decided).toMatchObject({ status: "completed", output: "Devolución abierta: pasarán a recogerla." });
    const devoluciones = await (await fetch(`${tiendaUrl}/api/devoluciones`)).json();
    expect(devoluciones).toMatchObject([{ pedidoId: "1001", motivo: "La taza llegó rota", estado: "pendiente de recogida" }]);
  });
});

describe("shop search", () => {
  it("finds products the way customers write: plural, accents, several words", async () => {
    const names = async (q: string) => ((await (await fetch(`${tiendaUrl}/api/productos?q=${encodeURIComponent(q)}`)).json()) as Array<{ nombre: string }>).map((p) => p.nombre);
    expect(await names("tazas")).toEqual(["Taza de cerámica artesanal"]);
    expect(await names("ceramica")).toEqual(["Taza de cerámica artesanal"]);
    expect(await names("¿tenéis mochilas o velas?")).toEqual(["Mochila de lona", "Vela de soja con lavanda"]);
    expect(await names("")).toHaveLength(4);
  });
});
