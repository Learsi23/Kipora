import { describe, expect, it } from "vitest";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { Kipora } from "@kipora/core";
import { toToolSpec } from "@kipora/core";
import {
  creatorAgent, creatorContext, diffSpecs, draftToSpec, guessLanguage, missingFigures, parseSpec, slug, specToDraft,
  type AgentSpec, type CreatorDraftInput, type CreatorProposal, type CreatorSession,
} from "../src/index.ts";

const owner = "Soy la Peluquería Lúa, en la calle Mayor 3. Corte 15 euros, tinte 35 €. Abrimos de 9 a 20, sábados de 10 a 14. " +
  "Quiero que dé precios y pida citas; luego llamamos para confirmar. Teléfono 981 222 333.";

const draft: CreatorDraftInput = {
  name: "Recepción de Peluquería Lúa",
  description: "el chat de la web de una peluquería",
  tone: "Cercano, de tú",
  instructions: "Respondes dudas de la peluquería y recoges solicitudes de cita. No das citas en firme: el equipo llama para confirmar.",
  facts: [
    { label: "Corte", value: "15 €" },
    { label: "Tinte", value: "35 €" },
    { label: "Horario", value: "Lunes a viernes de 9:00 a 20:00; sábados de 10:00 a 14:00" },
    { label: "Dirección", value: "Calle Mayor 3" },
    { label: "Teléfono", value: "981 222 333" },
    { label: "Mechas", value: "45 €" },
  ],
  requests: [{ title: "Solicitud de cita", purpose: "pedir cita; el equipo llama para confirmar", fields: [
    { label: "Nombre", kind: "text" },
    { label: "Teléfono", kind: "phone" },
    { label: "Servicio", kind: "text" },
    { label: "Cuándo le viene bien", kind: "text", required: false },
  ] }],
  handoff: "quejas o si el cliente pide hablar con alguien",
  fallback: "Perdona, ahora no puedo responder. Llámanos al 981 222 333.",
  questions: ["¿Cuánto cuestan las mechas?"],
};

describe("draftToSpec", () => {
  it("builds a valid spec: ids and field names are made in code", () => {
    const { spec, warnings, questions } = draftToSpec(draft, { id: "lua", source: owner });
    expect(parseSpec(spec).ok).toBe(true);
    expect(spec.blocks.map((b) => `${b.type}:${b.id}`)).toEqual(["facts:datos", "collect:solicitud-de-cita", "handoff:equipo"]);
    const collect = spec.blocks[1];
    expect(collect?.type === "collect" && collect.fields.map((f) => f.name)).toEqual(["nombre", "telefono", "servicio", "cuando_le_viene_bien"]);
    expect(collect?.type === "collect" && collect.fields[3]?.required).toBe(false);
    expect(spec.guard.rules).toHaveLength(4);
    expect(questions).toEqual(["¿Cuánto cuestan las mechas?"]);
    // "45 €" was never written by the owner: removed and reported.
    expect(warnings).toEqual([{ code: "invented_figure", label: "Mechas", value: "45 €" }]);
    const facts = spec.blocks[0];
    expect(facts?.type === "facts" && facts.items.map((i) => i.label)).not.toContain("Mechas");
  });

  it("accepts the owner's figures written another way, and flags figures in the instructions", () => {
    const { warnings } = draftToSpec({
      ...draft,
      instructions: "Respondes dudas. La limpieza cuesta 1.200 euros y abres a las 08:30 siempre.",
      facts: [{ label: "Precio", value: "1.200 €" }, { label: "Horario", value: "09:00 a 20:00" }],
    }, { id: "x1", source: "Un tratamiento cuesta 1200 euros. Abrimos de 9 a 20." });
    expect(warnings).toEqual([{ code: "figure_in_instructions", value: "08:30" }]);
  });

  it("keeps what the model never sees when changing a spec: ids, field names, documents, rules", () => {
    const base = parseSpec({
      version: 1, id: "lua", name: "Lúa", instructions: "Respondes dudas de la peluquería, siempre con amabilidad.",
      blocks: [
        { type: "facts", id: "precios", title: "Precios", items: [{ label: "Corte", value: "15 €" }] },
        { type: "knowledge", id: "faq", title: "Preguntas", documents: [{ name: "faq.txt", text: "Aceptamos Bizum." }] },
        { type: "collect", id: "cita", title: "Cita", purpose: "pedir cita", fields: [{ name: "tel", label: "Teléfono", kind: "phone" }] },
      ],
      guard: { rules: ["no_tool_talk"], fallback: "Llámanos." },
    });
    if (!base.ok) throw new Error(base.errors.join());
    const changed = specToDraft(base.spec);
    changed.facts.push({ label: "Tinte", value: "35 €" });
    changed.requests[0]!.fields.push({ label: "Nombre", kind: "text", required: true });
    const { spec } = draftToSpec(changed, { id: "lua", base: base.spec, source: "añade el tinte a 35 euros y pide también el nombre" });
    expect(spec.blocks.map((b) => `${b.type}:${b.id}`)).toEqual(["facts:precios", "knowledge:faq", "collect:cita"]);
    const collect = spec.blocks[2];
    expect(collect?.type === "collect" && collect.fields.map((f) => f.name)).toEqual(["tel", "nombre"]);
    expect(spec.blocks[1]).toEqual(base.spec.blocks[1]);
    expect(spec.guard).toEqual({ rules: ["no_tool_talk"], fallback: "Llámanos." });
  });

  it("refuses what parseSpec refuses, with the reason for the model", () => {
    expect(() => draftToSpec({ ...draft, requests: [{ title: "Cita", purpose: "x", fields: [] }] }, { id: "lua", source: owner })).toThrow();
    expect(() => draftToSpec(draft, { id: "NO VALE", source: owner })).toThrow(/not valid.*id/);
  });

  it("keeps one request when the model repeats it", () => {
    const req = draft.requests![0]!;
    const { spec } = draftToSpec({ ...draft, requests: [req, { ...req, fields: [...req.fields, { label: "Correo", kind: "email", required: false }] }] }, { id: "lua", source: owner });
    const collects = spec.blocks.filter((b) => b.type === "collect");
    expect(collects).toHaveLength(1);
    expect(collects[0]?.type === "collect" && collects[0].fields.map((f) => f.name)).toContain("correo");
  });

  it("makes ids and field names from any text", () => {
    expect(slug("Solicitud de cita")).toBe("solicitud-de-cita");
    expect(slug("Teléfono móvil", "_")).toBe("telefono_movil");
    expect(slug("¿?", "_", "dato")).toBe("dato");
    expect(slug("2º piso", "_", "dato")).toBe("dato_2_piso");
  });
});

