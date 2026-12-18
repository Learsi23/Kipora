import type { ForgeProject, ResolvedEntity, ResolvedField, ResolvedEnum } from "../../resolve.ts";
import { scopeConst, type ScopeAction } from "./project.ts";
import {
  camel, dependents, entityType, indent, initializer, lines, requestFields, requestType, responseType, str, summary,
} from "./csharp.ts";

/**
 * The files of one entity, in the shape of Lear.Foundation's Catalog module and with the
 * safety of Kundkollen: composite foreign keys per tenant, references checked inside the
 * tenant, uniqueness per tenant, and soft delete with an explicit rule for what points at it.
 */

interface Ctx {
  p: ForgeProject;
  e: ResolvedEntity;
  ns: string;
  m: string;
}

const modNs = (c: Ctx, part: string) => `${c.ns}.Modules.${c.m}.${part}`;

/**
 * The fields erased when a person asks (GDPR): the personal ones, and a slug made from one of them
 * (it would still say the name).
 */
export function personalFields(e: ResolvedEntity): ResolvedField[] {
  return e.fields.filter((f) => f.name !== "AnonymizedAt"
    && (f.personal || (f.kind === "slug" && e.fields.some((x) => x.name === f.slugFrom && x.personal))));
}

/** Forge adds AnonymizedAt to a personal entity, unless the design already has it (the Kundkollen CRM does). */
export const addsAnonymizedAt = (e: ResolvedEntity) => e.personalData && !e.fields.some((f) => f.name === "AnonymizedAt");

/** The C# statement that erases one personal field. The row stays (orders still point at it), the person does not. */
function eraseStatement(f: ResolvedField): string {
  const target = `entity.${f.name}`;
  if (f.kind === "tags") return `${target} = [];`;
  if (f.nullable) return `${target} = null;`;
  if (f.csType !== "string") return `${target} = ${f.defaultValue ?? "default"};`;
  const max = f.maxLength ?? 4000;
  // Unique values (an email, a slug) must stay different from every other erased row.
  if (f.kind === "email" && max >= 54) return `${target} = $"erased-{entity.Id:N}@erased.invalid";`;
  if (f.unique || f.kind === "slug" || f.kind === "email") {
    return max >= 39 ? `${target} = $"erased-{entity.Id:N}";` : `${target} = entity.Id.ToString("N")[..${Math.min(max, 32)}];`;
  }
  return `${target} = ${max >= 8 ? '"[erased]"' : '"-"'};`;
}

function otherDomains(c: Ctx): string[] {
  const modules = new Set<string>();
  for (const r of c.e.relations) {
    const t = c.p.entities.find((x) => x.name === r.target);
    if (t && t.module !== c.m) modules.add(t.module);
  }
  return [...modules].sort().map((m) => `using ${c.ns}.Modules.${m}.Domain;`);
}

// ---------------------------------------------------------------- Domain

export function domainFile(c: Ctx): string {
  const { e } = c;
  const hasLength = e.fields.some((f) => f.maxLength !== undefined && f.kind !== "choice");
  const members: string[] = [];
  for (const f of e.fields) {
    const doc = [f.description, f.rule ? `Rule: ${f.rule}.` : undefined, f.setBy !== "user" ? `Set by the ${f.setBy}, never by the user.` : undefined]
      .filter(Boolean).join(" ");
    const init = initializer(f);
    members.push(lines(
      summary(doc || undefined, 4),
      f.maxLength !== undefined && f.kind !== "choice" ? `    [MaxLength(${f.maxLength})]` : null,
      `    public ${!f.nullable && f.csType === "string" ? "required " : ""}${entityType(f)} ${f.name} { get; set; }${init ? ` = ${init};` : ""}`,
    ));
  }
  for (const r of e.relations) {
    members.push(lines(
      r.toUser ? summary(`A user of the same tenant (enforced by a composite foreign key).`, 4) : null,
      `    public Guid${r.required ? "" : "?"} ${r.foreignKey} { get; set; }`,
      r.navigation ? `\n    public ${r.target}? ${r.name} { get; set; }` : null,
    ));
  }
  for (const col of e.collections) members.push(`    public ICollection<${col.entity}> ${col.name} { get; set; } = [];`);
  if (addsAnonymizedAt(e)) {
    members.push(lines(
      summary("When its personal data was erased (GDPR). Set by the system; the row stays for the records that point at it.", 4),
      "    public DateTimeOffset? AnonymizedAt { get; set; }",
    ));
  }

  return lines(
    hasLength ? "using System.ComponentModel.DataAnnotations;\n" : null,
    ...otherDomains(c),
    `using ${c.ns}.Shared.Domain;`,
    "",
    `namespace ${modNs(c, "Domain")};`,
    "",
    summary(e.description ?? `${e.name}.`) + (e.personalData ? "" : ""),
    e.personalData ? "/// <remarks>Holds personal data (GDPR).</remarks>" : null,
    `public sealed class ${e.name} : AuditableEntity`,
    "{",
    members.join("\n\n"),
    "}",
    "",
  );
}

