/**
 * The creator assistant: a Kipora agent that writes a spec from what a business owner tells it in their own words
 * ("we are a hair salon, it should give prices and take bookings"), and changes it when asked ("add that we are closed on Mondays").
 *
 * The model never writes the spec itself. It fills a SIMPLER form (CreatorDraft: name, instructions, a list of facts,
 * the requests to collect, when to pass to a person) through the tool "propose_agent", and code builds the spec:
 *  - ids and field names are made in code, and kept from the current spec when a block already exists
 *    (so a CRM that reads "telefono" keeps getting "telefono");
 *  - knowledge documents and guard rules are never sent to the model and are kept as they are;
 *  - a figure (price, time, phone...) that the owner did not write is removed and reported: the creator must not
 *    invent the business's data, the same rule the agents themselves follow;
 *  - the result must pass parseSpec, or the model gets the errors back and tries again.
 */
import { z } from "zod";
import { agent, tool, type AgentDef } from "@kipora/core";
import type { RouterConfig } from "@kipora/models";
import { FIELD_KINDS, GUARD_RULES, parseSpec, type AgentSpec, type Block } from "./schema.ts";

const line = (max: number) => z.string().trim().min(1).max(max);
// Small models often send null for "nothing": accept it as "not given".
const optional = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || undefined);

/** What the model fills in. Everything structural (ids, field names, documents, rules) is added by code. */
export const creatorDraft = z.object({
  name: line(80).describe("The assistant's name, as customers see it (\"Lua Hair Studio Reception\")"),
  description: optional(300).describe("One line: what it is (\"the website chat assistant of a hair salon\")"),
  tone: optional(200).describe("How it talks (\"Friendly, informal, short sentences\")"),
  instructions: z.string().trim().min(20).max(4000)
    .describe("To the assistant, in second person and in the business's language: what it does, what it never does, when it passes to a person. No prices, hours or other data here: they go in facts."),
  facts: z.array(z.object({ label: line(120), value: line(500) })).max(100).nullish().transform((v) => v ?? [])
    .describe("Every concrete datum the owner gave (prices, hours, address, phone, services, conditions), one per item, the value as the owner wrote it"),
  requests: z.array(z.object({
    title: line(80).describe("\"Appointment request\", \"Ask for a quote\""),
    purpose: line(300).describe("What it is for and what happens next (\"book an appointment; the team calls to confirm\")"),
    fields: z.array(z.object({
      label: line(80).describe("\"Name\", \"Phone\", \"Service\""),
      kind: z.enum(FIELD_KINDS),
      required: z.boolean().nullish().transform((v) => v ?? true),
    })).min(1).max(15),
  })).max(3).nullish().transform((v) => v ?? [])
    .describe("Data the customer leaves for the team (an appointment wish, a quote, an order). Empty if the owner wants none."),
  handoff: optional(300).describe("When to pass the conversation to a person (\"complaints, emergencies or when they ask to speak to someone\"). Empty: never."),
  fallback: optional(300).describe("What the customer sees if the assistant cannot answer properly (with a phone or email if the owner gave one)"),
  questions: z.array(line(300)).max(10).nullish().transform((v) => v ?? [])
    .describe("Questions for the owner about what is missing (hours, prices...). Never invent the answer."),
});

export type CreatorDraft = z.output<typeof creatorDraft>;
export type CreatorDraftInput = z.input<typeof creatorDraft>;

/** Something code changed or noticed in a proposal. Codes, so the page can say it in the owner's language. */
export type CreatorWarning =
  | { code: "invented_figure"; label: string; value: string }
  | { code: "figure_in_instructions"; value: string };

export interface CreatorProposal {
  spec: AgentSpec;
  warnings: CreatorWarning[];
  questions: string[];
}

