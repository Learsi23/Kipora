import { describe, expect, it } from "vitest";
import { MemoryVectorStore } from "@kipora/ledger";
import { callTool, mockEmbedder, mockProvider, router, say } from "@kipora/models";
import { Kipora } from "@kipora/core";
import { compileSpec, figuresFromTools, noClaimsWithoutTool, noToolTalk, parseSpec, type AgentSpecInput, type CollectedRecord } from "../src/index.ts";

const dental: AgentSpecInput = {
  version: 1,
  id: "dental",
  name: "Recepción Clínica Sonrisa",
  instructions: "Responde dudas de la clínica y recoge solicitudes de cita. El equipo llama para confirmar.",
  blocks: [
    { type: "facts", id: "precios", title: "Precios", items: [{ label: "Limpieza", value: "60 €" }, { label: "Revisión", value: "Gratis" }] },
    { type: "collect", id: "cita", title: "Solicitud de cita", purpose: "El equipo llama para confirmar", fields: [
      { name: "nombre", label: "Nombre", kind: "text" },
      { name: "telefono", label: "Teléfono", kind: "phone" },
      { name: "motivo", label: "Motivo", kind: "text", required: false },
    ] },
    { type: "handoff", id: "persona", title: "Hablar con el equipo", when: "quejas o urgencias" },
  ],
  guard: { fallback: "Perdona, no he podido responder. Llámanos al teléfono de la clínica." },
};

function setup(script: ReturnType<typeof say>[]) {
  const saved: CollectedRecord[] = [];
  const handoffs: string[] = [];
  const llm = mockProvider({ id: "m", script });
  const compiled = compileSpec(dental, {
    model: router({ tiers: ["m/x"] }),
    onCollect: (r) => { saved.push(r); return { reference: "SOL-1" }; },
    onHandoff: (h) => { handoffs.push(h.summary); },
  });
  const k = new Kipora({ providers: [llm], agents: [compiled.agent] });
  return { k, llm, saved, handoffs, compiled };
}

describe("parseSpec", () => {
  it("fills in the defaults", () => {
    const r = parseSpec(dental);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.spec.public).toBe(true);
      expect(r.spec.language).toBe("es");
      expect(r.spec.guard.rules).toEqual(["figures_from_tools", "no_claims_without_tool", "no_tool_talk", "consult_before_answering"]);
    }
  });

  it("explains what is wrong, with the path", () => {
    const r = parseSpec({ ...dental, id: "Dental Clinic", blocks: [{ type: "robot", id: "x" }, ...dental.blocks!] });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.some((e) => e.startsWith("id:"))).toBe(true);
      expect(r.errors.some((e) => e.startsWith("blocks.0"))).toBe(true);
    }
  });

  it("refuses repeated block ids and field names", () => {
    const r = parseSpec({ ...dental, blocks: [dental.blocks![0]!, dental.blocks![0]!] });
    expect(r.ok).toBe(false);
  });
});

describe("compileSpec", () => {
  it("builds a public, guarded agent with one tool per block", () => {
    const { compiled } = setup([]);
    expect(compiled.agent.name).toBe("dental");
    expect(compiled.agent.untrustedInput).toBe(true);
    expect(compiled.agent.tools!.map((t) => t.name)).toEqual(["facts_precios", "collect_cita", "handoff_persona"]);
    expect(compiled.agent.instructions).toContain("El equipo llama para confirmar");
    expect(compiled.agent.instructions).toContain("Fixed rules");
  });

  it("needs the host pieces its blocks use", () => {
    expect(() => compileSpec(dental, { model: router({ tiers: ["m/x"] }) })).toThrow(/onCollect/);
    expect(() => compileSpec({ ...dental, blocks: [{ type: "knowledge", id: "docs", title: "Docs", documents: [{ name: "a", text: "b" }] }] },
      { model: router({ tiers: ["m/x"] }) })).toThrow(/embedder/);
  });

  it("answers prices from the facts block, and the guard stops an invented price", async () => {
    const { k } = setup([say("La limpieza cuesta 45 €."), callTool("facts_precios", {}), say("La limpieza cuesta 60 €.")]);
    const r = await k.run("dental", "¿Cuánto cuesta una limpieza?");
    expect(r.output).toBe("La limpieza cuesta 60 €.");
  });

  it("collects only values the customer wrote: an invented customer is refused", async () => {
    const { k, saved } = setup([
      callTool("collect_cita", { nombre: "Juan Perez", telefono: "600123456" }),
      callTool("collect_cita", { nombre: "Ana López", telefono: "600 11 22 33" }),
      say("Listo, he registrado tu solicitud con la referencia SOL-1."),
    ]);
    const r = await k.run("dental", "Quiero cita. Soy Ana Lopez, mi teléfono es 600112233");
    expect(saved).toHaveLength(1);
    expect(saved[0]!.values).toEqual({ nombre: "Ana López", telefono: "600112233" });
    expect(r.output).toContain("SOL-1");
  });

  it("checks the kind of each field", async () => {
    const { k, saved } = setup([callTool("collect_cita", { nombre: "Ana", telefono: "12" }), say("¿Me das tu teléfono completo?")]);
    await k.run("dental", "Soy Ana, mi teléfono es 12");
    expect(saved).toHaveLength(0);
  });

  it("does not let the agent claim a handoff it did not do", async () => {
    const { k, handoffs } = setup([
      say("Una persona del equipo te llamará enseguida."),
      callTool("handoff_persona", { summary: "Dolor de muelas urgente" }),
      say("Una persona del equipo te llamará enseguida."),
    ]);
    const r = await k.run("dental", "Me duele mucho una muela, es urgente");
    expect(handoffs).toEqual(["Dolor de muelas urgente"]);
    expect(r.output).toContain("equipo");
  });

  it("loads the knowledge documents and searches them", async () => {
    const llm = mockProvider({ id: "m", script: [callTool("search_faq", { query: "parking" }), say("Hay parking gratuito en la calle de atrás.")] });
    const compiled = compileSpec({ ...dental, blocks: [{ type: "knowledge", id: "faq", title: "Preguntas frecuentes", documents: [{ name: "faq", text: "Parking: hay parking gratuito en la calle de atrás." }] }] },
      { model: router({ tiers: ["m/x"] }), embedder: mockEmbedder(), vectors: new MemoryVectorStore() });
    expect(await compiled.ingest()).toEqual({ docs: 1, chunks: 1 });
    const k = new Kipora({ providers: [llm], agents: [compiled.agent] });
    const r = await k.run("dental", "¿Hay parking?");
    expect(r.output).toContain("parking");
    expect(llm.calls[1]!.messages.at(-1)!.content).toContain("calle de atrás");
  });
});

