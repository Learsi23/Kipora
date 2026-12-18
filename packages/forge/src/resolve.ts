import { forgeInput, type FieldKind, type ForgeForm, SET_BY, DELETE_RULES } from "./schema.ts";
import { CSHARP_KEYWORDS, fold, isIdentifier, kebab, pascal, plural, snake } from "./names.ts";

/**
 * From the simple form to the full schema. Every technical decision is taken here, always
 * the same way, and every mistake the form can hold is reported as an issue with a code.
 * The templates (step F2) only ever see a project that passed these checks.
 */

export type Severity = "error" | "warning";

export interface ForgeIssue {
  /** A stable code (unknown_entity, personal_public...) that a UI can translate. */
  code: string;
  severity: Severity;
  /** Where it is: "entities[2].fields[1]". */
  path: string;
  message: string;
}

export type Access =
  | { kind: "public" }
  | { kind: "signedIn" }
  | { kind: "policy"; policy: string; roles: string[] };

export interface ResolvedEnum {
  name: string;
  members: { name: string; label: string }[];
}

export interface ResolvedField {
  name: string;
  label: string;
  kind: FieldKind;
  /** The C# type without the "?": string, decimal, DealStage, List<string>... */
  csType: string;
  nullable: boolean;
  /** Required in the create and update requests (and "required" on the entity). */
  required: boolean;
  /** False for fields the system or an integration fills: they are not in the requests. */
  inRequest: boolean;
  setBy: (typeof SET_BY)[number];
  maxLength?: number;
  /** For decimal columns: [precision, scale]. */
  precision?: [number, number];
  unique: boolean;
  enum?: ResolvedEnum;
  /** For a slug: the field it is computed from. */
  slugFrom?: string;
  /** C# literal for the default value: "false", "0m", "DealStage.New"... */
  defaultValue?: string;
  min?: number;
  max?: number;
  rule?: string;
  description?: string;
  personal: boolean;
  searchable: boolean;
  sortable: boolean;
}

export interface ResolvedRelation {
  /** The navigation property (Company), or for a user only the id (Owner -> OwnerId). */
  name: string;
  foreignKey: string;
  target: string;
  toUser: boolean;
  /** False for references to users: the user entity belongs to the Identity module. */
  navigation: boolean;
  required: boolean;
  onDelete: (typeof DELETE_RULES)[number];
  inverse?: string;
}

export interface ResolvedIndex {
  fields: string[];
  unique: boolean;
  /** Unique indexes skip soft-deleted rows, and nullable columns also skip nulls. */
  filter?: { notDeleted: true; notNull?: string };
}

export interface ResolvedEntity {
  name: string;
  plural: string;
  table: string;
  route: string;
  module: string;
  description?: string;
  personalData: boolean;
  fields: ResolvedField[];
  relations: ResolvedRelation[];
  /** Collections other entities asked for (Company.Contacts). */
  collections: { name: string; entity: string }[];
  access: { read: Access; write: Access; delete: Access };
  indexes: ResolvedIndex[];
  /** Pointed at by another entity: it gets an alternate key (TenantId, Id) for composite foreign keys. */
  referenced: boolean;
  allowPublicWrite: boolean;
}

export interface ForgeProject {
  project: string;
  namespace: string;
  description?: string;
  template: string;
  database: "postgres" | "sqlserver";
  apiDocs: "scalar" | "swagger" | "none";
  frontend: "none" | "razorPages";
  roles: { name: string; description?: string }[];
  policies: { name: string; roles: string[] }[];
  modules: { name: string; description?: string; uses: string[] }[];
  entities: ResolvedEntity[];
}

export interface ResolveResult {
  /** Null when there is at least one error. */
  project: ForgeProject | null;
  issues: ForgeIssue[];
  /** The form after zod defaults, when it parsed. */
  form: ForgeForm | null;
}

/** Names the template already uses: an entity with one of these would collide. */
export const RESERVED_ENTITIES: ReadonlySet<string> = new Set([
  "User", "ApplicationUser", "Role", "ApplicationRole", "Tenant", "TenantSettings", "RefreshToken", "ApiKey",
  "AuditEvent", "MediaFile", "Address", "TaxRate", "Program", "AppDbContext", "Result", "Error",
]);

