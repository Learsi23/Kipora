import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { Kipora, agent, tool } from "@kipora/core";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { generateApiKey, startServer } from "@kipora/server";
import { z } from "zod";
import { KiporaApiError, KiporaClient, readSse } from "../src/index.ts";

const consultar = tool({
  name: "consultar_pedido", description: "Estado de un pedido", input: z.object({ pedidoId: z.string() }), effect: "read",
  run: async ({ pedidoId }) => ({ pedidoId, estado: "enviado" }),
});

const llm = mockProvider({
  id: "m",
  script: [
    callTool("consultar_pedido", { pedidoId: "1234" }), say("Tu pedido 1234 está enviado."),
    say("Hola, ¿en qué te ayudo?"),
    say("Primera respuesta del widget."), say("Segunda respuesta, recuerdo lo anterior."),
    ...Array.from({ length: 10 }, () => say("ok")),
  ],
});
const kipora = new Kipora({
  providers: [llm],
  agents: [
    agent({ name: "soporte", instructions: "Eres soporte.", tools: [consultar], model: router({ tiers: ["m/x"] }) }),
    agent({ name: "interno", instructions: "", model: router({ tiers: ["m/x"] }) }),
  ],
});
const admin = generateApiKey("admin");
const limited = generateApiKey("solo-soporte", undefined, { agents: ["soporte"] });
const widget = generateApiKey("web", ["widget"], { agents: ["soporte"], origins: ["https://tienda.example"] });
let server: Awaited<ReturnType<typeof startServer>>;
let base = "";

beforeAll(async () => {
  server = await startServer({ kipora, keys: [admin.entry, limited.entry, widget.entry], port: 0, scheduler: false, widgetLimits: ["3/minute"], onError: () => {} });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("streaming API and TypeScript client", () => {
  it("runStreaming: tool events and the text as it is written, then the same result as run()", async () => {
    const client = new KiporaClient({ baseUrl: base, apiKey: admin.key });
    const text: string[] = [];
    const events: string[] = [];
    const r = await client.runStreaming("soporte", "¿Dónde está mi pedido 1234?", {
      resourceId: "cliente-42", onText: (t) => text.push(t), onEvent: (e) => events.push(e.event),
    });
    expect(r).toMatchObject({ status: "completed", output: "Tu pedido 1234 está enviado." });
    expect(text.length).toBeGreaterThan(1);
    expect(text.join("")).toBe("Tu pedido 1234 está enviado.");
    expect(events).toEqual(expect.arrayContaining(["run.started", "tool.called", "tool.completed", "run.completed"]));
    // Big fields stay out of the stream.
    const raw = [];
    for await (const m of client.stream("interno", "hola")) raw.push(m);
    const started = raw.find((m) => m.event === "event" && m.data.event === "run.started");
    expect(started!.data).not.toHaveProperty("data.history");
    expect(raw.at(-1)).toMatchObject({ event: "done", data: { status: "completed" } });
    expect((await client.getRun(r.id)).status).toBe("completed");
    expect((await client.verify(r.id)).ok).toBe(true);
    expect(await client.agents()).toEqual({ agents: ["soporte", "interno"], workflows: [] });
  });

  it("errors are KiporaApiError; a key limited to some agents cannot run the others", async () => {
    const client = new KiporaClient({ baseUrl: base, apiKey: limited.key });
    await expect(client.run("interno", "x")).rejects.toMatchObject({ status: 403, code: "forbidden" });
    await expect(client.run("no-existe", "x")).rejects.toBeInstanceOf(KiporaApiError);
    expect(await client.agents()).toEqual({ agents: ["soporte"], workflows: [] });
    await expect(new KiporaClient({ baseUrl: base, apiKey: "kip_wrong" }).getRun("x")).rejects.toMatchObject({ status: 401 });
  });
});

describe("chat widget", () => {
  const origin = "https://tienda.example";
  const chat = (body: unknown, headers: Record<string, string> = { origin }) =>
    fetch(`${base}/widget/chat`, { method: "POST", headers: { authorization: `Bearer ${widget.key}`, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const read = async (res: Response) => {
    const out: Array<{ event: string; data: any }> = [];
    for await (const m of readSse(res.body!)) out.push({ event: m.event, data: JSON.parse(m.data) });
    return out;
  };

  it("serves the script so other sites can load it", async () => {
    const res = await fetch(`${base}/widget.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/javascript/);
    expect(res.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(await res.text()).toContain("attachShadow");
    // The panel stays strict.
    expect((await fetch(`${base}/panel`)).headers.get("cross-origin-resource-policy")).toBe("same-origin");
  });

  it("CORS: only the sites a widget key allows", async () => {
    const ok = await fetch(`${base}/widget/chat`, { method: "OPTIONS", headers: { origin, "access-control-request-method": "POST" } });
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-origin")).toBe(origin);
    expect((await fetch(`${base}/widget/chat`, { method: "OPTIONS", headers: { origin: "https://evil.example" } })).status).toBe(403);
    expect((await chat({ message: "hola" }, { origin: "https://evil.example" })).status).toBe(403);
  });

  it("chats with a signed thread, shows only text to the visitor, and the key can do nothing else", async () => {
    const first = await read(await chat({ message: "Hola, soy Ana" }));
    const done1 = first.at(-1)!;
    expect(done1).toMatchObject({ event: "done", data: { status: "completed", text: "Primera respuesta del widget." } });
    expect(first.every((m) => ["text", "busy", "done"].includes(m.event))).toBe(true);
    const thread = done1.data.thread as string;
    expect(thread).toMatch(/^[0-9a-f-]{36}\.[\w-]{22}$/);

    const second = await read(await chat({ message: "¿Te acuerdas de mí?", thread }));
    expect(second.at(-1)!.data).toMatchObject({ thread, text: "Segunda respuesta, recuerdo lo anterior." });
    expect(JSON.stringify(llm.calls.at(-1)!.messages)).toContain("Hola, soy Ana");

    // A made-up or tampered thread is not accepted: the visitor gets a new, empty one.
    const forged = thread.slice(0, -2) + (thread.endsWith("AA") ? "BB" : "AA");
    const third = await read(await chat({ message: "hola", thread: forged }));
    expect(third.at(-1)!.data.thread).not.toBe(thread);

    // Rate limit per visitor: 3 per minute in this test.
    const limited = await chat({ message: "otra vez" });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();

    // The public key cannot read runs, start runs or talk to other agents.
    const asWidget = new KiporaClient({ baseUrl: base, apiKey: widget.key });
    await expect(asWidget.listRuns()).rejects.toMatchObject({ status: 403 });
    await expect(asWidget.run("soporte", "x")).rejects.toMatchObject({ status: 403 });
  });
});