describe("guard rules", () => {
  const facts = { tool: "facts_precios", args: {}, ok: true, content: '{"facts":[{"label":"Limpieza","value":"60 €"},{"label":"Horario","value":"9:30 a 14:00"}]}' };
  it("figures_from_tools", () => {
    expect(figuresFromTools("Cuesta 60 €.", [facts], { input: "" })).toBeUndefined();
    expect(figuresFromTools("Cuesta 60,00 euros.", [facts], { input: "" })).toBeUndefined();
    expect(figuresFromTools("Cuesta 50 €.", [facts], { input: "" })).toMatch(/50 €/);
    expect(figuresFromTools("Abrimos a las 09:30.", [facts], { input: "" })).toBeUndefined();
    expect(figuresFromTools("Abrimos a las 10:00.", [facts], { input: "" })).toMatch(/10:00/);
    expect(figuresFromTools("Te llamamos al 600 11 22 33.", [], { input: "mi número es 600112233" })).toBeUndefined();
    expect(figuresFromTools("Llama al 981 000 000.", [], { input: "hola" })).toMatch(/981/);
    expect(figuresFromTools("Tenemos 20% de descuento.", [], { input: "" })).toMatch(/20/);
  });
  it("no_claims_without_tool", () => {
    expect(noClaimsWithoutTool("He registrado tu solicitud.", [])).toMatch(/collect/);
    expect(noClaimsWithoutTool("He registrado tu solicitud.", [{ tool: "collect_cita", args: {}, ok: true, content: '{"ok":true}' }])).toBeUndefined();
    expect(noClaimsWithoutTool("He registrado tu solicitud.", [{ tool: "collect_cita", args: {}, ok: true, content: '{"error":"x"}' }])).toMatch(/collect/);
    expect(noClaimsWithoutTool("¿Quieres pedir cita?", [])).toBeUndefined();
  });
  it("no_tool_talk", () => {
    expect(noToolTalk("Usa la herramienta de precios.")).toBeDefined();
    expect(noToolTalk("Puedo llamar a facts_precios.")).toBeDefined();
    expect(noToolTalk("La limpieza cuesta 60 €.")).toBeUndefined();
  });
});

describe("consult_before_answering and promises", () => {
  it("a question needs a source; a statement does not", async () => {
    const { consultBeforeAnswering } = await import("../src/index.ts");
    expect(consultBeforeAnswering("No tenemos parking propio.", [], { input: "¿Tenéis parking?" })).toMatch(/look/i);
    expect(consultBeforeAnswering("Hay parking en la calle de atrás.", [{ tool: "search_faq", args: {}, ok: true, content: "..." }], { input: "¿Tenéis parking?" })).toBeUndefined();
    expect(consultBeforeAnswering("¡Gracias a ti!", [], { input: "Gracias, adiós" })).toBeUndefined();
  });
  it("promises in the future tense count as claims", () => {
    expect(noClaimsWithoutTool("Voy a guardar tu solicitud. Te contactaremos pronto.", [])).toMatch(/collect/);
    expect(noClaimsWithoutTool("Tu solicitud ha sido registrada.", [])).toMatch(/collect/);
  });
});

describe("references", () => {
  it("after saving, the answer must carry the reference", () => {
    const saved = { tool: "collect_cita", args: {}, ok: true, content: '{"ok":true,"reference":"SOL-ABC123"}' };
    expect(noClaimsWithoutTool("He guardado tu solicitud.", [saved])).toMatch(/SOL-ABC123/);
    expect(noClaimsWithoutTool("He guardado tu solicitud: SOL-ABC123.", [saved])).toBeUndefined();
  });
});