describe("diffSpecs", () => {
  it("lists what was added, removed and changed", () => {
    const before = draftToSpec(draft, { id: "lua", source: owner }).spec;
    const changed = specToDraft(before);
    changed.facts = changed.facts.filter((f) => f.label !== "Teléfono").map((f) => f.label === "Corte" ? { ...f, value: "15 euros" } : f);
    changed.facts.push({ label: "Manicura", value: "15 €" });
    changed.requests[0]!.fields = changed.requests[0]!.fields.filter((f) => f.label !== "Servicio");
    changed.requests[0]!.fields[2]!.required = true;
    changed.handoff = undefined;
    const after = draftToSpec(changed, { id: "lua", base: before, source: owner }).spec;
    expect(diffSpecs(before, after)).toEqual([
      { code: "fact_changed", label: "Corte", from: "15 €", to: "15 euros" },
      { code: "fact_removed", label: "Teléfono", value: "981 222 333" },
      { code: "fact_added", label: "Manicura", value: "15 €" },
      { code: "field_removed", request: "Solicitud de cita", label: "Servicio" },
      { code: "field_changed", request: "Solicitud de cita", label: "Cuándo le viene bien", from: "text, optional", to: "text" },
      { code: "handoff", from: "quejas o si el cliente pide hablar con alguien" },
    ]);
    expect(diffSpecs(before, before)).toEqual([]);
  });
});

