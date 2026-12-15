import { describe, expect, it } from "vitest";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { Kipora } from "@kipora/core";
import { toToolSpec } from "@kipora/core";
import {
  creatorAgent, creatorContext, diffSpecs, draftToSpec, guessLanguage, missingFigures, parseSpec, slug, specToDraft,
  type AgentSpec, type CreatorDraftInput, type CreatorProposal, type CreatorSession,
} from "../src/index.ts";

const owner = "I am Lua Hair Salon, at 3 High Street. Haircut £15, colour £35. We open from 9 to 20, Saturdays from 10 to 14. " +
  "I want it to give prices and take appointment requests; then we call to confirm. Phone 020 7946 0333.";

const draft: CreatorDraftInput = {
  name: "Lua Hair Salon reception",
  description: "the website chat of a hair salon",
  tone: "Warm and informal",
  instructions: "You answer questions about the hair salon and take appointment requests. You never confirm an appointment yourself: the team calls to confirm.",
  facts: [
    { label: "Haircut", value: "£15" },
    { label: "Colour", value: "£35" },
    { label: "Opening hours", value: "Monday to Friday from 9:00 to 20:00; Saturdays from 10:00 to 14:00" },
    { label: "Address", value: "3 High Street" },
    { label: "Phone", value: "020 7946 0333" },
    { label: "Highlights", value: "£45" },
  ],
  requests: [{ title: "Appointment request", purpose: "book an appointment; the team calls to confirm", fields: [
    { label: "Name", kind: "text" },
    { label: "Phone", kind: "phone" },
    { label: "Service", kind: "text" },
    { label: "When suits you", kind: "text", required: false },
  ] }],
  handoff: "complaints or if the customer asks to talk to someone",
  fallback: "Sorry, I cannot answer right now. Please call us on 020 7946 0333.",
  questions: ["How much are highlights?"],
};