/** Columns every entity already has through AuditableEntity. */
export const RESERVED_FIELDS: ReadonlySet<string> = new Set([
  "Id", "TenantId", "CreatedAt", "CreatedBy", "UpdatedAt", "UpdatedBy", "DeletedAt", "DeletedBy",
]);

export const RESERVED_MODULES: ReadonlySet<string> = new Set(["Identity", "Shared"]);

const DEFAULT_MODULE = "Main";

const TEXT_KINDS: ReadonlySet<FieldKind> = new Set(["name", "text", "longText", "email", "phone", "url", "slug"]);
const PERSONAL_KINDS: ReadonlySet<FieldKind> = new Set(["name", "text", "longText", "email", "phone", "url", "tags"]);

const DEFAULT_LENGTH: Partial<Record<FieldKind, number>> = {
  name: 200, text: 200, longText: 4000, email: 254, phone: 32, url: 2048, slug: 220,
};

/** Words that mean money. A field with one of them must be kind "money", never a plain number. */
const MONEY_WORDS = /\b(price|cost|amount|fee|total|salary|budget|value|revenue|precio|coste|costo|importe|tarifa|valor|sueldo|pris|belopp|kostnad)\b/;

function csTypeOf(kind: FieldKind, enumName?: string): string {
  switch (kind) {
    case "money": case "decimal": return "decimal";
    case "number": return "int";
    case "yesNo": return "bool";
    case "date": return "DateOnly";
    case "dateTime": return "DateTimeOffset";
    case "choice": return enumName ?? "string";
    case "tags": return "List<string>";
    default: return "string";
  }
}

function policyName(roles: string[]): string {
  return roles.length === 1 ? `${roles[0]}Only` : roles.join("Or");
}

/** Matches what a person wrote ("org number", "OrgNumber") against a field. */
function sameField(written: string, field: { name: string; label: string }): boolean {
  return fold(written) === fold(field.label) || pascal(written) === field.name;
}

