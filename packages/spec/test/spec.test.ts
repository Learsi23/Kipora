import { describe, expect, it } from "vitest";
import { MemoryVectorStore } from "@kipora/ledger";
import { callTool, mockEmbedder, mockProvider, router, say } from "@kipora/models";
import { Kipora } from "@kipora/core";
import { compileSpec, figuresFromTools, noClaimsWithoutTool, noToolTalk, parseSpec, type AgentSpecInput, type CollectedRecord } from "../src/index.ts";

const dental: AgentSpecInput = {
  version: 1,
  id: "dental",
  name: "Smile Clinic reception",
  instructions: "Answer questions about the clinic and collect appointment requests. The team calls to confirm.",
  blocks: [
    { type: "facts", id: "prices", title: "Prices", items: [{ label: "Cleaning", value: "60 €" }, { label: "Check-up", value: "Free" }] },
    { type: "collect", id: "appointment", title: "Appointment request", purpose: "The team calls to confirm", fields: [
      { name: "name", label: "Name", kind: "text" },
      { name: "phone", label: "Phone", kind: "phone" },
      { name: "reason", label: "Reason", kind: "text", required: false },
    ] },
    { type: "handoff", id: "person", title: "Talk to the team", when: "complaints or emergencies" },
  ],
  guard: { fallback: "Sorry, I could not answer. Please call the clinic." },
};

function setup(script: ReturnType<typeof say>[]) {
  const saved: CollectedRecord[] = [];
  const handoffs: string[] = [];
  const llm = mockProvider({ id: "m", script });
  const compiled = compileSpec(dental, {
    model: router({ tiers: ["m/x"] }),
    onCollect: (r) => { saved.push(r); return { reference: "REQ-1" }; },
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
      expect(r.spec.language).toBe("en");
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
    expect(compiled.agent.tools!.map((t) => t.name)).toEqual(["facts_prices", "collect_appointment", "handoff_person"]);
    expect(compiled.agent.instructions).toContain("The team calls to confirm");
    expect(compiled.agent.instructions).toContain("Fixed rules");
  });

  it("needs the host pieces its blocks use", () => {
    expect(() => compileSpec(dental, { model: router({ tiers: ["m/x"] }) })).toThrow(/onCollect/);
    expect(() => compileSpec({ ...dental, blocks: [{ type: "knowledge", id: "docs", title: "Docs", documents: [{ name: "a", text: "b" }] }] },
      { model: router({ tiers: ["m/x"] }) })).toThrow(/embedder/);
  });

  it("answers prices from the facts block, and the guard stops an invented price", async () => {
    const { k } = setup([say("A cleaning costs 45 €."), callTool("facts_prices", {}), say("A cleaning costs 60 €.")]);
    const r = await k.run("dental", "How much is a cleaning?");
    expect(r.output).toBe("A cleaning costs 60 €.");
  });

  it("collects only values the customer wrote: an invented customer is refused", async () => {
    const { k, saved } = setup([
      callTool("collect_appointment", { name: "John Smith", phone: "07700900123" }),
      callTool("collect_appointment", { name: "Ana Lopez", phone: "07700 900 456" }),
      say("Done, I have registered your request with the reference REQ-1."),
    ]);
    const r = await k.run("dental", "I want an appointment. I am Ana Lopez, my phone is 07700900456");
    expect(saved).toHaveLength(1);
    expect(saved[0]!.values).toEqual({ name: "Ana Lopez", phone: "07700900456" });
    expect(r.output).toContain("REQ-1");
  });

  it("checks the kind of each field", async () => {
    const { k, saved } = setup([callTool("collect_appointment", { name: "Ana", phone: "12" }), say("Can you give me your full phone number?")]);
    await k.run("dental", "I am Ana, my phone is 12");
    expect(saved).toHaveLength(0);
  });

  it("does not let the agent claim a handoff it did not do", async () => {
    const { k, handoffs } = setup([
      say("Someone from the team will call you right away."),
      callTool("handoff_person", { summary: "Urgent toothache" }),
      say("Someone from the team will call you right away."),
    ]);
    const r = await k.run("dental", "I have a terrible toothache, it is urgent");
    expect(handoffs).toEqual(["Urgent toothache"]);
    expect(r.output).toContain("team");
  });

  it("loads the knowledge documents and searches them", async () => {
    const llm = mockProvider({ id: "m", script: [callTool("search_faq", { query: "parking" }), say("There is free parking in the street behind.")] });
    const compiled = compileSpec({ ...dental, blocks: [{ type: "knowledge", id: "faq", title: "Frequently asked questions", documents: [{ name: "faq", text: "Parking: there is free parking in the street behind." }] }] },
      { model: router({ tiers: ["m/x"] }), embedder: mockEmbedder(), vectors: new MemoryVectorStore() });
    expect(await compiled.ingest()).toEqual({ docs: 1, chunks: 1 });
    const k = new Kipora({ providers: [llm], agents: [compiled.agent] });
    const r = await k.run("dental", "Is there parking?");
    expect(r.output).toContain("parking");
    expect(llm.calls[1]!.messages.at(-1)!.content).toContain("street behind");
  });
});