describe("draftToSpec", () => {
  it("builds a valid spec: ids and field names are made in code", () => {
    const { spec, warnings, questions } = draftToSpec(draft, { id: "lua", source: owner });
    expect(parseSpec(spec).ok).toBe(true);
    expect(spec.blocks.map((b) => `${b.type}:${b.id}`)).toEqual(["facts:facts", "collect:appointment-request", "handoff:team"]);
    const collect = spec.blocks[1];
    expect(collect?.type === "collect" && collect.fields.map((f) => f.name)).toEqual(["name", "phone", "service", "when_suits_you"]);
    expect(collect?.type === "collect" && collect.fields[3]?.required).toBe(false);
    expect(spec.guard.rules).toHaveLength(4);
    expect(questions).toEqual(["How much are highlights?"]);
    // "£45" was never written by the owner: removed and reported.
    expect(warnings).toEqual([{ code: "invented_figure", label: "Highlights", value: "£45" }]);
    const facts = spec.blocks[0];
    expect(facts?.type === "facts" && facts.items.map((i) => i.label)).not.toContain("Highlights");
  });

  it("accepts the owner's figures written another way, and flags figures in the instructions", () => {
    const { warnings } = draftToSpec({
      ...draft,
      instructions: "You answer questions. A treatment costs 1200 pounds and you always open at 08:30.",
      facts: [{ label: "Price", value: "£1200" }, { label: "Opening hours", value: "09:00 to 20:00" }],
    }, { id: "x1", source: "A treatment costs 1200 pounds. We open from 9 to 20." });
    expect(warnings).toEqual([{ code: "figure_in_instructions", value: "08:30" }]);
  });

  it("keeps what the model never sees when changing a spec: ids, field names, documents, rules", () => {
    const base = parseSpec({
      version: 1, id: "lua", name: "Lua", instructions: "You answer questions about the hair salon, always kindly.",
      blocks: [
        { type: "facts", id: "prices", title: "Prices", items: [{ label: "Haircut", value: "£15" }] },
        { type: "knowledge", id: "faq", title: "Questions", documents: [{ name: "faq.txt", text: "We accept Swish." }] },
        { type: "collect", id: "appointment", title: "Appointment", purpose: "book an appointment", fields: [{ name: "tel", label: "Phone", kind: "phone" }] },
      ],
      guard: { rules: ["no_tool_talk"], fallback: "Call us." },
    });
    if (!base.ok) throw new Error(base.errors.join());
    const changed = specToDraft(base.spec);
    changed.facts.push({ label: "Colour", value: "£35" });
    changed.requests[0]!.fields.push({ label: "Name", kind: "text", required: true });
    const { spec } = draftToSpec(changed, { id: "lua", base: base.spec, source: "add colour at £35 and also ask for the name" });
    expect(spec.blocks.map((b) => `${b.type}:${b.id}`)).toEqual(["facts:prices", "knowledge:faq", "collect:appointment"]);
    const collect = spec.blocks[2];
    expect(collect?.type === "collect" && collect.fields.map((f) => f.name)).toEqual(["tel", "name"]);
    expect(spec.blocks[1]).toEqual(base.spec.blocks[1]);
    expect(spec.guard).toEqual({ rules: ["no_tool_talk"], fallback: "Call us." });
  });

  it("refuses what parseSpec refuses, with the reason for the model", () => {
    expect(() => draftToSpec({ ...draft, requests: [{ title: "Appointment", purpose: "x", fields: [] }] }, { id: "lua", source: owner })).toThrow();
    expect(() => draftToSpec(draft, { id: "NOT VALID", source: owner })).toThrow(/not valid.*id/);
  });

  it("keeps one request when the model repeats it", () => {
    const req = draft.requests![0]!;
    const { spec } = draftToSpec({ ...draft, requests: [req, { ...req, fields: [...req.fields, { label: "Email", kind: "email", required: false }] }] }, { id: "lua", source: owner });
    const collects = spec.blocks.filter((b) => b.type === "collect");
    expect(collects).toHaveLength(1);
    expect(collects[0]?.type === "collect" && collects[0].fields.map((f) => f.name)).toContain("email");
  });

  it("makes ids and field names from any text", () => {
    expect(slug("Appointment request")).toBe("appointment-request");
    expect(slug("Crème brûlée", "_")).toBe("creme_brulee");
    expect(slug("?!", "_", "field")).toBe("field");
    expect(slug("2nd floor", "_", "field")).toBe("field_2nd_floor");
  });
});