export function enumFile(c: { ns: string; m: string }, en: ResolvedEnum): string {
  return lines(
    "using System.Text.Json.Serialization;",
    "",
    `namespace ${c.ns}.Modules.${c.m}.Domain;`,
    "",
    `[JsonConverter(typeof(JsonStringEnumConverter<${en.name}>))]`,
    `public enum ${en.name}`,
    "{",
    en.members.map((m, i) => `    ${m.name}${i < en.members.length - 1 ? "," : ""}`),
    "}",
    "",
  );
}

// ---------------------------------------------------------------- Persistence

export function configurationFile(c: Ctx): string {
  const { e } = c;
  const body: string[] = [];
  if (e.referenced) body.push("// Other rows point here with (tenant_id, id), so the pair is a key too.\nbuilder.HasAlternateKey(x => new { x.TenantId, x.Id });");
  for (const f of e.fields) {
    if (f.precision) body.push(`builder.Property(x => x.${f.name}).HasPrecision(${f.precision[0]}, ${f.precision[1]});`);
    if (f.enum) body.push(`builder.Property(x => x.${f.name}).HasConversion<string>().HasMaxLength(${f.maxLength});`);
  }
  let usesFilters = false;
  for (const ix of e.indexes) {
    if (!ix.unique) continue;
    usesFilters = true;
    const filter = ix.filter?.notNull ? `IndexFilters.NotNullAndNotDeleted(${str(ix.filter.notNull)})` : "IndexFilters.NotDeleted";
    body.push(`// Unique within one tenant; deleted rows do not block a new one.\nbuilder.HasIndex(x => new { ${ix.fields.map((f) => `x.${f}`).join(", ")} })\n    .IsUnique()\n    .HasFilter(${filter});`);
  }
  for (const r of e.relations) {
    if (r.toUser) continue;
    const inverse = r.inverse ? `t => t.${r.inverse}` : "";
    body.push(lines(
      `builder.HasOne(x => x.${r.name})`,
      `    .WithMany(${inverse})`,
      `    .HasForeignKey(x => new { x.TenantId, x.${r.foreignKey} })`,
      `    .HasPrincipalKey(t => new { t.TenantId, t.Id })`,
      `    // Rows are soft-deleted, so the database never deletes: the service applies "${r.onDelete}".`,
      `    .OnDelete(DeleteBehavior.Restrict);`,
    ));
  }
  for (const r of e.relations) body.push(`builder.HasIndex(x => new { x.TenantId, x.${r.foreignKey} });`);

  return lines(
    `using ${modNs(c, "Domain")};`,
    usesFilters ? `using ${c.ns}.Shared.Persistence;` : null,
    "",
    "using Microsoft.EntityFrameworkCore;",
    "using Microsoft.EntityFrameworkCore.Metadata.Builders;",
    "",
    `namespace ${modNs(c, "Persistence")};`,
    "",
    `public sealed class ${e.name}Configuration : IEntityTypeConfiguration<${e.name}>`,
    "{",
    `    public void Configure(EntityTypeBuilder<${e.name}> builder)`,
    body.length ? "    {" : null,
    body.length ? indent(body.join("\n\n"), 8) : "    {\n    }",
    body.length ? "    }" : null,
    "}",
    "",
  );
}

// ---------------------------------------------------------------- Contracts

function filters(e: ResolvedEntity): { name: string; type: string }[] {
  return [
    ...e.relations.map((r) => ({ name: r.foreignKey, type: "Guid?" })),
    ...e.fields.filter((f) => f.enum).map((f) => ({ name: f.name, type: `${f.csType}?` })),
  ];
}

export function contractsFile(c: Ctx): string {
  const { e } = c;
  const response = [
    "Guid Id",
    ...e.fields.map((f) => `${responseType(f)} ${f.name}`),
    ...e.relations.map((r) => `Guid${r.required ? "" : "?"} ${r.foreignKey}`),
    "DateTimeOffset CreatedAt",
    "DateTimeOffset? UpdatedAt",
    ...(addsAnonymizedAt(e) ? ["DateTimeOffset? AnonymizedAt"] : []),
  ];
  const request = [
    ...requestFields(e).map((f) => `${requestType(f)} ${f.name}`),
    ...e.relations.map((r) => `Guid? ${r.foreignKey}`),
  ];
  const f = filters(e);
  const needsDomain = e.fields.some((x) => x.enum);
  const record = (name: string, params: string[]) =>
    params.length ? `public sealed record ${name}(\n${params.map((p) => "    " + p).join(",\n")});` : `public sealed record ${name};`;

  return lines(
    needsDomain ? `using ${modNs(c, "Domain")};\n` : null,
    `namespace ${modNs(c, "Contracts")};`,
    "",
    record(`${e.name}Response`, response),
    "",
    `/// <summary>Creates a ${camel(e.name)} (POST) or replaces it (PUT). Values the system fills are not here.</summary>`,
    record(`${e.name}Request`, request),
    f.length ? "" : null,
    f.length ? `/// <summary>Optional filters for the list.</summary>` : null,
    f.length ? record(`${e.name}Filter`, f.map((x) => `${x.type} ${x.name}`)) : null,
    e.personalData ? "" : null,
    e.personalData ? `/// <summary>Everything stored about one ${camel(e.name)} (GDPR right of access), and the records that point at it, by type.</summary>` : null,
    e.personalData ? record(`${e.name}PersonalData`, [
      "Guid Id", "DateTimeOffset ExportedAt", `${e.name}Response Data`, "IReadOnlyDictionary<string, IReadOnlyList<Guid>> LinkedRecords",
    ]) : null,
    "",
  );
}