type Language = "es" | "en";
/** What code writes itself (titles, the default fallback), in the business's language. */
const DEFAULTS: Record<Language, { fallback: string; facts: string; factsId: string; handoff: string; handoffId: string }> = {
  es: { fallback: "Perdona, ahora no puedo responder. Inténtalo más tarde.", facts: "Datos del negocio", factsId: "datos", handoff: "Pasar al equipo", handoffId: "equipo" },
  en: { fallback: "Sorry, I cannot answer right now. Please try again later.", facts: "Business facts", factsId: "facts", handoff: "Hand over to the team", handoffId: "team" },
};
const LANGUAGE_NAMES: Record<Language, string> = { es: "Spanish", en: "English" };

const SPANISH_WORDS = new Set(["el", "la", "los", "las", "de", "del", "que", "y", "en", "un", "una", "por", "para", "con", "es", "somos", "soy",
  "quiero", "nuestro", "nuestra", "horario", "abrimos", "cerramos", "precio", "precios", "lunes", "sábado", "sábados", "domingo", "también", "pero", "cuando", "si", "no"]);
const ENGLISH_WORDS = new Set(["the", "and", "of", "to", "a", "an", "in", "is", "are", "we", "our", "for", "with", "it", "should", "can", "when",
  "open", "closed", "price", "prices", "monday", "saturday", "sunday", "from", "or", "at", "i", "my", "you", "your", "if"]);

/** The language of what the owner wrote, from its common words: "es" or "en" (English when unsure). */
export function guessLanguage(text: string): Language {
  let es = 0, en = 0;
  for (const word of text.toLowerCase().match(/[a-záéíóúñü]+/g) ?? []) {
    if (SPANISH_WORDS.has(word)) es++;
    if (ENGLISH_WORDS.has(word)) en++;
  }
  return es > en ? "es" : "en";
}
const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** "Appointment request" -> "appointment-request" (an id), or with "_" -> a field name. */
export function slug(text: string, sep: "-" | "_" = "-", fallback = "x"): string {
  const s = fold(text).replace(/[^a-z0-9]+/g, sep).replace(new RegExp(`^\\${sep}+|\\${sep}+$`, "g"), "").slice(0, 40)
    .replace(new RegExp(`\\${sep}+$`), "");
  if (sep === "_") return /^[a-z]/.test(s) ? s : `${fallback}${s ? "_" + s : ""}`.slice(0, 40);
  return s.length >= 2 ? s : `${fallback}-${s || "1"}`.slice(0, 40);
}

/** The current spec as the model sees it: the same simple form, without documents or rules. */
export function specToDraft(spec: AgentSpec): CreatorDraft {
  const facts = spec.blocks.flatMap((b) => b.type === "facts" ? b.items : []);
  const handoff = spec.blocks.find((b) => b.type === "handoff");
  return {
    name: spec.name,
    description: spec.description,
    tone: spec.tone,
    instructions: spec.instructions,
    facts,
    requests: spec.blocks.flatMap((b) => b.type === "collect"
      ? [{ title: b.title, purpose: b.purpose, fields: b.fields.map((f) => ({ label: f.label, kind: f.kind, required: f.required })) }]
      : []),
    handoff: handoff?.type === "handoff" ? handoff.when : undefined,
    fallback: spec.guard.fallback,
    questions: [],
  };
}

/**
 * The numbers in a text, each as its significant parts: "9:00" -> ["9"], "1.200 €" -> ["1200", "1", "200"],
 * "910 000 000" -> ["910000000", "910"]. A number is "given" if its whole digits, or every non-zero part, appear
 * in what the owner wrote.
 */
function numbersIn(text: string): Array<{ raw: string; whole: string; parts: string[] }> {
  return (text.match(/\d+(?:[.,:\s]\d+)*/g) ?? []).map((raw) => {
    const parts = raw.split(/[.,:\s]/).map((p) => p.replace(/^0+/, "")).filter(Boolean);
    return { raw: raw.trim(), whole: raw.replace(/\D/g, "").replace(/^0+/, ""), parts };
  }).filter((n) => n.whole);
}