export function resolveProject(input: unknown): ResolveResult {
  const issues: ForgeIssue[] = [];
  const add = (severity: Severity, code: string, path: string, message: string) => issues.push({ code, severity, path, message });

  const parsed = forgeInput.safeParse(input);
  if (!parsed.success) {
    for (const i of parsed.error.issues) add("error", "invalid_form", i.path.join("."), i.message);
    return { project: null, issues, form: null };
  }
  const form = parsed.data;

  // ---------- project and roles ----------
  const project = pascal(form.project);
  if (!isIdentifier(project)) add("error", "invalid_name", "project", `"${form.project}" does not give a valid C# name.`);

  if (form.roles.length === 0) add("error", "no_roles", "roles", "Add at least one role (for example Admin).");
  const roles = form.roles.map((r, i) => {
    const name = pascal(r.name);
    if (!isIdentifier(name)) add("error", "invalid_name", `roles[${i}]`, `"${r.name}" does not give a valid role name.`);
    return { name, description: r.description };
  });
  const roleNames = roles.map((r) => r.name);
  roleNames.forEach((n, i) => {
    if (roleNames.indexOf(n) !== i) add("error", "duplicate_role", `roles[${i}]`, `The role ${n} is listed twice.`);
  });

  // ---------- entity names first: relations need them all ----------
  const entityNames = form.entities.map((e) => pascal(e.name));
  const seenEntity = new Map<string, number>();
  form.entities.forEach((e, i) => {
    const name = entityNames[i]!;
    const path = `entities[${i}]`;
    if (!isIdentifier(name)) add("error", "invalid_name", path, `"${e.name}" does not give a valid C# name.`);
    else if (CSHARP_KEYWORDS.has(name.toLowerCase())) add("error", "csharp_keyword", path, `${name} is a C# keyword.`);
    if (RESERVED_ENTITIES.has(name)) {
      add("error", "reserved_entity", path, `${name} already exists in the template. Pick another name (for example Customer${name === "User" ? "" : name}).`);
    }
    if (seenEntity.has(name)) add("error", "duplicate_entity", path, `There are two entities called ${name}.`);
    seenEntity.set(name, i);
  });
  const known = new Set(entityNames);

  // ---------- each entity ----------
  const resolveAudience = (a: string[] | "public" | "signedIn" | undefined, fallback: string[], path: string): Access => {
    if (a === "public") return { kind: "public" };
    if (a === "signedIn") return { kind: "signedIn" };
    const list = (a ?? fallback).map(pascal);
    for (const r of list) {
      if (!roleNames.includes(r)) add("error", "unknown_role", path, `There is no role ${r}. Roles: ${roleNames.join(", ") || "none"}.`);
    }
    const ordered = roleNames.filter((r) => list.includes(r));
    return { kind: "policy", policy: policyName(ordered.length ? ordered : list), roles: ordered.length ? ordered : list };
  };

  const entities: ResolvedEntity[] = form.entities.map((e, ei) => {
    const name = entityNames[ei]!;
    const path = `entities[${ei}]`;
    const pluralName = pascal(e.plural ?? plural(name));
    let personalData = e.personalData;

    if (e.fields.length === 0) add("error", "empty_entity", path, `${name} has no fields.`);

    // fields
    const fields: ResolvedField[] = [];
    e.fields.forEach((f, fi) => {
      const fpath = `${path}.fields[${fi}]`;
      let fname = pascal(f.name ?? f.label);
      if (f.kind === "money" && f.currency) {
        const suffix = pascal(f.currency.toLowerCase());
        if (!fname.endsWith(suffix)) fname += suffix;
      }
      if (!isIdentifier(fname)) add("error", "invalid_name", fpath, `"${f.label}" does not give a valid C# name.`);
      else if (CSHARP_KEYWORDS.has(fname.toLowerCase())) add("error", "csharp_keyword", fpath, `${fname} is a C# keyword: rename the field.`);
      if (RESERVED_FIELDS.has(fname)) add("error", "reserved_field", fpath, `${fname} already exists on every entity (it comes from AuditableEntity).`);
      if (fname === name) add("error", "member_named_like_entity", fpath, `A field cannot be called like its entity (${name}) in C#.`);

      const folded = fold(f.label);
      if ((f.kind === "number" || f.kind === "decimal") && MONEY_WORDS.test(folded)) {
        add("error", "money_as_number", fpath, `"${f.label}" looks like money: use kind "money" (decimal(12,2)), never a plain number.`);
      }

      // options that do not apply to this kind
      const ignored: string[] = [];
      if (f.maxLength !== undefined && !TEXT_KINDS.has(f.kind)) ignored.push("maxLength");
      if (f.values && f.kind !== "choice") ignored.push("values");
      if (f.enumName && f.kind !== "choice") ignored.push("enumName");
      if (f.currency && f.kind !== "money") ignored.push("currency");
      if ((f.min !== undefined || f.max !== undefined) && !["money", "number", "decimal"].includes(f.kind)) ignored.push("min/max");
      if (ignored.length) add("warning", "ignored_option", fpath, `${ignored.join(", ")} do not apply to a ${f.kind} field and are ignored.`);
      if (f.min !== undefined && f.max !== undefined && f.min > f.max) add("error", "min_greater_than_max", fpath, `min (${f.min}) is greater than max (${f.max}).`);

      // choice
      let resolvedEnum: ResolvedEnum | undefined;
      if (f.kind === "choice") {
        const values = f.values ?? [];
        if (values.length < 2) add("error", "choice_without_values", fpath, `"${f.label}" is a choice: give at least two values.`);
        const members = values.map((v) => ({ name: pascal(v), label: v }));
        members.forEach((m, mi) => {
          if (!isIdentifier(m.name)) add("error", "invalid_name", `${fpath}.values[${mi}]`, `"${m.label}" does not give a valid C# name.`);
          if (members.findIndex((x) => x.name === m.name) !== mi) add("error", "duplicate_value", `${fpath}.values[${mi}]`, `The value ${m.name} is listed twice.`);
        });
        resolvedEnum = { name: pascal(f.enumName ?? `${name}${fname}`), members };
      }

      if (f.unique && (f.kind === "tags" || f.kind === "longText" || f.kind === "yesNo")) {
        add("error", "unique_not_allowed", fpath, `A ${f.kind} field cannot be unique.`);
      }

      // default value
      let defaultValue: string | undefined;
      if (f.default !== undefined) {
        const d = f.default;
        if (f.kind === "choice" && resolvedEnum) {
          const m = resolvedEnum.members.find((x) => x.name === pascal(String(d)));
          if (!m) add("error", "default_not_in_values", fpath, `The default "${d}" is not one of the values.`);
          else defaultValue = `${resolvedEnum.name}.${m.name}`;
        } else if (f.kind === "yesNo" && typeof d === "boolean") defaultValue = String(d);
        else if ((f.kind === "money" || f.kind === "decimal") && typeof d === "number") defaultValue = `${d}m`;
        else if (f.kind === "number" && Number.isInteger(d)) defaultValue = String(d);
        else if (TEXT_KINDS.has(f.kind) && typeof d === "string") defaultValue = JSON.stringify(d);
        else add("error", "invalid_default", fpath, `The default ${JSON.stringify(d)} does not fit a ${f.kind} field.`);
      }
      if (f.kind === "yesNo" && defaultValue === undefined) defaultValue = "false";

      const inRequest = f.setBy === "user" && f.kind !== "slug";
      if (f.required && f.setBy !== "user") {
        add("warning", "required_set_by_system", fpath, `"${f.label}" is filled by the ${f.setBy}, so it is not required in requests.`);
      }

      const valueType = !["string", "List<string>"].includes(csTypeOf(f.kind)) || f.kind === "choice";
      const nullable = f.kind === "tags" ? false
        : f.kind === "yesNo" ? false
        : f.kind === "slug" ? false
        : valueType ? !(f.required || defaultValue !== undefined)
        : !f.required;

      let personal = f.personal ?? (f.kind === "email" || f.kind === "phone" || (personalData && PERSONAL_KINDS.has(f.kind)));
      // An email or a phone (also when the design marks it personal itself) means the entity is about a person.
      if (personal && !personalData && (f.kind === "email" || f.kind === "phone")) {
        add("warning", "personal_marked", fpath, `"${f.label}" is personal data, so ${name} is now marked as holding personal data.`);
        personalData = true;
      }
      if (f.personal === false && (f.kind === "email" || f.kind === "phone")) personal = false;

      let maxLength = TEXT_KINDS.has(f.kind) ? (f.maxLength ?? DEFAULT_LENGTH[f.kind]) : undefined;
      if (f.kind === "choice" && resolvedEnum) {
        const longest = Math.max(1, ...resolvedEnum.members.map((m) => m.name.length));
        maxLength = Math.max(16, Math.ceil(longest / 16) * 16);
      }

      fields.push({
        name: fname,
        label: f.label,
        kind: f.kind,
        csType: csTypeOf(f.kind, resolvedEnum?.name),
        nullable,
        required: f.required && inRequest,
        inRequest,
        setBy: f.setBy,
        maxLength,
        precision: f.kind === "money" ? [12, 2] : f.kind === "decimal" ? [18, 4] : undefined,
        unique: f.unique || f.kind === "slug",
        enum: resolvedEnum,
        defaultValue,
        min: f.min ?? (f.kind === "money" ? 0 : undefined),
        max: f.max,
        rule: f.rule,
        description: f.description,
        personal,
        searchable: false,
        sortable: false,
      });
    });

    // a personal entity's texts are personal, also the ones that came before the email that marked it
    if (personalData) {
      e.fields.forEach((f, fi) => {
        const rf = fields[fi];
        if (rf && f.personal === undefined && PERSONAL_KINDS.has(f.kind)) rf.personal = true;
      });
    }

    // duplicates after naming
    fields.forEach((f, fi) => {
      if (fields.findIndex((x) => x.name === f.name) !== fi) add("error", "duplicate_field", `${path}.fields[${fi}]`, `${name} has two fields called ${f.name}.`);
    });

    // slug
    for (const [fi, f] of fields.entries()) {
      if (f.kind !== "slug") continue;
      const source = fields.find((x) => x.kind === "name");
      if (!source) add("error", "slug_without_name", `${path}.fields[${fi}]`, `A slug is computed from a name field, and ${name} has none.`);
      else f.slugFrom = source.name;
    }

    // relations
    const relations: ResolvedRelation[] = e.belongsTo.map((r, ri) => {
      const rpath = `${path}.belongsTo[${ri}]`;
      const target = pascal(r.entity);
      const toUser = target === "User" || target === "ApplicationUser";
      if (!toUser && !known.has(target)) {
        add("error", "unknown_entity", rpath, `${name} belongs to ${target}, but there is no entity ${target}. Entities: ${entityNames.join(", ")}.`);
      }
      const rname = pascal(r.as ?? (toUser ? "User" : target));
      const onDelete = r.onDelete ?? "restrict";
      if (onDelete === "setNull" && r.required) add("error", "set_null_required", rpath, `A required reference cannot be emptied when ${target} is deleted: use restrict or cascade.`);
      if (onDelete === "cascade") add("warning", "cascade_delete", rpath, `Deleting a ${target} will also delete its ${pluralName}. Check that this is what you want.`);
      if (toUser && r.inverse) add("warning", "ignored_option", rpath, "A user cannot have a collection of rows from another module: inverse is ignored.");
      return {
        name: rname,
        foreignKey: `${rname}Id`,
        target: toUser ? "User" : target,
        toUser,
        navigation: !toUser,
        required: r.required,
        onDelete,
        inverse: toUser || !r.inverse ? undefined : pascal(r.inverse),
      };
    });

    const members = [...fields.map((f) => f.name)];
    relations.forEach((r, ri) => {
      for (const m of r.navigation ? [r.name, r.foreignKey] : [r.foreignKey]) {
        if (members.includes(m) || RESERVED_FIELDS.has(m) || m === name) {
          add("error", "duplicate_member", `${path}.belongsTo[${ri}]`, `${name} already has a member called ${m}: use "as" to give the reference another name.`);
        }
        members.push(m);
      }
    });

    // search and sort
    const pick = (list: string[] | undefined, key: "search" | "sort") => {
      if (!list) return;
      list.forEach((w, wi) => {
        if (key === "sort" && fold(w) === "createdat") return;
        const f = fields.find((x) => sameField(w, x));
        if (!f) add("error", "unknown_field", `${path}.${key}[${wi}]`, `${name} has no field "${w}".`);
        else if (key === "search" && !TEXT_KINDS.has(f.kind)) add("error", "not_searchable", `${path}.search[${wi}]`, `Only text fields can be searched, and ${f.name} is ${f.kind}.`);
        else if (key === "search") f.searchable = true;
        else if (f.kind === "tags") add("error", "not_sortable", `${path}.sort[${wi}]`, `A list of tags cannot be sorted.`);
        else f.sortable = true;
      });
    };
    pick(e.search, "search");
    pick(e.sort, "sort");
    if (!e.search) for (const f of fields) f.searchable = ["name", "text", "email"].includes(f.kind) && f.setBy === "user";
    if (!e.sort) for (const f of fields) f.sortable = ["name", "date", "dateTime", "money", "number"].includes(f.kind);

    // access
    const access = {
      read: resolveAudience(e.access.read, roleNames, `${path}.access.read`),
      write: resolveAudience(e.access.write, roleNames, `${path}.access.write`),
      delete: resolveAudience(e.access.delete, roleNames.slice(0, 1), `${path}.access.delete`),
    };
    if (access.read.kind === "public" && personalData) {
      add("error", "personal_public", `${path}.access.read`, `${name} holds personal data, so it cannot be read without a login.`);
    }
    for (const k of ["write", "delete"] as const) {
      if (access[k].kind === "public" && !e.allowPublicWrite) {
        add("error", "public_write", `${path}.access.${k}`, `Anyone without a login could ${k === "write" ? "create and change" : "delete"} ${pluralName}. Set allowPublicWrite only if you really want that.`);
      }
    }

    // indexes
    const indexes: ResolvedIndex[] = [];
    for (const f of fields) {
      if (!f.unique) continue;
      indexes.push({ fields: ["TenantId", f.name], unique: true, filter: f.nullable ? { notDeleted: true, notNull: snake(f.name) } : { notDeleted: true } });
    }
    for (const r of relations) indexes.push({ fields: ["TenantId", r.foreignKey], unique: false });

    return {
      name,
      plural: pluralName,
      table: snake(pluralName),
      route: `/api/${kebab(pluralName)}`,
      module: pascal(e.module ?? form.modules[0]?.name ?? DEFAULT_MODULE),
      description: e.description,
      personalData,
      fields,
      relations,
      collections: [],
      access,
      indexes,
      referenced: false,
      allowPublicWrite: e.allowPublicWrite,
    };
  });

  // plural / table collisions
  entities.forEach((e, i) => {
    const other = entities.findIndex((x) => x.table === e.table);
    if (other !== i && entityNames[other] !== e.name) add("error", "duplicate_entity", `entities[${i}]`, `${e.name} and ${entities[other]!.name} would share the table ${e.table}.`);
  });

  // inverse collections and referenced entities
  for (const e of entities) {
    for (const r of e.relations) {
      const target = entities.find((x) => x.name === r.target);
      if (!target) continue;
      target.referenced = true;
      if (!r.inverse) continue;
      const taken = [...target.fields.map((f) => f.name), ...target.relations.flatMap((x) => [x.name, x.foreignKey]), ...target.collections.map((c) => c.name)];
      if (taken.includes(r.inverse) || RESERVED_FIELDS.has(r.inverse)) {
        add("error", "duplicate_member", `entities[${entities.indexOf(e)}]`, `${target.name} already has a member called ${r.inverse}.`);
      } else target.collections.push({ name: r.inverse, entity: e.name });
    }
  }

  // ---------- modules ----------
  const moduleNames = [...new Set([...form.modules.map((m) => pascal(m.name)), ...entities.map((e) => e.module)])];
  const modules = moduleNames.map((n) => {
    const declared = form.modules.find((m) => pascal(m.name) === n);
    return { name: n, description: declared?.description, uses: new Set((declared?.uses ?? []).map(pascal)) };
  });
  modules.forEach((m, i) => {
    if (RESERVED_MODULES.has(m.name)) add("error", "reserved_module", `modules[${i}]`, `${m.name} is a module of the template already.`);
    for (const u of m.uses) if (!moduleNames.includes(u)) add("error", "unknown_module", `modules[${i}]`, `${m.name} uses ${u}, which does not exist.`);
  });
  for (const e of entities) {
    for (const r of e.relations) {
      const target = entities.find((x) => x.name === r.target);
      if (target && target.module !== e.module) modules.find((m) => m.name === e.module)!.uses.add(target.module);
    }
  }
  const cycle = findCycle(modules.map((m) => ({ name: m.name, uses: [...m.uses] })));
  if (cycle) add("error", "module_cycle", "modules", `The modules use each other in a circle: ${cycle.join(" -> ")}. One of them has to stop referencing the other.`);

  // ---------- policies ----------
  const policies = new Map<string, string[]>();
  for (const e of entities) for (const a of Object.values(e.access)) if (a.kind === "policy") policies.set(a.policy, a.roles);

  const hasErrors = issues.some((i) => i.severity === "error");
  return {
    form,
    issues,
    project: hasErrors ? null : {
      project,
      namespace: `${project}.Api`,
      description: form.description,
      template: form.template,
      database: form.database,
      apiDocs: form.apiDocs,
      frontend: form.frontend,
      roles,
      policies: [...policies].map(([name, r]) => ({ name, roles: r })),
      modules: modules.map((m) => ({ name: m.name, description: m.description, uses: [...m.uses].sort() })),
      entities,
    },
  };
}

/** A circle in the "uses" graph, as a list of module names, or null. */
function findCycle(modules: { name: string; uses: string[] }[]): string[] | null {
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];
  const visit = (n: string): string[] | null => {
    if (state.get(n) === "done") return null;
    if (state.get(n) === "visiting") return [...stack.slice(stack.indexOf(n)), n];
    state.set(n, "visiting");
    stack.push(n);
    for (const u of modules.find((m) => m.name === n)?.uses ?? []) {
      const c = visit(u);
      if (c) return c;
    }
    stack.pop();
    state.set(n, "done");
    return null;
  };
  for (const m of modules) {
    const c = visit(m.name);
    if (c) return c;
  }
  return null;
}
