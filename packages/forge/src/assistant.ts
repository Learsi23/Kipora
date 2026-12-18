/**
 * The Forge assistant (F3): a Kipora agent that turns what someone tells it in their own words
 * ("I sell kitchens; I keep customers, quotes and installations...") into a forge.json, and changes
 * it when asked ("quotes need a valid-until date").
 *
 * The model never writes forge.json itself. It fills a SIMPLER form (business words, with
 * descriptions it can read) through the tool "propose_schema", and code does the rest:
 *  - technical options the form does not have (enum names, who sets a field, search and sort lists,
 *    the template and the database) are kept from the current forge.json, or left to their defaults;
 *  - nobody without a login may ever write: allowPublicWrite is never set by the assistant;
 *  - every check of F1 and of the template pack runs; with any error, the model gets the list back
 *    and tries again, so a proposal that reaches you is always one Forge can generate;
 *  - what changed is computed in code (diffForge), so a dropped entity or field is seen, not trusted.
 */
import { z } from "zod";
import { agent, tool, type AgentDef } from "@kipora/core";
import type { RouterConfig } from "@kipora/models";
import { fold } from "./names.ts";
import { checkForge } from "./run.ts";
import { DELETE_RULES, FIELD_KINDS, forgeInput, type EntityInput, type FieldInput, type ForgeInput, type RelationInput } from "./schema.ts";
import type { ForgeIssue } from "./resolve.ts";

const text = (max: number) => z.string().trim().min(1).max(max);
// Small models often send null for "nothing": accept it as "not given".
const maybe = <T extends z.ZodType>(t: T) => t.nullish().transform((v) => v ?? undefined);
const audience = z.union([z.array(text(40)).min(1), z.literal("public"), z.literal("signedIn")]);

const assistantField = z.object({
  label: text(80).describe("The field as people say it: \"Company name\", \"Phone\", \"Expected close date\""),
  kind: z.enum(FIELD_KINDS).describe(
    "name: a name or title; text: a short text; longText: notes, descriptions; email; phone; url; slug: a URL key; " +
    "money: an amount of money (never 'number'); number: a whole number; decimal: a number with decimals; yesNo; " +
    "date: a day; dateTime: a moment; choice: one of a fixed list (give values); tags: a list of words"),
  required: maybe(z.boolean()).describe("Must always be filled"),
  unique: maybe(z.boolean()).describe("No two rows of the same company may share it (an organisation number, an SKU)"),
  values: maybe(z.array(text(60)).max(50)).describe("For kind choice: the options, in order, as single words in PascalCase (New, Won, Lost)"),
  currency: maybe(z.string().trim().regex(/^[A-Za-z]{3}$/)).describe("For kind money: the ISO currency (SEK, EUR)"),
  min: maybe(z.number()),
  max: maybe(z.number()),
  default: maybe(z.union([z.string(), z.number(), z.boolean()])).describe("The value a new row starts with (for a choice, one of its values)"),
  personal: maybe(z.boolean()).describe("Personal data about a person (GDPR): notes about someone, a birth date..."),
  description: maybe(text(300)),
});

const assistantEntity = z.object({
  name: text(60).describe("Singular, English, PascalCase: Company, Contact, Deal"),
  description: maybe(text(300)),
  module: maybe(text(40)).describe("The area of the business it belongs to (Crm, Sales, Stock). Default: one module for everything."),
  personalData: maybe(z.boolean()).describe("Each row is about one person (a contact, a patient): GDPR rules apply"),
  fields: z.array(assistantField).min(1).max(60).describe("Its data. Never add Id, TenantId, CreatedAt, UpdatedAt or Deleted*: every entity has them already."),
  belongsTo: maybe(z.array(z.object({
    entity: text(60).describe("The entity it points at, or \"User\" for a user of the system (an owner, an author)"),
    as: maybe(text(60)).describe("The name of the reference when it is not the entity's name: Owner for a User"),
    required: maybe(z.boolean()),
    onDelete: maybe(z.enum(DELETE_RULES)).describe("When the other row is deleted: restrict (refuse, the default), setNull (forget it), cascade (delete this too)"),
    inverse: maybe(text(60)).describe("The list on the other side, when useful: Contacts on Company"),
  })).max(20)).describe("Other entities it points at (a Deal belongs to a Company). Never a field for these."),
  access: maybe(z.object({
    read: maybe(audience), write: maybe(audience), delete: maybe(audience),
  })).describe("Who may read, write and delete: a list of role names, \"signedIn\" (any user) or, only for read, \"public\" (no login). Default: every role reads and writes, the first role deletes."),
});