function givenNumbers(source: string): Set<string> {
  const known = new Set<string>();
  for (const n of numbersIn(source)) {
    known.add(n.whole);
    n.parts.forEach((p) => known.add(p));
  }
  return known;
}

const isGiven = (known: Set<string>) => (n: { whole: string; parts: string[] }) => known.has(n.whole) || n.parts.every((p) => known.has(p));

/**
 * From the simple form to a spec. `base` is the current spec when changing one: its ids, field names, documents and
 * rules are kept. `source` is everything the owner has written (and the current spec): figures must come from there.
 */
export function draftToSpec(input: CreatorDraftInput, o: { id: string; base?: AgentSpec; source: string }): CreatorProposal {
  const draft = creatorDraft.parse(input);
  const base = o.base;
  // A new agent speaks the language the owner wrote in; an existing one keeps its own.
  const language = base?.language ?? guessLanguage(o.source);
  const defaults = DEFAULTS[language];
  const warnings: CreatorWarning[] = [];
  const known = givenNumbers(o.source);
  const given = isGiven(known);

  const facts = draft.facts.filter((f) => {
    if (numbersIn(f.value).every(given)) return true;
    warnings.push({ code: "invented_figure", label: f.label, value: f.value });
    return false;
  });
  for (const n of numbersIn(draft.instructions)) {
    if (!given(n)) warnings.push({ code: "figure_in_instructions", value: n.raw });
  }

  const used = new Set<string>();
  const freeId = (want: string) => {
    let id = want, i = 2;
    while (used.has(id)) id = `${want.slice(0, 37)}-${i++}`;
    used.add(id);
    return id;
  };
  const blocks: Block[] = [];

  // Facts: one block (the first one of the base keeps its id and title).
  const baseFacts = base?.blocks.find((b) => b.type === "facts");
  if (facts.length) {
    blocks.push({ type: "facts", id: freeId(baseFacts?.id ?? defaults.factsId), title: baseFacts?.title ?? defaults.facts, items: facts });
  }
  // Documents: never seen by the model, kept as they are.
  for (const b of base?.blocks ?? []) {
    if (b.type === "knowledge") blocks.push({ ...b, id: freeId(b.id) });
  }
  // Requests: matched with the base by title (or by position), so ids and field names stay.
  const baseCollects = (base?.blocks ?? []).filter((b) => b.type === "collect");
  // The same request twice (small models sometimes repeat one when adding a field): the last one wins.
  const requests = draft.requests.filter((r, i, all) => !all.slice(i + 1).some((x) => fold(x.title) === fold(r.title)));
  requests.forEach((r, i) => {
    const prev = baseCollects.find((b) => fold(b.title) === fold(r.title)) ?? baseCollects[i];
    const names = new Set<string>();
    const fields = r.fields.map((f) => {
      const old = prev?.fields.find((x) => fold(x.label) === fold(f.label));
      let name = old?.name ?? slug(f.label, "_", "field");
      for (let n = 2; names.has(name); n++) name = `${(old?.name ?? slug(f.label, "_", "field")).slice(0, 36)}_${n}`;
      names.add(name);
      return { name, label: f.label, kind: f.kind, required: f.required };
    });
    blocks.push({ type: "collect", id: freeId(prev?.id ?? slug(r.title, "-", "request")), title: r.title, purpose: r.purpose, fields });
  });
  const baseHandoff = base?.blocks.find((b) => b.type === "handoff");
  if (draft.handoff) {
    blocks.push({ type: "handoff", id: freeId(baseHandoff?.id ?? defaults.handoffId), title: baseHandoff?.title ?? defaults.handoff, when: draft.handoff });
  }

  const parsed = parseSpec({
    version: 1,
    id: o.id,
    name: draft.name,
    ...(draft.description ? { description: draft.description } : {}),
    language,
    ...(draft.tone ? { tone: draft.tone } : {}),
    instructions: draft.instructions,
    public: base?.public ?? true,
    blocks,
    guard: { rules: base?.guard.rules ?? [...GUARD_RULES], fallback: draft.fallback ?? base?.guard.fallback ?? defaults.fallback },
  });
  if (!parsed.ok) throw new Error(`The agent is not valid: ${parsed.errors.join("; ")}. Fix it and call propose_agent again.`);
  return { spec: parsed.spec, warnings, questions: draft.questions };
}