describe("diffSpecs", () => {
  it("lists what was added, removed and changed", () => {
    const before = draftToSpec(draft, { id: "lua", source: owner }).spec;
    const changed = specToDraft(before);
    changed.facts = changed.facts.filter((f) => f.label !== "Phone").map((f) => f.label === "Haircut" ? { ...f, value: "15 pounds" } : f);
    changed.facts.push({ label: "Manicure", value: "£15" });
    changed.requests[0]!.fields = changed.requests[0]!.fields.filter((f) => f.label !== "Service");
    changed.requests[0]!.fields[2]!.required = true;
    changed.handoff = undefined;
    const after = draftToSpec(changed, { id: "lua", base: before, source: owner }).spec;
    expect(diffSpecs(before, after)).toEqual([
      { code: "fact_changed", label: "Haircut", from: "£15", to: "15 pounds" },
      { code: "fact_removed", label: "Phone", value: "020 7946 0333" },
      { code: "fact_added", label: "Manicure", value: "£15" },
      { code: "field_removed", request: "Appointment request", label: "Service" },
      { code: "field_changed", request: "Appointment request", label: "When suits you", from: "text, optional", to: "text" },
      { code: "handoff", from: "complaints or if the customer asks to talk to someone" },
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
    const { k, proposals } = setup([callTool("propose_agent", draft), say("I have prepared the assistant. How much are highlights?")]);
    const r = await k.run("kipora-creator", owner, { threadId: "t1", context: creatorContext(undefined) });
    expect(r.status).toBe("completed");
    expect(r.output).toContain("highlights");
    const p = proposals.get(r.id)!;
    expect(p.spec.id).toBe("lua");
    expect(p.warnings).toHaveLength(1);
  });

  it("on a change, a dropped fact is pointed out to the model, and its second proposal wins", async () => {
    const base = draftToSpec(draft, { id: "lua", source: owner }).spec;
    const dropped = { ...draft, facts: draft.facts!.filter((f) => f.label !== "Phone" && f.label !== "Highlights") };
    const { k, llm, proposals } = setup([callTool("propose_agent", dropped), callTool("propose_agent", draft), say("Done.")], base);
    const r = await k.run("kipora-creator", "add nothing", { threadId: "t1", context: creatorContext(base) });
    expect(JSON.stringify(llm.calls[1]!.messages.at(-1))).toMatch(/removed_facts.*Phone/);
    expect(diffSpecs(base, proposals.get(r.id)!.spec)).toEqual([]);
  });

  it("figures the owner wrote but the spec leaves out are sent back to the model", async () => {
    const spec = draftToSpec(draft, { id: "lua", source: owner }).spec;
    expect(missingFigures(owner, spec)).toEqual([]);
    expect(missingFigures("A blow-dry costs £22 and we open at 9", spec)).toEqual(["22"]);
    const { k, llm } = setup([callTool("propose_agent", { ...draft, facts: [] }), callTool("propose_agent", draft), say("Done.")]);
    await k.run("kipora-creator", owner, { threadId: "t1" });
    expect(JSON.stringify(llm.calls[1]!.messages.at(-1))).toMatch(/missing_figures.*15/);
  });

  it("an invalid proposal goes back to the model, which fixes it", async () => {
    const { k, llm, proposals } = setup([
      callTool("propose_agent", { ...draft, instructions: "short" }),
      callTool("propose_agent", draft),
      say("Done."),
    ]);
    const r = await k.run("kipora-creator", owner, { threadId: "t1" });
    expect(r.status).toBe("completed");
    expect(JSON.stringify(llm.calls[1]!.messages.at(-1))).toMatch(/invalid arguments/);
    expect(proposals.get(r.id)?.spec.name).toBe("Lua Hair Salon reception");
  });

  it("without a session (someone runs it through the API), nothing is proposed", async () => {
    const { k, llm, proposals } = setup([callTool("propose_agent", draft), say("I could not."), say("I could not."), say("No.")]);
    await k.run("kipora-creator", owner, { threadId: "other" });
    expect(proposals.size).toBe(0);
    expect(JSON.stringify(llm.calls[1]!.messages.at(-1))).toMatch(/no assistant being edited/);
  });
});

// The creator also works for Spanish-speaking owners (language support data in src/creator.ts): this sample is Spanish on purpose.
describe("the owner's language", () => {
  const spanishOwner = "Soy la Peluquería Lúa, en la calle Mayor 3. Corte 15 euros, tinte 35 €. Abrimos de 9 a 20. Quiero que dé precios y pida citas.";
  const bakery = 'We are "The Golden Crumb", a bakery. Latte $4.25. Open Tuesday to Friday from 7:30 AM to 8:00 PM. ' +
    "It should take advance orders with the customer's name and phone.";

  it("guesses Spanish or English from the owner's words", () => {
    expect(guessLanguage(spanishOwner)).toBe("es");
    expect(guessLanguage(bakery)).toBe("en");
    expect(guessLanguage(owner)).toBe("en");
    expect(guessLanguage("")).toBe("en");
  });

  it("a new agent speaks the owner's language, with titles and fallback in that language", () => {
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
    const base = draftToSpec({ ...draft, fallback: undefined }, { id: "lua", source: spanishOwner }).spec;
    expect(base.language).toBe("es");
    expect(draftToSpec(draft, { id: "lua", base, source: "add that we close on Mondays" }).spec.language).toBe("es");
  });

  it("tells the model which language to write in", () => {
    expect(creatorContext(undefined, bakery)).toContain("in English");
    expect(creatorContext(undefined, spanishOwner)).toContain("in Spanish");
  });
});