describe("guard rules", () => {
  const facts = { tool: "facts_prices", args: {}, ok: true, content: '{"facts":[{"label":"Cleaning","value":"60 €"},{"label":"Opening hours","value":"9:30 to 14:00"}]}' };
  it("figures_from_tools", () => {
    expect(figuresFromTools("It costs 60 €.", [facts], { input: "" })).toBeUndefined();
    expect(figuresFromTools("It costs 60.00 euros.", [facts], { input: "" })).toBeUndefined();
    expect(figuresFromTools("It costs 50 €.", [facts], { input: "" })).toMatch(/50 €/);
    expect(figuresFromTools("We open at 09:30.", [facts], { input: "" })).toBeUndefined();
    expect(figuresFromTools("We open at 10:00.", [facts], { input: "" })).toMatch(/10:00/);
    expect(figuresFromTools("We will call you on 07700 900 123.", [], { input: "my number is 07700900123" })).toBeUndefined();
    expect(figuresFromTools("Call 020 7946 0000.", [], { input: "hello" })).toMatch(/020/);
    expect(figuresFromTools("We have a 20% discount.", [], { input: "" })).toMatch(/20/);
  });
  it("no_claims_without_tool", () => {
    expect(noClaimsWithoutTool("I have registered your request.", [])).toMatch(/collect/);
    expect(noClaimsWithoutTool("I have registered your request.", [{ tool: "collect_appointment", args: {}, ok: true, content: '{"ok":true}' }])).toBeUndefined();
    expect(noClaimsWithoutTool("I have registered your request.", [{ tool: "collect_appointment", args: {}, ok: true, content: '{"error":"x"}' }])).toMatch(/collect/);
    expect(noClaimsWithoutTool("Would you like to book an appointment?", [])).toBeUndefined();
  });
  it("no_tool_talk", () => {
    expect(noToolTalk("Use the prices tool.")).toBeDefined();
    expect(noToolTalk("I can call facts_prices.")).toBeDefined();
    expect(noToolTalk("A cleaning costs 60 €.")).toBeUndefined();
  });
});

describe("consult_before_answering and promises", () => {
  it("a question needs a source; a statement does not", async () => {
    const { consultBeforeAnswering } = await import("../src/index.ts");
    expect(consultBeforeAnswering("We do not have our own parking.", [], { input: "Do you have parking?" })).toMatch(/look/i);
    expect(consultBeforeAnswering("There is parking in the street behind.", [{ tool: "search_faq", args: {}, ok: true, content: "..." }], { input: "Do you have parking?" })).toBeUndefined();
    expect(consultBeforeAnswering("Thank you!", [], { input: "Thanks, bye" })).toBeUndefined();
  });
  it("promises in the future tense count as claims", () => {
    expect(noClaimsWithoutTool("I'm going to save your request. We'll contact you soon.", [])).toMatch(/collect/);
    expect(noClaimsWithoutTool("Your request has been registered.", [])).toMatch(/collect/);
    expect(noClaimsWithoutTool("I've booked it for you.", [])).toMatch(/collect/);
  });
});

describe("references", () => {
  it("after saving, the answer must carry the reference", () => {
    const saved = { tool: "collect_appointment", args: {}, ok: true, content: '{"ok":true,"reference":"REQ-ABC123"}' };
    expect(noClaimsWithoutTool("I have saved your request.", [saved])).toMatch(/REQ-ABC123/);
    expect(noClaimsWithoutTool("I have saved your request: REQ-ABC123.", [saved])).toBeUndefined();
  });
});

// The guard also reads Spanish answers (language support data in src/guard.ts). These inputs are Spanish on purpose.
describe("Spanish language support", () => {
  it("claims and questions in Spanish are recognised", async () => {
    const { consultBeforeAnswering } = await import("../src/index.ts");
    expect(noClaimsWithoutTool("He registrado tu solicitud.", [])).toMatch(/collect/);
    expect(noClaimsWithoutTool("Te llamaremos pronto.", [])).toMatch(/collect/);
    expect(consultBeforeAnswering("No tenemos parking.", [], { input: "¿Tenéis parking?" })).toMatch(/look/i);
    expect(noToolTalk("Usa la herramienta de precios.")).toBeDefined();
  });
});