/** One difference between two specs, for the owner to review. Codes, so the page says it in the owner's language. */
export type SpecChange =
  | { code: "name" | "description" | "tone" | "instructions" | "fallback"; from?: string; to?: string }
  | { code: "fact_added" | "fact_removed"; label: string; value: string }
  | { code: "fact_changed"; label: string; from: string; to: string }
  | { code: "request_added" | "request_removed"; title: string }
  | { code: "field_added" | "field_removed"; request: string; label: string }
  | { code: "field_changed"; request: string; label: string; from: string; to: string }
  | { code: "handoff"; from?: string; to?: string };

/**
 * What changed from `before` to `after`, computed in code. Small models sometimes drop data they were told to keep
 * when they rewrite a spec: this list shows every removal, so the owner sees it and can undo.
 */
export function diffSpecs(before: AgentSpec, after: AgentSpec): SpecChange[] {
  const out: SpecChange[] = [];
  for (const code of ["name", "description", "tone", "instructions"] as const) {
    if ((before[code] ?? "") !== (after[code] ?? "")) out.push({ code, ...(before[code] ? { from: before[code] } : {}), ...(after[code] ? { to: after[code] } : {}) });
  }
  const facts = (s: AgentSpec) => new Map(s.blocks.flatMap((b) => b.type === "facts" ? b.items : []).map((i) => [fold(i.label), i]));
  const fb = facts(before), fa = facts(after);
  for (const [k, i] of fb) {
    const now = fa.get(k);
    if (!now) out.push({ code: "fact_removed", label: i.label, value: i.value });
    else if (now.value !== i.value) out.push({ code: "fact_changed", label: i.label, from: i.value, to: now.value });
  }
  for (const [k, i] of fa) if (!fb.has(k)) out.push({ code: "fact_added", label: i.label, value: i.value });

  const collects = (s: AgentSpec) => new Map(s.blocks.flatMap((b) => b.type === "collect" ? [b] : []).map((b) => [b.id, b]));
  const cb = collects(before), ca = collects(after);
  for (const [id, b] of cb) {
    const now = ca.get(id);
    if (!now) { out.push({ code: "request_removed", title: b.title }); continue; }
    const fields = (x: typeof b) => new Map(x.fields.map((f) => [f.name, f]));
    const was = fields(b), is = fields(now);
    for (const [n, f] of was) {
      const g = is.get(n);
      if (!g) out.push({ code: "field_removed", request: now.title, label: f.label });
      else if (g.kind !== f.kind || g.required !== f.required) {
        const desc = (x: typeof f) => `${x.kind}${x.required ? "" : ", optional"}`;
        out.push({ code: "field_changed", request: now.title, label: g.label, from: desc(f), to: desc(g) });
      }
    }
    for (const [n, f] of is) if (!was.has(n)) out.push({ code: "field_added", request: now.title, label: f.label });
  }
  for (const [id, b] of ca) if (!cb.has(id)) out.push({ code: "request_added", title: b.title });

  const when = (s: AgentSpec) => s.blocks.flatMap((b) => b.type === "handoff" ? [b.when] : [])[0];
  const hb = when(before), ha = when(after);
  if (hb !== ha) out.push({ code: "handoff", ...(hb ? { from: hb } : {}), ...(ha ? { to: ha } : {}) });
  if (before.guard.fallback !== after.guard.fallback) out.push({ code: "fallback", from: before.guard.fallback, to: after.guard.fallback });
  return out;
}