// ---------------------------------------------------------------- Validators

function rulesFor(f: ResolvedField): string[] {
  const out: string[] = [];
  if (f.rule) out.push(`// From forge.json, not checked yet: "${f.rule.replace(/"/g, "'")}". Add it in AddCustomRules.`);
  const chain: string[] = [];
  if (f.csType === "string") {
    if (f.required) chain.push("NotEmpty()");
    if (f.kind === "email") chain.push("EmailAddress()");
    if (f.maxLength) chain.push(`MaximumLength(${f.maxLength})`);
    if (f.kind === "url") {
      out.push(`RuleFor(x => x.${f.name})\n    .Must(BeAnAbsoluteHttpsUrl)\n    .When(x => x.${f.name} is not null)\n    .WithMessage("Use a full https:// address.");`);
    }
  } else if (f.kind === "tags") {
    out.push(`RuleForEach(x => x.${f.name}).NotEmpty().MaximumLength(50);`);
  } else {
    if (f.required) chain.push("NotNull()");
    if (f.enum) chain.push("IsInEnum()");
    const lit = (n: number) => f.csType === "decimal" ? `${n}m` : String(n);
    if (f.min !== undefined) chain.push(`GreaterThanOrEqualTo(${lit(f.min)})`);
    if (f.max !== undefined) chain.push(`LessThanOrEqualTo(${lit(f.max)})`);
  }
  if (chain.length) out.unshift(`RuleFor(x => x.${f.name}).${chain.join(".")};`);
  return out;
}

export function validatorFile(c: Ctx): string {
  const { e } = c;
  const rules = requestFields(e).flatMap(rulesFor);
  for (const r of e.relations) if (r.required && !r.toUser) rules.push(`RuleFor(x => x.${r.foreignKey}).NotNull();`);
  const needsUrl = requestFields(e).some((f) => f.kind === "url");
  return lines(
    "using FluentValidation;",
    "",
    `using ${modNs(c, "Contracts")};`,
    "",
    `namespace ${modNs(c, "Validators")};`,
    "",
    `/// <summary>Generated by Kipora Forge. Your own rules go in AddCustomRules, in ${e.name}RequestValidator.Custom.cs.</summary>`,
    `public sealed partial class ${e.name}RequestValidator : AbstractValidator<${e.name}Request>`,
    "{",
    `    public ${e.name}RequestValidator()`,
    "    {",
    rules.length ? indent(rules.join("\n"), 8) + "\n" : null,
    "        AddCustomRules();",
    "    }",
    "",
    "    partial void AddCustomRules();",
    needsUrl ? "\n    private static bool BeAnAbsoluteHttpsUrl(string? value) =>\n        Uri.TryCreate(value, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps;" : null,
    "}",
    "",
  );
}

// ---------------------------------------------------------------- Errors (one file per module)

export function errorsFile(p: ForgeProject, ns: string, m: string): string {
  const entities = p.entities.filter((e) => e.module === m);
  const errors = new Map<string, string>();
  const notFound = (name: string) => errors.set(`${name}NotFound`, `Error.NotFound("${m}.${name}NotFound", "${name} not found.")`);
  for (const e of entities) {
    notFound(e.name);
    for (const r of e.relations) {
      if (r.toUser) errors.set("UserNotFound", `Error.NotFound("${m}.UserNotFound", "That user does not exist in this workspace.")`);
      else notFound(r.target);
    }
    for (const f of e.fields) {
      if (f.unique) errors.set(`${e.name}${f.name}Taken`, `Error.Conflict("${m}.${e.name}${f.name}Taken", "Another ${camel(e.name)} already uses that ${f.label.toLowerCase()}.")`);
    }
    if (e.personalData) {
      errors.set(`${e.name}Anonymized`, `Error.Conflict("${m}.${e.name}Anonymized", "This ${camel(e.name)} was anonymized: its personal data cannot be written again.")`);
    }
    if (dependents(e, p.entities).some((d) => d.relation.onDelete === "restrict")) {
      errors.set(`${e.name}InUse`, `Error.Conflict("${m}.${e.name}InUse", "Other records still point at this ${camel(e.name)}. Remove or move them first.")`);
    }
  }
  return lines(
    `using ${ns}.Shared.Results;`,
    "",
    `namespace ${ns}.Modules.${m}.Services;`,
    "",
    `public static class ${m}Errors`,
    "{",
    [...errors].map(([name, value]) => `    public static readonly Error ${name} =\n        ${value};`).join("\n\n"),
    "}",
    "",
  );
}