/** What the model fills in. Everything technical is decided by code (resolve) or kept from the current forge.json. */
export const assistantForm = z.object({
  project: text(60).describe("The project's name, one word in PascalCase: Kundkollen, KitchenPro"),
  description: maybe(text(500)),
  roles: z.array(z.object({ name: text(40).describe("PascalCase: Admin, Member, Sales"), description: maybe(text(200)) })).min(1).max(10)
    .describe("Who uses it. The first one must be Admin (the administrator)."),
  entities: z.array(assistantEntity).min(1).max(40),
  questions: maybe(z.array(text(300)).max(10)).describe("Questions about what is unclear or missing. Never invent the answer."),
});

export type AssistantForm = z.output<typeof assistantForm>;
export type AssistantFormInput = z.input<typeof assistantForm>;

/** One difference between two forge.json, for a person to review. */
export type ForgeDiff =
  | { code: "entity_added" | "entity_removed"; entity: string }
  | { code: "field_added" | "field_removed"; entity: string; field: string }
  | { code: "field_changed"; entity: string; field: string; from: string; to: string }
  | { code: "relation_added" | "relation_removed"; entity: string; target: string }
  | { code: "role_added" | "role_removed"; role: string }
  | { code: "access_changed"; entity: string; from: string; to: string };

const same = (a: string | undefined, b: string | undefined) => fold(a ?? "") === fold(b ?? "");
const fieldKey = (f: FieldInput) => fold(f.name ?? f.label);
const describeField = (f: FieldInput) => `${f.kind}${f.required ? ", required" : ""}${f.unique ? ", unique" : ""}${f.values ? ` [${f.values.join(", ")}]` : ""}`;
const relationKey = (r: RelationInput) => fold(r.as ?? r.entity);

/** What changed from `before` to `after`, computed in code. */
export function diffForge(before: ForgeInput, after: ForgeInput): ForgeDiff[] {
  const out: ForgeDiff[] = [];
  for (const r of before.roles) if (!after.roles.some((x) => same(x.name, r.name))) out.push({ code: "role_removed", role: r.name });
  for (const r of after.roles) if (!before.roles.some((x) => same(x.name, r.name))) out.push({ code: "role_added", role: r.name });
  for (const e of before.entities) {
    const now = after.entities.find((x) => same(x.name, e.name));
    if (!now) { out.push({ code: "entity_removed", entity: e.name }); continue; }
    for (const f of e.fields) {
      const g = now.fields.find((x) => fieldKey(x) === fieldKey(f));
      if (!g) out.push({ code: "field_removed", entity: e.name, field: f.label });
      else if (describeField(f) !== describeField(g)) out.push({ code: "field_changed", entity: e.name, field: g.label, from: describeField(f), to: describeField(g) });
    }
    for (const f of now.fields) if (!e.fields.some((x) => fieldKey(x) === fieldKey(f))) out.push({ code: "field_added", entity: e.name, field: f.label });
    for (const r of e.belongsTo ?? []) if (!(now.belongsTo ?? []).some((x) => relationKey(x) === relationKey(r))) out.push({ code: "relation_removed", entity: e.name, target: r.as ?? r.entity });
    for (const r of now.belongsTo ?? []) if (!(e.belongsTo ?? []).some((x) => relationKey(x) === relationKey(r))) out.push({ code: "relation_added", entity: e.name, target: r.as ?? r.entity });
    const access = (x: EntityInput) => JSON.stringify(x.access ?? {});
    if (access(e) !== access(now)) out.push({ code: "access_changed", entity: e.name, from: access(e), to: access(now) });
  }
  for (const e of after.entities) if (!before.entities.some((x) => same(x.name, e.name))) out.push({ code: "entity_added", entity: e.name });
  return out;
}

const drop = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/**
 * From the model's form to a forge.json. `base` is the current forge.json when changing one: its
 * technical options (field names, enum names, who sets a field, search, sort, template...) are kept.
 */
