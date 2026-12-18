import { z } from "zod";

/**
 * The simple form: what a person (or a model) writes to describe an API. Business words only:
 * "phone", "money", "belongs to Company", "Admin can delete". Every technical decision
 * (C# types, lengths, indexes, policies, foreign keys) is taken later, in code, by resolve().
 */

/** Business kinds of field. Each one maps to exactly one C# type and one set of rules. */
export const FIELD_KINDS = [
  "name", "text", "longText", "email", "phone", "url", "slug",
  "money", "number", "decimal", "yesNo", "date", "dateTime", "choice", "tags",
] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

/** Who fills a field: the user in a form, the system (a timestamp, a status) or an integration. */
export const SET_BY = ["user", "system", "integration"] as const;

export const DELETE_RULES = ["restrict", "setNull", "cascade"] as const;

const label = z.string().trim().min(1).max(80);

export const fieldInput = z.object({
  label,
  kind: z.enum(FIELD_KINDS),
  /** The C# name when the label does not give the right one. */
  name: z.string().trim().min(1).max(60).optional(),
  required: z.boolean().default(false),
  maxLength: z.number().int().positive().max(100_000).optional(),
  /** Unique within one tenant (company): two tenants may both have "acme". */
  unique: z.boolean().default(false),
  /** For kind "choice": the options, in order. */
  values: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
  /** For kind "choice": the C# enum name. Default: entity + field (DealStage). */
  enumName: z.string().trim().min(1).max(60).optional(),
  /** For kind "money": ISO currency, added to the name (Value + SEK -> ValueSek). */
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  /** A rule in words ("exactly 10 digits"). Kept as a comment and a TODO for the validator. */
  rule: z.string().trim().max(200).optional(),
  description: z.string().trim().max(300).optional(),
  setBy: z.enum(SET_BY).default("user"),
  /** Personal data (GDPR). Email and phone always are; a personal entity's texts are too. */
  personal: z.boolean().optional(),
});
export type FieldInput = z.input<typeof fieldInput>;

export const relationInput = z.object({
  /** The entity this one points at, or "User" for a user of the API. */
  entity: z.string().trim().min(1).max(60),
  /** The name of the reference when it is not the entity's name (Owner -> OwnerId). */
  as: z.string().trim().min(1).max(60).optional(),
  required: z.boolean().default(false),
  /** What happens to this row when the other one is deleted. Default: deleting is refused. */
  onDelete: z.enum(DELETE_RULES).optional(),
  /** The collection on the other side, when you want one (Company.Contacts). */
  inverse: z.string().trim().min(1).max(60).optional(),
});
export type RelationInput = z.input<typeof relationInput>;

/** A list of role names, "public" (no login) or "signedIn" (any logged-in user). */
const audience = z.union([z.array(z.string().trim().min(1).max(40)).min(1), z.literal("public"), z.literal("signedIn")]);

export const entityInput = z.object({
  name: z.string().trim().min(1).max(60),
  /** Default: an English plural of the name (Company -> Companies). */
  plural: z.string().trim().min(1).max(60).optional(),
  description: z.string().trim().max(300).optional(),
  module: z.string().trim().min(1).max(40).optional(),
  /** Everything about a person: personal data (GDPR), anonymised on request. */
  personalData: z.boolean().default(false),
  fields: z.array(fieldInput).max(60),
  belongsTo: z.array(relationInput).max(20).default([]),
  /** Default: every role may read and write, and only the first role may delete. */
  access: z.object({ read: audience.optional(), write: audience.optional(), delete: audience.optional() }).default({}),
  /** Field labels to search in. Default: the name, text and email fields. */
  search: z.array(z.string().trim().min(1)).optional(),
  /** Field labels the list may be sorted by. Default: names, dates and creation time. */
  sort: z.array(z.string().trim().min(1)).optional(),
  /** Must be set to let people without a login create, change or delete. Never set by the assistant. */
  allowPublicWrite: z.boolean().default(false),
});
export type EntityInput = z.input<typeof entityInput>;

export const forgeInput = z.object({
  /** The project name, used as the root namespace (Kundkollen -> Kundkollen.Api). */
  project: z.string().trim().min(1).max(60),
  description: z.string().trim().max(500).optional(),
  /** The template pack used to generate. */
  template: z.string().trim().min(1).max(40).default("lear-api"),
  database: z.enum(["postgres", "sqlserver"]).default("postgres"),
  /** The page that shows the API's documentation: Scalar, Swagger UI, or none. Chosen when the project is created. */
  apiDocs: z.enum(["scalar", "swagger", "none"]).default("scalar"),
  /** Screens for people who do not program: none (only the API), or a Razor Pages web project that calls the API. */
  frontend: z.enum(["none", "razorPages"]).default("none"),
  roles: z.array(z.object({ name: z.string().trim().min(1).max(40), description: z.string().trim().max(200).optional() })).max(10),
  modules: z.array(z.object({
    name: z.string().trim().min(1).max(40),
    description: z.string().trim().max(200).optional(),
    /** Other modules this one may use. Relations add these automatically. */
    uses: z.array(z.string().trim().min(1)).default([]),
  })).default([]),
  entities: z.array(entityInput).max(40),
});
export type ForgeInput = z.input<typeof forgeInput>;
export type ForgeForm = z.output<typeof forgeInput>;
