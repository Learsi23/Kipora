/**
 * The agent spec: an agent described as DATA, not code. A person who does not program fills it in (by hand, in
 * Kipora Studio, or with the help of a creator agent); compileSpec() turns it into a normal Kipora agent.
 *
 * A spec can only use the blocks below. Each block is code that was written and tested once (here); the spec
 * only chooses blocks and fills in their texts. Nothing in a spec can create a new tool, run code or turn off a
 * safety rule: that is what makes it safe to let anyone write one.
 */
import { z } from "zod";

export const SPEC_VERSION = 1;

/** Ids: lowercase letters, digits and "-", 2 to 40 characters ("reception", "prices-2025"). */
const ID = /^[a-z0-9][a-z0-9-]{1,39}$/;
const id = z.string().regex(ID, "use 2-40 lowercase letters, digits or '-', starting with a letter or digit");
const text = (max: number) => z.string().trim().min(1).max(max);

// ---------------------------------------------------------------------------------------------------------------
//  Blocks
// ---------------------------------------------------------------------------------------------------------------

/** A short list of facts the owner writes: prices, opening hours, address. The only source for those figures. */
export const factsBlock = z.object({
  type: z.literal("facts"),
  id,
  title: text(80),
  items: z.array(z.object({ label: text(120), value: text(500) })).min(1).max(200),
});

/** Documents (already as text: a PDF is extracted before) the agent searches before answering. */
export const knowledgeBlock = z.object({
  type: z.literal("knowledge"),
  id,
  title: text(80),
  documents: z.array(z.object({ name: text(120), text: z.string().trim().min(1).max(500_000) })).min(1).max(50),
});

export const FIELD_KINDS = ["text", "phone", "email", "date", "number"] as const;

/** Collects data from the customer (a request, a lead, an appointment wish) and hands it to the host. */
export const collectBlock = z.object({
  type: z.literal("collect"),
  id,
  title: text(80),
  /** What it is for, in the owner's words ("Book an appointment: the team calls to confirm"). */
  purpose: text(300),
  fields: z.array(z.object({
    name: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "use lowercase letters, digits or '_', starting with a letter"),
    label: text(80),
    kind: z.enum(FIELD_KINDS),
    required: z.boolean().default(true),
  })).min(1).max(15),
});

/** Passes the conversation to a person of the team. */
export const handoffBlock = z.object({
  type: z.literal("handoff"),
  id,
  title: text(80),
  /** When to do it, in the owner's words ("Complaints, emergencies or when the customer asks to speak to someone"). */
  when: text(300),
});

export const block = z.discriminatedUnion("type", [factsBlock, knowledgeBlock, collectBlock, handoffBlock]);

// ---------------------------------------------------------------------------------------------------------------
//  Guard rules: checks in code on every answer, before the customer sees it
// ---------------------------------------------------------------------------------------------------------------

export const GUARD_RULES = [
  /** Prices, times, percentages and long numbers must come from a block (or from what the customer wrote). */
  "figures_from_tools",
  /** "I have registered / someone will call you" only after a collect or handoff block did it. */
  "no_claims_without_tool",
  /** Never talk to the customer about tools or functions. */
  "no_tool_talk",
  /** A question is answered only after looking something up (facts, documents) or passing it on. */
  "consult_before_answering",
] as const;

export const agentSpec = z.object({
  version: z.literal(SPEC_VERSION),
  id,
  name: text(80),
  description: z.string().trim().max(500).optional(),
  /** The language of the business; the agent still answers in the customer's language. */
  language: z.enum(["es", "en"]).default("en"),
  tone: z.string().trim().max(200).optional(),
  /** The owner's own instructions: what the agent is for and how it behaves. */
  instructions: text(4000),
  /** Public: anyone can write to it (a web chat). Then every message is treated as untrusted data. */
  public: z.boolean().default(true),
  blocks: z.array(block).max(20).default([]),
  guard: z.object({
    rules: z.array(z.enum(GUARD_RULES)).default([...GUARD_RULES]),
    /** What the customer sees when an answer fails the checks twice. */
    fallback: text(300),
  }),
}).superRefine((s, ctx) => {
  const seen = new Set<string>();
  s.blocks.forEach((b, i) => {
    if (seen.has(b.id)) ctx.addIssue({ code: "custom", path: ["blocks", i, "id"], message: `block id "${b.id}" is used twice` });
    seen.add(b.id);
    if (b.type === "collect") {
      const names = new Set<string>();
      b.fields.forEach((f, j) => {
        if (names.has(f.name)) ctx.addIssue({ code: "custom", path: ["blocks", i, "fields", j, "name"], message: `field "${f.name}" is used twice` });
        names.add(f.name);
      });
    }
  });
});

export type AgentSpec = z.output<typeof agentSpec>;
/** What you write: defaults (language, public, required, guard rules) may be left out. */
export type AgentSpecInput = z.input<typeof agentSpec>;
export type Block = AgentSpec["blocks"][number];
export type CollectBlock = z.output<typeof collectBlock>;
export type HandoffBlock = z.output<typeof handoffBlock>;
export type GuardRule = (typeof GUARD_RULES)[number];

/** Checks a spec (for example a JSON file) and gives readable errors instead of throwing. */
export function parseSpec(input: unknown): { ok: true; spec: AgentSpec } | { ok: false; errors: string[] } {
  const r = agentSpec.safeParse(input);
  if (r.success) return { ok: true, spec: r.data };
  return { ok: false, errors: r.error.issues.map((i) => `${i.path.join(".") || "(spec)"}: ${i.message}`) };
}