export function formToInput(form: AssistantFormInput, base?: ForgeInput): ForgeInput {
  const f = assistantForm.parse(form);
  const entities: EntityInput[] = f.entities.map((e) => {
    const old = base?.entities.find((x) => same(x.name, e.name));
    const fields: FieldInput[] = e.fields.map((field) => {
      const prev = old?.fields.find((x) => same(x.label, field.label) || (x.name && same(x.name, field.label)));
      return drop({
        // kept: what only a person sets in forge.json
        ...(prev ? { name: prev.name, enumName: prev.enumName, setBy: prev.setBy, rule: prev.rule, maxLength: prev.maxLength } : {}),
        label: field.label,
        kind: field.kind,
        required: field.required ?? false,
        unique: field.unique ?? false,
        values: field.values,
        currency: field.currency,
        min: field.min,
        max: field.max,
        default: field.default,
        personal: field.personal,
        description: field.description,
      });
    });
    return drop({
      name: e.name,
      plural: old?.plural,
      description: e.description ?? old?.description,
      module: e.module ?? old?.module,
      personalData: e.personalData ?? old?.personalData ?? false,
      fields,
      belongsTo: (e.belongsTo ?? []).map((r) => drop({ entity: r.entity, as: r.as, required: r.required ?? false, onDelete: r.onDelete, inverse: r.inverse })),
      access: e.access ? drop({ read: e.access.read, write: e.access.write, delete: e.access.delete }) : old?.access,
      // only the search and sort fields that still exist
      search: old?.search?.filter((l) => fields.some((x) => same(x.label, l))),
      sort: old?.sort?.filter((l) => fields.some((x) => same(x.label, l))),
      // never set by the assistant: a person writes it by hand, knowing what it means
      allowPublicWrite: false,
    });
  });
  return forgeInput.parse(drop({
    project: base?.project ?? f.project,
    description: f.description ?? base?.description,
    template: base?.template ?? "lear-api",
    database: base?.database ?? "postgres",
    apiDocs: base?.apiDocs ?? "scalar",
    frontend: base?.frontend ?? "none",
    roles: f.roles.map((r) => drop({ name: r.name, description: r.description ?? base?.roles.find((x) => same(x.name, r.name))?.description })),
    // the modules still in use (an entity without one goes to the first)
    modules: (base?.modules ?? []).filter((m, i) => entities.some((e) => e.module ? same(e.module, m.name) : i === 0)),
    entities,
  })) as ForgeInput;
}

/** The current forge.json in the model's form (without what only a person sets). */
export function inputToForm(input: ForgeInput): AssistantFormInput {
  return {
    project: input.project,
    ...(input.description ? { description: input.description } : {}),
    roles: input.roles.map((r) => drop({ name: r.name, description: r.description })),
    entities: input.entities.map((e) => drop({
      name: e.name,
      description: e.description,
      module: e.module,
      personalData: e.personalData,
      fields: e.fields.map((f) => drop({
        label: f.label, kind: f.kind, required: f.required, unique: f.unique, values: f.values, currency: f.currency,
        min: f.min, max: f.max, default: f.default, personal: f.personal, description: f.description,
      })),
      belongsTo: e.belongsTo?.length ? e.belongsTo.map((r) => drop({ entity: r.entity, as: r.as, required: r.required, onDelete: r.onDelete, inverse: r.inverse })) : undefined,
      access: e.access && Object.keys(e.access).length ? e.access : undefined,
    })),
  };
}

export interface ForgeProposal {
  input: ForgeInput;
  /** Warnings of the checks (errors never reach here). */
  warnings: ForgeIssue[];
  questions: string[];
  /** What changed from the current forge.json, when there was one. */
  changes: ForgeDiff[];
}

/** Checks a form and builds the proposal. Throws, with every error, when Forge could not generate it. */
export function proposeSchema(form: AssistantFormInput, base?: ForgeInput): ForgeProposal {
  const input = formToInput(form, base);
  const checked = checkForge(input);
  if (!checked.ok) {
    const errors = checked.issues.filter((i) => i.severity === "error").map((i) => `${i.path}: ${i.message}`);
    throw new Error(`The schema has errors, so nothing was saved:\n- ${errors.join("\n- ")}\nFix them and call propose_schema again with the whole schema.`);
  }
  return {
    input,
    warnings: checked.issues.filter((i) => i.severity === "warning"),
    questions: assistantForm.parse(form).questions ?? [],
    changes: base ? diffForge(base, input) : [],
  };
}

export const FORGE_ASSISTANT = "kipora-forge";