/** Figures in the owner's message that the spec does not carry anywhere (facts, instructions, requests, fallback). */
export function missingFigures(message: string, spec: AgentSpec): string[] {
  const has = isGiven(givenNumbers(JSON.stringify(spec)));
  return [...new Set(numbersIn(message).filter((n) => !has(n)).map((n) => n.raw))];
}

export const CREATOR_INSTRUCTIONS = `You help a business owner who does not program to create the chat assistant of their business (for example the chat of their web site), or to change it.
Always write to the owner in the language the owner writes in, briefly and in plain words, without Markdown and without technical words (no "JSON", "tool", "block", "field").

What to do with each message of the owner:
1. Call propose_agent ONCE with the WHOLE assistant.
2. Then answer the owner in 2 to 5 short sentences: what the assistant will do (or what you changed), and only the questions that propose_agent returned in "ask".

How to fill propose_agent:
- instructions: written TO the assistant, in second person, in the business's language ("You answer questions about... You take appointment requests... You never confirm an appointment yourself: the team calls to confirm."). 3 to 8 sentences: its job, what it must never do (promise what only a person can confirm, give medical, legal or financial advice when the business is not about that), and when it passes to a person. Never put prices, hours, phones or other data in the instructions: they go in facts.
- facts: every concrete datum the owner wrote: each price, the opening hours, the address, the phone, the services, conditions (payment, cancellations). One item per datum, a short label and the value exactly as the owner wrote it.
- NEVER invent data: no price, hour, phone, address or service the owner did not write. If something important is missing (hours, prices of the services), leave it out and ask for it in questions.
- questions: only about what the owner did NOT write. Never ask for something that is already in facts.
- requests: only when customers should leave their data for the team (ask for an appointment, a quote, an order, a call back). Ask only for what the team needs: usually name and phone, plus what they want and when it suits them. kind: "phone" for phones, "email" for emails, "date" for one exact date, "number" for quantities, "text" for the rest. The assistant never confirms an appointment or an order itself: the team confirms, so say so in purpose.
- handoff: when a person must take over (complaints, urgencies, or when the customer asks for a person). Leave it empty only if the owner says nobody can take over.
- fallback: a short sentence for when the assistant cannot answer, with the phone or email of the business if the owner gave one.

When there is a current assistant (it comes with the instructions of this conversation):
- Start from it and send the WHOLE assistant to propose_agent: every fact, request and field it has, plus the changes.
- Change only what the owner asks for. Never drop a fact the owner did not ask to remove (the phone, the address...).
- When the owner says something changes ("we are closed on Saturdays", "we no longer do hair dye", "a haircut now costs 18 euros"), change every fact it affects (the opening hours, the price list) and remove what no longer exists.`;

export interface CreatorSession {
  /** The id the spec will have. */
  id: string;
  /** The current spec, when changing one. */
  base?: AgentSpec;
}

export interface CreatorOptions {
  model: RouterConfig;
  /** Kipora agent name. Default "kipora-creator". */
  name?: string;
  /** Finds what the owner is working on, by the run's threadId. */
  session(threadId: string | undefined): CreatorSession | undefined;
  /** A valid proposal (the run's last one wins). */
  onProposal(runId: string, proposal: CreatorProposal): void;
}

export const CREATOR_AGENT = "kipora-creator";

/** { anyOf: [X, { type: "null" }] } -> X and { type: [X, "null"] } -> { type: X }, everywhere in a JSON Schema. */
function withoutNull(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withoutNull);
  if (!node || typeof node !== "object") return node;
  const o = node as Record<string, unknown>;
  if (Array.isArray(o.type) && o.type.includes("null")) {
    const types = o.type.filter((t) => t !== "null");
    return withoutNull({ ...o, type: types.length === 1 ? types[0] : types });
  }
  if (Array.isArray(o.anyOf)) {
    const rest = o.anyOf.filter((x) => (x as { type?: unknown })?.type !== "null");
    if (rest.length === 1) {
      const { anyOf: _a, ...others } = o;
      return withoutNull({ ...(rest[0] as object), ...others });
    }
  }
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, withoutNull(v)]));
}