describe("creatorAgent", () => {
  function setup(script: Parameters<typeof mockProvider>[0]["script"], base?: AgentSpec) {
    const proposals = new Map<string, CreatorProposal>();
    const sessions = new Map<string, CreatorSession>([["t1", { id: "lua", ...(base ? { base } : {}) }]]);
    const llm = mockProvider({ id: "m", script });
    const def = creatorAgent({ model: router({ tiers: ["m/x"] }), session: (t) => sessions.get(t ?? ""), onProposal: (run, p) => proposals.set(run, p) });
    const k = new Kipora({ providers: [llm], agents: [def] });
    return { k, llm, proposals };
  }

  it("gives the model a schema it can fill (no nulls, no transforms)", () => {
    const def = creatorAgent({ model: router({ tiers: ["m/x"] }), session: () => undefined, onProposal: () => {} });
    const spec = toToolSpec(def.tools![0]!);
    expect(JSON.stringify(spec.parameters)).not.toContain('"null"');
    expect((spec.parameters as { required: string[] }).required).toEqual(["name", "instructions"]);
  });

  it("proposes a spec and then explains it to the owner", async () => {
    const { k, proposals } = setup([callTool("propose_agent", draft), say("He preparado el asistente. ¿Cuánto cuestan las mechas?")]);
    const r = await k.run("kipora-creador", owner, { threadId: "t1", context: creatorContext(undefined) });
    expect(r.status).toBe("completed");
    expect(r.output).toContain("mechas");
    const p = proposals.get(r.id)!;
    expect(p.spec.id).toBe("lua");
    expect(p.warnings).toHaveLength(1);
  });

  it("on a change, a dropped fact is pointed out to the model, and its second proposal wins", async () => {
    const base = draftToSpec(draft, { id: "lua", source: owner }).spec;
    const dropped = { ...draft, facts: draft.facts!.filter((f) => f.label !== "Teléfono" && f.label !== "Mechas") };
    const { k, llm, proposals } = setup([callTool("propose_agent", dropped), callTool("propose_agent", draft), say("Listo.")], base);
    const r = await k.run("kipora-creador", "añade nada", { threadId: "t1", context: creatorContext(base) });
    expect(JSON.stringify(llm.calls[1]!.messages.at(-1))).toMatch(/removed_facts.*Tel/);
    expect(diffSpecs(base, proposals.get(r.id)!.spec)).toEqual([]);
  });

  it("figures the owner wrote but the spec leaves out are sent back to the model", async () => {
    const spec = draftToSpec(draft, { id: "lua", source: owner }).spec;
    expect(missingFigures(owner, spec)).toEqual([]);
    expect(missingFigures("El peinado cuesta 22 euros y abrimos a las 9", spec)).toEqual(["22"]);
    const { k, llm } = setup([callTool("propose_agent", { ...draft, facts: [] }), callTool("propose_agent", draft), say("Listo.")]);
    await k.run("kipora-creador", owner, { threadId: "t1" });
    expect(JSON.stringify(llm.calls[1]!.messages.at(-1))).toMatch(/missing_figures.*15/);
  });

  it("an invalid proposal goes back to the model, which fixes it", async () => {
    const { k, llm, proposals } = setup([
      callTool("propose_agent", { ...draft, instructions: "corto" }),
      callTool("propose_agent", draft),
      say("Listo."),
    ]);
    const r = await k.run("kipora-creador", owner, { threadId: "t1" });
    expect(r.status).toBe("completed");
    expect(JSON.stringify(llm.calls[1]!.messages.at(-1))).toMatch(/invalid arguments/);
    expect(proposals.get(r.id)?.spec.name).toBe("Recepción de Peluquería Lúa");
  });

  it("without a session (someone runs it through the API), nothing is proposed", async () => {
    const { k, llm, proposals } = setup([callTool("propose_agent", draft), say("No he podido."), say("No he podido."), say("No.")]);
    await k.run("kipora-creador", owner, { threadId: "otra" });
    expect(proposals.size).toBe(0);
    expect(JSON.stringify(llm.calls[1]!.messages.at(-1))).toMatch(/no assistant being edited/);
  });
});

describe("the owner's language", () => {
  const bakery = 'We are "The Golden Crumb", a bakery. Latte $4.25. Open Tuesday to Friday from 7:30 AM to 8:00 PM. ' +
    "It should take advance orders with the customer's name and phone.";

  it("guesses Spanish or English from the owner's words", () => {
    expect(guessLanguage(owner)).toBe("es");
    expect(guessLanguage(bakery)).toBe("en");
    expect(guessLanguage("")).toBe("en");
  });

  it("a new agent speaks the owner's language, with English titles and fallback", () => {
    const { spec } = draftToSpec({
      name: "The Golden Crumb",
      instructions: "You answer questions about the menu and prices. You take advance orders; the team confirms them.",
      facts: [{ label: "Latte", value: "$4.25" }],
      handoff: "complaints and large orders",
    }, { id: "golden-crumb", source: bakery });
    expect(spec.language).toBe("en");
    expect(spec.guard.fallback).toMatch(/^Sorry/);
    expect(spec.blocks.map((b) => b.title)).toEqual(["Business facts", "Hand over to the team"]);
  });

  it("an existing agent keeps its language, whatever the owner writes now", () => {
    const base = draftToSpec(draft, { id: "lua", source: owner }).spec;
    expect(draftToSpec(draft, { id: "lua", base, source: "add that we close on Mondays" }).spec.language).toBe("es");
  });

  it("tells the model which language to write in", () => {
    expect(creatorContext(undefined, bakery)).toContain("in English");
    expect(creatorContext(undefined, owner)).toContain("in Spanish");
  });
});