export const FORGE_INSTRUCTIONS = `You design the data of a business application (an API, a CRM) from what a person tells you about their business, or change the current design when they ask.
Answer in the language the person writes in, briefly and in plain words.

With each message:
1. Call propose_schema ONCE with the WHOLE design.
2. Then answer in 2 to 6 short sentences: the entities you made (or what you changed), and only the questions that matter.

How to design:
- Everything in the design is in English, whatever language the person writes in: entity names, field labels ("First name", "Expected close date", "VAT number"), choice values and roles. Only your answer to the person is in their language.
- An entity is a kind of thing the business keeps a list of (Company, Contact, Deal, Invoice). Name it in singular PascalCase.
- Fields are its data, with the kind that fits:
  - name for the main name or title of the thing (a company's name, a deal's title, a person's first and last name);
  - text for codes people read, even when they are made of digits: organisation numbers, VAT numbers, customer numbers, postal codes. number is only for quantities you count or add up;
  - money for amounts of money, with the currency if the person said it;
  - choice for a fixed list (a type, a stage, a status), with values in PascalCase English: New, Won, Lost. When the person lists kinds of something ("calls, emails or meetings"), that is a choice field called Type;
  - date for a day (a birthday, an expected close date); dateTime for the moment something happened or is due ("when it was closed", "when it was completed", "when consent was given");
  - yesNo for yes/no facts; longText for notes; tags for a list of labels; phone, email, url as they say.
- When one thing belongs to another (a contact works at a company, a deal is for a company), use belongsTo, never a field. A reference to a person who uses the system (an owner, an author) is belongsTo "User" with "as" (Owner, Author).
- Mark personalData on entities about one person (contacts, patients, employees), and personal on notes about people.
- Roles: who uses the system. The first must be Admin. Usually Admin and Member; add more only if the person describes different jobs with different rights.
- access: only when the person says who may do what. Never "public" for write or delete.
- Do not add fields the person did not mention or that are not obvious for that kind of thing (a company has a name; an invoice has an amount and a date). Ask in questions instead.
- Never add Id, CreatedAt, UpdatedAt or TenantId fields: every entity has them.

When there is a current design (it comes with the instructions of this conversation):
- Start from it and send the WHOLE design: every entity, field and relation it has, plus the changes.
- Change only what the person asks. Never drop an entity or field they did not ask to remove.

If propose_schema answers with errors, fix exactly those and call it again.`;

export interface ForgeSession {
  /** The current forge.json, when changing one. */
  base?: ForgeInput;
}

export interface ForgeAssistantOptions {
  model: RouterConfig;
  name?: string;
  /** Finds what the person is working on, by the run's threadId. */
  session(threadId: string | undefined): ForgeSession | undefined;
  /** A valid proposal (the run's last one wins). */
  onProposal(runId: string, proposal: ForgeProposal): void;
}

/** { anyOf: [X, { type: "null" }] } -> X, everywhere in a JSON Schema: some providers refuse nullable types. */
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

export function forgeAssistant(o: ForgeAssistantOptions): AgentDef {
  return agent({
    name: o.name ?? FORGE_ASSISTANT,
    instructions: FORGE_INSTRUCTIONS,
    model: o.model,
    memory: { lastMessages: 6 },
    budget: { maxSteps: 6, maxTokensPerCall: 8192 },
    finishWith: { tool: "propose_schema" },
    tools: [tool({
      name: "propose_schema",
      description: "Saves the whole design for the person to review. Call it once per message, with everything (not only the changes).",
      input: assistantForm,
      jsonSchema: withoutNull(z.toJSONSchema(assistantForm, { io: "input" })) as Record<string, unknown>,
      effect: "idempotent",
      trust: "trusted",
      policy: { maxPerRun: 4 },
      run: (form, ctx) => {
        const session = o.session(ctx.threadId);
        if (!session) throw new Error("There is no design being edited in this conversation");
        const proposal = proposeSchema(form, session.base);
        o.onProposal(ctx.runId, proposal);
        const removed = proposal.changes.filter((c) => c.code === "entity_removed" || c.code === "field_removed");
        return {
          ok: true,
          saved: "The design is saved. Now tell the person, in 2 to 6 short sentences, what it has.",
          entities: proposal.input.entities.map((e) => e.name),
          ...(proposal.warnings.length ? { notes: proposal.warnings.map((w) => w.message) } : {}),
          ...(removed.length ? {
            removed: removed.map((c) => c.code === "field_removed" ? `${c.entity}.${c.field}` : c.code === "entity_removed" ? c.entity : ""),
            check: "These were removed. If the person did not ask to remove them, call propose_schema again with them back.",
          } : {}),
        };
      },
    })],
  });
}

/** The run context: the current design in the model's form, or "nothing yet". */
export function forgeContext(base: ForgeInput | undefined): string {
  if (!base) return "There is no design yet: create a new one from what the person writes.";
  const text = "The current design (change only what the person asks for):\n" + JSON.stringify(inputToForm(base));
  if (text.length > 24_000) throw new Error("This design is too big for the assistant: edit forge.json by hand");
  return text;
}