// ---------------------------------------------------------------- Service

function cleaned(f: ResolvedField): string {
  return f.required ? `request.${f.name}.Trim()` : `Clean(request.${f.name})`;
}

export function serviceFile(c: Ctx): string {
  const { e, m, p } = c;
  const set = e.plural;
  const userRels = e.relations.filter((r) => r.toUser);
  const usesCurrentUser = userRels.some((r) => r.required);
  const needsClean = requestFields(e).some((f) => f.csType === "string" && !f.required);
  const slug = e.fields.find((f) => f.kind === "slug");
  const f = filters(e);
  const searchable = e.fields.filter((x) => x.searchable && x.csType === "string");
  const sortable = e.fields.filter((x) => x.sortable);
  const deps = dependents(e, p.entities);

  // ---- checks before writing
  const checks: string[] = [];
  for (const r of e.relations) {
    if (r.toUser) {
      const value = r.required ? `${camel(r.name)}Id` : `request.${r.foreignKey}`;
      checks.push(lines(
        r.required ? `var ${value} = request.${r.foreignKey} ?? currentUser.UserId;` : null,
        `if (${value} is not null && !await dbContext.Users.AnyAsync(x => x.Id == ${value}, cancellationToken))`,
        "{",
        `    return ${m}Errors.UserNotFound;`,
        "}",
        r.required ? `\nif (${value} is null)\n{\n    return ${m}Errors.UserNotFound;\n}` : null,
      ));
      continue;
    }
    const target = p.entities.find((x) => x.name === r.target)!;
    checks.push(lines(
      "// Looked up through the tenant filter: an id from another tenant reads as \"not found\".",
      `if (request.${r.foreignKey} is not null`,
      `    && !await dbContext.${target.plural}.AnyAsync(x => x.Id == request.${r.foreignKey}, cancellationToken))`,
      "{",
      `    return ${m}Errors.${r.target}NotFound;`,
      "}",
    ));
  }
  for (const fl of e.fields.filter((x) => x.unique)) {
    const value = fl.kind === "slug" ? `Slug.From(request.${fl.slugFrom})` : fl.csType === "string" ? cleaned(fl) : `request.${fl.name}`;
    const v = `${camel(fl.name)}Value`;
    checks.push(lines(
      `var ${v} = ${value};`,
      `if (${fl.nullable ? `${v} is not null && ` : ""}await dbContext.${set}.AnyAsync(x => x.${fl.name} == ${v} && x.Id != id, cancellationToken))`,
      "{",
      `    return ${m}Errors.${e.name}${fl.name}Taken;`,
      "}",
    ));
  }

  // ---- assignments
  const assign: string[] = [];
  for (const fl of requestFields(e)) {
    if (fl.kind === "tags") assign.push(`entity.${fl.name} = request.${fl.name}?.Select(t => t.Trim()).Where(t => t.Length > 0).Distinct().ToList() ?? [];`);
    else if (fl.csType === "string") assign.push(`entity.${fl.name} = ${cleaned(fl)};`);
    else if (!fl.nullable) assign.push(`entity.${fl.name} = request.${fl.name} ?? ${fl.defaultValue ?? "default"};`);
    else assign.push(`entity.${fl.name} = request.${fl.name};`);
  }
  if (slug) assign.push(`entity.${slug.name} = Slug.From(entity.${slug.slugFrom});`);
  for (const r of e.relations) {
    if (r.toUser && r.required) assign.push(`entity.${r.foreignKey} = request.${r.foreignKey} ?? currentUser.UserId ?? Guid.Empty;`);
    else if (r.required) assign.push(`entity.${r.foreignKey} = request.${r.foreignKey} ?? Guid.Empty;`);
    else assign.push(`entity.${r.foreignKey} = request.${r.foreignKey};`);
  }

  // required members must be set when the object is created
  const requiredInit = e.fields.filter((x) => !x.nullable && x.csType === "string").map((x) =>
    x.kind === "slug" ? `${x.name} = Slug.From(request.${x.slugFrom})` : `${x.name} = request.${x.name}.Trim()`);

  // ---- delete
  const del: string[] = [];
  for (const d of deps) {
    const q = `dbContext.${d.entity.plural}.Where(x => x.${d.relation.foreignKey} == id)`;
    if (d.relation.onDelete === "restrict") {
      del.push(`if (await dbContext.${d.entity.plural}.AnyAsync(x => x.${d.relation.foreignKey} == id, cancellationToken))\n{\n    return ${m}Errors.${e.name}InUse;\n}`);
    } else if (d.relation.onDelete === "setNull") {
      del.push(`foreach (var row in await ${q}.ToListAsync(cancellationToken))\n{\n    row.${d.relation.foreignKey} = null;\n}`);
    } else {
      del.push(`dbContext.${d.entity.plural}.RemoveRange(await ${q}.ToListAsync(cancellationToken));`);
    }
  }

  const personal = e.personalData;
  const erase = personalFields(e).map(eraseStatement);
  const linked = deps.map((d) => `[${str(camel(d.entity.plural))}] = await dbContext.${d.entity.plural}\n                .Where(x => x.${d.relation.foreignKey} == id).Select(x => x.Id).ToListAsync(cancellationToken),`);
  const ctorArgs = [
    "AppDbContext dbContext",
    usesCurrentUser ? "ICurrentUser currentUser" : null,
    personal ? "IAuditLog auditLog" : null,
    personal ? "TimeProvider clock" : null,
  ].filter(Boolean).join(", ");
  const listParams = `PageRequest request,${f.length ? `\n        ${e.name}Filter filter,` : ""}\n        CancellationToken cancellationToken = default`;

  const sortEntries = [...sortable.map((x) => `["${camel(x.name)}"] = x => x.${x.name}`), `["createdAt"] = x => x.CreatedAt`];

  const iface = lines(
    `public interface I${e.name}Service`,
    "{",
    `    Task<PagedResult<${e.name}Response>> ListAsync(\n        ${listParams});`,
    "",
    `    Task<Result<${e.name}Response>> GetAsync(Guid id, CancellationToken cancellationToken = default);`,
    "",
    `    Task<Result<${e.name}Response>> CreateAsync(${e.name}Request request, CancellationToken cancellationToken = default);`,
    "",
    `    Task<Result<${e.name}Response>> UpdateAsync(Guid id, ${e.name}Request request, CancellationToken cancellationToken = default);`,
    "",
    "    Task<Result> DeleteAsync(Guid id, CancellationToken cancellationToken = default);",
    personal ? `\n    Task<Result<${e.name}PersonalData>> ExportPersonalDataAsync(Guid id, CancellationToken cancellationToken = default);` : null,
    personal ? "\n    Task<Result> AnonymizeAsync(Guid id, CancellationToken cancellationToken = default);" : null,
    "}",
  );

  const projection = [
    "x.Id",
    ...e.fields.map((x) => `x.${x.name}`),
    ...e.relations.map((r) => `x.${r.foreignKey}`),
    "x.CreatedAt",
    "x.UpdatedAt",
    ...(addsAnonymizedAt(e) ? ["x.AnonymizedAt"] : []),
  ];

  return lines(
    "using System.Diagnostics.CodeAnalysis;",
    "using System.Linq.Expressions;",
    "",
    `using ${modNs(c, "Contracts")};`,
    `using ${modNs(c, "Domain")};`,
    slug ? `using ${c.ns}.Shared.Domain;` : null,
    personal ? `using ${c.ns}.Shared.Auditing;` : null,
    `using ${c.ns}.Shared.Pagination;`,
    `using ${c.ns}.Shared.Persistence;`,
    `using ${c.ns}.Shared.Results;`,
    usesCurrentUser ? `using ${c.ns}.Shared.Security;` : null,
    "",
    "using Microsoft.EntityFrameworkCore;",
    "",
    `namespace ${modNs(c, "Services")};`,
    "",
    iface,
    "",
    "/// <summary>",
    `/// Generated by Kipora Forge. Do not edit: your own logic goes in ${e.name}Service.Custom.cs,`,
    "/// in the partial methods OnCreating, OnUpdating and OnDeleting.",
    "/// </summary>",
    `public sealed partial class ${e.name}Service(${ctorArgs}) : I${e.name}Service`,
    "{",
    `    private static readonly Dictionary<string, Expression<Func<${e.name}, object?>>> SortableFields =`,
    "        new(StringComparer.OrdinalIgnoreCase)",
    "        {",
    sortEntries.map((s, i) => `            ${s}${i < sortEntries.length - 1 ? "," : ""}`),
    "        };",
    "",
    `    public async Task<PagedResult<${e.name}Response>> ListAsync(\n        ${listParams})`,
    "    {",
    `        var query = dbContext.${set}.AsNoTracking();`,
    f.map((x) => `\n        if (filter.${x.name} is not null)\n        {\n            query = query.Where(x => x.${x.name} == filter.${x.name});\n        }`),
    searchable.length ? `\n        query = query.Search(request.Search, ${searchable.map((x) => `x => x.${x.name}`).join(", ")});` : null,
    "",
    "        return await query",
    "            .ApplySort(request.Sort, SortableFields, x => x.CreatedAt)",
    "            .ToPagedResultAsync(request, Projection, cancellationToken);",
    "    }",
    "",
    `    public async Task<Result<${e.name}Response>> GetAsync(Guid id, CancellationToken cancellationToken = default)`,
    "    {",
    `        var item = await dbContext.${set}`,
    "            .AsNoTracking()",
    "            .Where(x => x.Id == id)",
    "            .Select(Projection)",
    "            .FirstOrDefaultAsync(cancellationToken);",
    "",
    `        return item is null ? ${m}Errors.${e.name}NotFound : item;`,
    "    }",
    "",
    `    public async Task<Result<${e.name}Response>> CreateAsync(${e.name}Request request, CancellationToken cancellationToken = default)`,
    "    {",
    "        if (await CheckAsync(request, null, cancellationToken) is { } error)",
    "        {",
    "            return error;",
    "        }",
    "",
    requiredInit.length
      ? `        var entity = new ${e.name}\n        {\n${requiredInit.map((x, i) => `            ${x}${i < requiredInit.length - 1 ? "," : ""}`).join("\n")}\n        };`
      : `        var entity = new ${e.name}();`,
    "",
    "        Apply(entity, request);",
    "        OnCreating(entity, request);",
    "",
    `        dbContext.${set}.Add(entity);`,
    "        await dbContext.SaveChangesAsync(cancellationToken);",
    "",
    "        return await GetAsync(entity.Id, cancellationToken);",
    "    }",
    "",
    `    public async Task<Result<${e.name}Response>> UpdateAsync(Guid id, ${e.name}Request request, CancellationToken cancellationToken = default)`,
    "    {",
    `        var entity = await dbContext.${set}.FirstOrDefaultAsync(x => x.Id == id, cancellationToken);`,
    "",
    "        if (entity is null)",
    "        {",
    `            return ${m}Errors.${e.name}NotFound;`,
    "        }",
    "",
    personal ? `        if (entity.AnonymizedAt is not null)\n        {\n            return ${m}Errors.${e.name}Anonymized;\n        }\n` : null,
    "        if (await CheckAsync(request, id, cancellationToken) is { } error)",
    "        {",
    "            return error;",
    "        }",
    "",
    "        Apply(entity, request);",
    "        OnUpdating(entity, request);",
    "",
    "        await dbContext.SaveChangesAsync(cancellationToken);",
    "",
    "        return await GetAsync(entity.Id, cancellationToken);",
    "    }",
    "",
    "    public async Task<Result> DeleteAsync(Guid id, CancellationToken cancellationToken = default)",
    "    {",
    `        var entity = await dbContext.${set}.FirstOrDefaultAsync(x => x.Id == id, cancellationToken);`,
    "",
    "        if (entity is null)",
    "        {",
    `            return ${m}Errors.${e.name}NotFound;`,
    "        }",
    del.length ? "\n" + indent(del.join("\n\n"), 8) : null,
    "",
    "        OnDeleting(entity);",
    personal ? "\n        // A soft delete keeps the row: the personal data goes now, not \"some day\".\n        if (entity.AnonymizedAt is null)\n        {\n            Erase(entity);\n        }" : null,
    "",
    "        // The auditing interceptor turns this into a soft delete.",
    `        dbContext.${set}.Remove(entity);`,
    "        await dbContext.SaveChangesAsync(cancellationToken);",
    "",
    "        return Result.Success();",
    "    }",
    personal ? lines(
      "",
      "    /// <summary>GDPR right of access: everything stored about it, and what points at it. Recorded in the audit log.</summary>",
      `    public async Task<Result<${e.name}PersonalData>> ExportPersonalDataAsync(Guid id, CancellationToken cancellationToken = default)`,
      "    {",
      `        var item = await dbContext.${set}`,
      "            .AsNoTracking()",
      "            .Where(x => x.Id == id)",
      "            .Select(Projection)",
      "            .FirstOrDefaultAsync(cancellationToken);",
      "",
      "        if (item is null)",
      "        {",
      `            return ${m}Errors.${e.name}NotFound;`,
      "        }",
      "",
      "        var linked = new Dictionary<string, IReadOnlyList<Guid>>",
      "        {",
      linked.map((l) => "            " + l),
      "        };",
      "",
      `        auditLog.Record(AuditActions.PersonalDataExported, nameof(${e.name}), id);`,
      "        await dbContext.SaveChangesAsync(cancellationToken);",
      "",
      `        return new ${e.name}PersonalData(id, clock.GetUtcNow(), item, linked);`,
      "    }",
      "",
      "    /// <summary>",
      "    /// GDPR right to erasure: the personal data is overwritten for good, and the row stays so the",
      "    /// records that point at it still add up. Calling it again changes nothing.",
      "    /// </summary>",
      "    public async Task<Result> AnonymizeAsync(Guid id, CancellationToken cancellationToken = default)",
      "    {",
      `        var entity = await dbContext.${set}.FirstOrDefaultAsync(x => x.Id == id, cancellationToken);`,
      "",
      "        if (entity is null)",
      "        {",
      `            return ${m}Errors.${e.name}NotFound;`,
      "        }",
      "",
      "        if (entity.AnonymizedAt is null)",
      "        {",
      "            Erase(entity);",
      "            await dbContext.SaveChangesAsync(cancellationToken);",
      "        }",
      "",
      "        return Result.Success();",
      "    }",
      "",
      "    /// <summary>Overwrites every personal field, and records it (without the data) in the audit log.</summary>",
      `    private void Erase(${e.name} entity)`,
      "    {",
      indent(erase.join("\n"), 8),
      "        entity.AnonymizedAt = clock.GetUtcNow();",
      `        auditLog.Record(AuditActions.PersonalDataAnonymized, nameof(${e.name}), entity.Id);`,
      "    }",
    ) : null,
    "",
    "    [SuppressMessage(\"Performance\", \"CA1822\", Justification = \"A hand-written hook may not need the service.\")]",
    `    partial void OnCreating(${e.name} entity, ${e.name}Request request);`,
    "",
    "    [SuppressMessage(\"Performance\", \"CA1822\", Justification = \"A hand-written hook may not need the service.\")]",
    `    partial void OnUpdating(${e.name} entity, ${e.name}Request request);`,
    "",
    "    [SuppressMessage(\"Performance\", \"CA1822\", Justification = \"A hand-written hook may not need the service.\")]",
    `    partial void OnDeleting(${e.name} entity);`,
    "",
    "    /// <summary>Everything that can make a request invalid against the database, before anything is written.</summary>",
    checks.length
      ? lines(
        `    private async Task<Error?> CheckAsync(${e.name}Request request, Guid? id, CancellationToken cancellationToken)`,
        "    {",
        indent(checks.join("\n\n"), 8),
        "",
        "        return null;",
        "    }")
      : `    private static Task<Error?> CheckAsync(${e.name}Request request, Guid? id, CancellationToken cancellationToken) =>\n        Task.FromResult<Error?>(null);`,
    "",
    `    private ${usesCurrentUser ? "" : "static "}void Apply(${e.name} entity, ${e.name}Request request)`,
    "    {",
    indent(assign.join("\n"), 8),
    "    }",
    needsClean ? "\n    private static string? Clean(string? value) =>\n        string.IsNullOrWhiteSpace(value) ? null : value.Trim();" : null,
    "",
    `    private static Expression<Func<${e.name}, ${e.name}Response>> Projection => x => new ${e.name}Response(`,
    projection.map((x, i) => `        ${x}${i < projection.length - 1 ? "," : ");"}`),
    "}",
    "",
  );
}

