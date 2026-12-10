import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MemoryStore } from "@kipora/ledger";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { Kipora } from "@kipora/core";
import {
  diffForge, examForge, forgeAssistant, forgeContext, formToInput, inputToForm, resolveProject, FORGE_ASSISTANT,
  type ForgeInput, type ForgeProposal,
} from "../src/index.ts";

const reference = JSON.parse(readFileSync(fileURLToPath(new URL("../examples/kundkollen-crm.json", import.meta.url)), "utf8")) as ForgeInput;
const project = (input: unknown) => resolveProject(input).project!;

describe("assistant form", () => {
  it("round-trips the reference, keeping what the form does not have", () => {
    const back = formToInput(inputToForm(reference), reference);
    expect(diffForge(reference, back)).toEqual([]);
    expect(resolveProject(back).issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("never lets the assistant open writes to the public", () => {
    const form = inputToForm(reference);
    const out = formToInput({ ...form, entities: form.entities.map((e) => ({ ...e, access: { read: "public", write: "public", delete: "public" } })) });
    expect(out.entities.every((e) => !e.allowPublicWrite)).toBe(true);
  });

  it("says what was removed and changed", () => {
    const after = structuredClone(reference);
    after.entities = after.entities.filter((e) => e.name !== "Activity");
    after.entities[0]!.fields = after.entities[0]!.fields.slice(1);
    const changes = diffForge(reference, after);
    expect(changes).toContainEqual({ code: "entity_removed", entity: "Activity" });
    expect(changes.some((c) => c.code === "field_removed" && c.entity === after.entities[0]!.name)).toBe(true);
  });
});

describe("exam", () => {
  it("gives 100 to the reference itself", () => {
    expect(examForge(project(reference), project(reference)).score).toBe(100);
  });

  it("finds fields with other names, and counts what is missing", () => {
    const candidate = structuredClone(reference);
    const deal = candidate.entities.find((e) => e.name === "Deal")!;
    const value = deal.fields.find((f) => /value/i.test(f.label))!;
    value.label = "Deal value";
    candidate.entities = candidate.entities.filter((e) => e.name !== "Activity");
    const exam = examForge(project(candidate), project(reference));
    expect(exam.score).toBeLessThan(100);
    expect(exam.score).toBeGreaterThan(50);
    expect(exam.entities.find((e) => e.entity === "Activity")?.matched).toBeNull();
    expect(exam.entities.find((e) => e.entity === "Deal")!.fields.find((f) => /value/i.test(f.field))?.matched).toBe("DealValueSek");
    expect(exam.totals.entities).toEqual([3, 4]);
  });
});

describe("forge assistant agent", () => {
  it("retries on errors, then saves the proposal and the conversation keeps the design", async () => {
    const good = inputToForm(reference);
    const bad = { ...good, entities: [{ ...good.entities[0]!, belongsTo: [{ entity: "Nowhere" }] }] };
    const llm = mockProvider({ id: "m", script: [callTool("propose_schema", bad), callTool("propose_schema", good), say("Four entities.")] });
    const kipora = new Kipora({ store: new MemoryStore(), providers: [llm], agents: [] });
    const proposals: ForgeProposal[] = [];
    kipora.registerAgent(forgeAssistant({ model: router({ tiers: ["m/x"] }), session: () => ({}), onProposal: (_id, p) => proposals.push(p) }));

    const r = await kipora.run(FORGE_ASSISTANT, "my CRM", { threadId: "t1", context: forgeContext(undefined) });
    expect(r.status).toBe("completed");
    expect(r.output).toBe("Four entities.");
    expect(proposals).toHaveLength(1);
    expect(proposals[0]!.input.entities.map((e) => e.name)).toEqual(reference.entities.map((e) => e.name));
    expect(JSON.stringify(llm.calls[1]!.messages)).toContain("Nowhere");
  });
});