/** The creator agent. Run it with a threadId its `session` knows, and the current spec as `context` (see creatorContext). */
export function creatorAgent(o: CreatorOptions): AgentDef {
  return agent({
    name: o.name ?? CREATOR_AGENT,
    instructions: CREATOR_INSTRUCTIONS,
    model: o.model,
    memory: { lastMessages: 6 },
    budget: { maxSteps: 6, maxTokensPerCall: 4096 },
    finishWith: { tool: "propose_agent" },
    tools: [tool({
      name: "propose_agent",
      description: "Saves the whole assistant as a draft for the owner to review. Call it once per message of the owner, with everything (not only the changes).",
      input: creatorDraft,
      // What the model writes (before defaults), and without "or null": some providers refuse nullable types.
      jsonSchema: withoutNull(z.toJSONSchema(creatorDraft, { io: "input" })) as Record<string, unknown>,
      effect: "idempotent",
      trust: "trusted",
      policy: { maxPerRun: 3 },
      run: (draft, ctx) => {
        const session = o.session(ctx.threadId);
        if (!session) throw new Error("There is no assistant being edited in this conversation");
        // Figures may come from anything the owner wrote in this conversation, or from the current spec.
        const source = [...(ctx.userMessages ?? []), session.base ? JSON.stringify(session.base) : ""].join("\n");
        const proposal = draftToSpec(draft, { id: session.id, ...(session.base ? { base: session.base } : {}), source });
        o.onProposal(ctx.runId, proposal);
        const removed = proposal.warnings.filter((w) => w.code === "invented_figure");
        // The reply to the owner is built on this: say exactly what to ask, so it does not ask for data it already has.
        // The other usual mistake: leaving out figures the owner just wrote (and then asking for them).
        const missing = missingFigures(ctx.userMessages?.at(-1) ?? "", proposal.spec);
        // On a change, removals are the usual mistake of small models: point them out so the model checks them.
        const dropped = session.base ? diffSpecs(session.base, proposal.spec).filter((c) => c.code === "fact_removed") : [];
        const ask = [...proposal.questions, ...removed.map((w) => `${w.label}: you wrote "${w.value}", but the owner never said it. Ask for it.`)];
        return {
          ok: true,
          saved: "The draft is saved. Now tell the owner, in 2 to 5 short sentences, what the assistant will do.",
          ask: ask.length ? ask : "Nothing: the owner gave enough. Do not ask for any data.",
          ...(missing.length ? { missing_figures: missing,
            add_them: "The owner wrote these figures and they are in no fact: call propose_agent again with a fact for each one, and do not ask for them." } : {}),
          ...(dropped.length ? { removed_facts: dropped.map((c) => "label" in c ? c.label : ""),
            check: "These facts were removed. If the owner did not ask to remove them, call propose_agent again with them back." } : {}),
        };
      },
    })],
  });
}

/** The run context for the creator: the current spec in the simple form, or "nothing yet". At most 8000 characters. */
export function creatorContext(base: AgentSpec | undefined, ownerMessage = ""): string {
  if (!base) {
    const language = LANGUAGE_NAMES[guessLanguage(ownerMessage)];
    return `There is no assistant yet: create a new one from what the owner writes.
The owner writes in ${language}: write the whole assistant (name, tone, instructions, fact labels, requests, fallback) in ${language}, and answer the owner in ${language}.`;
  }
  const docs = base.blocks.filter((b) => b.type === "knowledge").map((b) => b.title);
  const { questions: _q, ...draft } = specToDraft(base);
  const text = `The current assistant is in ${LANGUAGE_NAMES[base.language]} (change only what the owner asks for):\n` + JSON.stringify(draft) +
    (docs.length ? `\nIt also searches these documents, which are kept as they are: ${docs.join(", ")}.` : "");
  if (text.length > 8000) throw new Error("This assistant is too big for the creator: edit it by hand");
  return text;
}