// ---------------------------------------------------------------- Endpoints

/**
 * Who may call an endpoint: anyone, or users with the roles (any role for "signedIn") and
 * programs whose API key has the module's scope for this action.
 */
function authorize(c: Ctx, a: ResolvedEntity["access"]["read"], action: ScopeAction): string {
  if (a.kind === "public") return ".AllowAnonymous()";
  const roles = a.kind === "policy" ? a.roles : c.p.roles.map((r) => r.name);
  return `.RequireAccess(${scopeConst(c.m, action)}, [${roles.map((r) => `AppRoles.${r}`).join(", ")}])`;
}

export function endpointsFile(c: Ctx): string {
  const { e } = c;
  const svc = camel(e.plural);
  const f = filters(e);
  const usesAccess = Object.values(e.access).some((a) => a.kind !== "public");
  const needsDomain = f.some((x) => x.type !== "Guid?");
  const listArgs = [
    `I${e.name}Service ${svc}`,
    "CancellationToken cancellationToken",
    "int? page = null",
    "int? pageSize = null",
    "string? sort = null",
    "string? search = null",
    ...f.map((x) => `${x.type} ${camel(x.name)} = null`),
  ];
  const read = authorize(c, e.access.read, "read");
  const write = authorize(c, e.access.write, "write");
  const remove = authorize(c, e.access.delete, "delete");
  const label = camel(e.name);

  return lines(
    `using ${modNs(c, "Contracts")};`,
    needsDomain ? `using ${modNs(c, "Domain")};` : null,
    `using ${modNs(c, "Services")};`,
    `using ${c.ns}.Shared.Errors;`,
    usesAccess ? `using ${c.ns}.Shared.Extensions;` : null,
    `using ${c.ns}.Shared.Pagination;`,
    usesAccess ? `using ${c.ns}.Shared.Security;` : null,
    `using ${c.ns}.Shared.Validation;`,
    "",
    `namespace ${modNs(c, "Endpoints")};`,
    "",
    `public static class ${e.name}Endpoints`,
    "{",
    `    public static IEndpointRouteBuilder Map${e.name}Endpoints(this IEndpointRouteBuilder app)`,
    "    {",
    `        var group = app.MapGroup(${str(e.route)}).WithTags(${str(e.plural)});`,
    "",
    "        group.MapGet(\"/\", async (",
    listArgs.map((a, i) => `                ${a}${i < listArgs.length - 1 ? "," : ") =>"}`),
    `            TypedResults.Ok(await ${svc}.ListAsync(`,
    "                new PageRequest(page, pageSize, sort, search),",
    f.length ? `                new ${e.name}Filter(${f.map((x) => camel(x.name)).join(", ")}),` : null,
    "                cancellationToken)))",
    `            ${read}`,
    `            .WithName(${str(`List${e.plural}`)})
            .WithSummary(${str(`Lists ${camel(e.plural)}, paged. Search, sort and filter with the query string.`)});`,
    "",
    "        group.MapGet(\"/{id:guid}\", async (",
    "                Guid id,",
    `                I${e.name}Service ${svc},`,
    "                CancellationToken cancellationToken) =>",
    `            (await ${svc}.GetAsync(id, cancellationToken)).ToHttpResult())`,
    `            ${read}`,
    `            .WithName(${str(`Get${e.name}`)})
            .WithSummary(${str(`Returns one ${label}.`)});`,
    "",
    "        group.MapPost(\"/\", async (",
    `                ${e.name}Request request,`,
    `                I${e.name}Service ${svc},`,
    "                CancellationToken cancellationToken) =>",
    "            {",
    `                var result = await ${svc}.CreateAsync(request, cancellationToken);`,
    "",
    "                return result.ToHttpResult(item =>",
    `                    TypedResults.Created($"${e.route}/{item.Id}", item));`,
    "            })",
    `            .WithValidation<${e.name}Request>()`,
    `            ${write}`,
    `            .WithName(${str(`Create${e.name}`)})
            .WithSummary(${str(`Creates a ${label}.`)});`,
    "",
    "        group.MapPut(\"/{id:guid}\", async (",
    "                Guid id,",
    `                ${e.name}Request request,`,
    `                I${e.name}Service ${svc},`,
    "                CancellationToken cancellationToken) =>",
    `            (await ${svc}.UpdateAsync(id, request, cancellationToken)).ToHttpResult())`,
    `            .WithValidation<${e.name}Request>()`,
    `            ${write}`,
    `            .WithName(${str(`Update${e.name}`)})
            .WithSummary(${str(`Replaces a ${label}.`)});`,
    "",
    "        group.MapDelete(\"/{id:guid}\", async (",
    "                Guid id,",
    `                I${e.name}Service ${svc},`,
    "                CancellationToken cancellationToken) =>",
    `            (await ${svc}.DeleteAsync(id, cancellationToken)).ToHttpResult())`,
    `            ${remove}`,
    `            .WithName(${str(`Delete${e.name}`)})
            .WithSummary(${str(`Soft-deletes a ${label}.`)});`,
    e.personalData ? lines(
      "",
      "        group.MapGet(\"/{id:guid}/personal-data\", async (",
      "                Guid id,",
      `                I${e.name}Service ${svc},`,
      "                CancellationToken cancellationToken) =>",
      `            (await ${svc}.ExportPersonalDataAsync(id, cancellationToken)).ToHttpResult())`,
      `            ${authorize(c, e.access.delete, "read")}`,
      `            .WithName(${str(`Export${e.name}PersonalData`)})
            .WithSummary(${str(`Exports everything stored about one ${label} (GDPR right of access). Recorded in the audit log.`)});`,
      "",
      "        group.MapDelete(\"/{id:guid}/personal-data\", async (",
      "                Guid id,",
      `                I${e.name}Service ${svc},`,
      "                CancellationToken cancellationToken) =>",
      `            (await ${svc}.AnonymizeAsync(id, cancellationToken)).ToHttpResult())`,
      `            ${remove}`,
      `            .WithName(${str(`Anonymize${e.name}`)})
            .WithSummary(${str(`Erases the personal data of one ${label} for good (GDPR right to erasure). The record stays, anonymized.`)});`,
    ) : null,
    "",
    "        return app;",
    "    }",
    "}",
    "",
  );
}

// ---------------------------------------------------------------- Module

export function moduleFile(p: ForgeProject, ns: string, m: string): string {
  const entities = p.entities.filter((e) => e.module === m);
  return lines(
    `using ${ns}.Modules.${m}.Endpoints;`,
    `using ${ns}.Modules.${m}.Services;`,
    "",
    `namespace ${ns}.Modules.${m};`,
    "",
    "/// <summary>",
    "/// Generated by Kipora Forge. A module owns its own registration and routes: adding it is",
    "/// one call in Program.cs, and deleting it is deleting a folder.",
    "/// </summary>",
    `public static class ${m}Module`,
    "{",
    `    public static IServiceCollection Add${m}Module(this IServiceCollection services) =>`,
    "        services",
    entities.map((e, i) => `            .AddScoped<I${e.name}Service, ${e.name}Service>()${i === entities.length - 1 ? ";" : ""}`),
    "",
    `    public static IEndpointRouteBuilder Map${m}Module(this IEndpointRouteBuilder app) =>`,
    "        app",
    entities.map((e, i) => `            .Map${e.name}Endpoints()${i === entities.length - 1 ? ";" : ""}`),
    "}",
    "",
  );
}

export type { Ctx as EntityContext };
