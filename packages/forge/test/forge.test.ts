import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { kebab, pascal, plural, resolveProject, snake, type ForgeInput, type ResolvedEntity } from "../src/index.ts";

const kundkollen = JSON.parse(readFileSync(new URL("../examples/kundkollen-crm.json", import.meta.url), "utf8")) as ForgeInput;

/** A small valid project to break one thing at a time. */
function base(extra: Partial<ForgeInput> = {}): ForgeInput {
  return {
    project: "Clinic",
    roles: [{ name: "Admin" }, { name: "Staff" }],
    entities: [
      { name: "Patient", fields: [{ label: "Full name", kind: "name", required: true }] },
    ],
    ...extra,
  };
}

function codes(input: unknown) {
  return resolveProject(input).issues.map((i) => `${i.severity}:${i.code}`);
}

function entity(result: ReturnType<typeof resolveProject>, name: string): ResolvedEntity {
  const e = result.project?.entities.find((x) => x.name === name);
  if (!e) throw new Error(`no entity ${name}: ${JSON.stringify(result.issues)}`);
  return e;
}

describe("names", () => {
  it("turns labels into C# names", () => {
    expect(pascal("org number")).toBe("OrgNumber");
    expect(pascal("VAT number")).toBe("VatNumber");
    expect(pascal("ProductVariant")).toBe("ProductVariant");
    expect(pascal("Crème brûlée")).toBe("CremeBrulee");
    expect(pascal("first_name")).toBe("FirstName");
  });

  it("makes plurals, tables and routes", () => {
    expect(plural("Company")).toBe("Companies");
    expect(plural("Activity")).toBe("Activities");
    expect(plural("Deal")).toBe("Deals");
    expect(plural("Box")).toBe("Boxes");
    expect(plural("Day")).toBe("Days");
    expect(snake("ProductVariants")).toBe("product_variants");
    expect(snake("ApiKeys")).toBe("api_keys");
    expect(kebab("ProductVariants")).toBe("product-variants");
  });
});

describe("the Kundkollen CRM", () => {
  const result = resolveProject(kundkollen);

  it("resolves without errors", () => {
    expect(result.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(result.project?.namespace).toBe("Kundkollen.Api");
    expect(result.project?.entities.map((e) => e.name)).toEqual(["Company", "Contact", "Deal", "Activity"]);
  });

  it("gives the same members as the hand-written entities", () => {
    // Copied from Kundkollen/src/Kundkollen.Api/Modules/Crm/Domain/CrmEntities.cs
    const handWritten: Record<string, string[]> = {
      Company: ["Name", "OrgNumber", "VatNumber", "Address", "PostalCode", "City", "Website", "FortnoxCustomerNumber", "Contacts"],
      Contact: ["FirstName", "LastName", "Email", "Phone", "JobTitle", "Tags", "LawfulBasis", "ConsentGivenAt", "ConsentSource",
        "MarketingOptOut", "LastInteractionAt", "AnonymizedAt", "CompanyId", "Company"],
      Deal: ["Title", "ValueSek", "Stage", "ExpectedCloseDate", "ClosedAt", "LostReason", "CompanyId", "Company", "ContactId", "Contact", "OwnerId"],
      Activity: ["Type", "Subject", "Notes", "DueAt", "CompletedAt", "CompanyId", "Company", "ContactId", "Contact", "DealId", "Deal", "UserId"],
    };
    for (const [name, members] of Object.entries(handWritten)) {
      const e = entity(result, name);
      const generated = [
        ...e.fields.map((f) => f.name),
        ...e.relations.flatMap((r) => r.navigation ? [r.foreignKey, r.name] : [r.foreignKey]),
        ...e.collections.map((c) => c.name),
      ];
      expect(generated.sort()).toEqual([...members].sort());
    }
  });

  it("takes the technical decisions the hand-written code took", () => {
    const company = entity(result, "Company");
    expect(company.table).toBe("companies");
    expect(company.route).toBe("/api/companies");
    expect(company.referenced).toBe(true);
    expect(company.fields.find((f) => f.name === "OrgNumber")).toMatchObject({ maxLength: 10, unique: true, nullable: true });
    expect(company.indexes).toContainEqual({ fields: ["TenantId", "OrgNumber"], unique: true, filter: { notDeleted: true, notNull: "org_number" } });
    expect(company.fields.find((f) => f.name === "FortnoxCustomerNumber")).toMatchObject({ inRequest: false, setBy: "integration" });

    const deal = entity(result, "Deal");
    expect(deal.fields.find((f) => f.name === "ValueSek")).toMatchObject({ csType: "decimal", precision: [12, 2], nullable: false, defaultValue: "0m", min: 0 });
    expect(deal.fields.find((f) => f.name === "Stage")).toMatchObject({ csType: "DealStage", maxLength: 16, nullable: false, defaultValue: "DealStage.New" });
    expect(deal.fields.find((f) => f.name === "ExpectedCloseDate")).toMatchObject({ csType: "DateOnly", nullable: true });
    expect(deal.relations.find((r) => r.name === "Owner")).toMatchObject({ foreignKey: "OwnerId", toUser: true, navigation: false, required: true, onDelete: "restrict" });

    const contact = entity(result, "Contact");
    expect(contact.personalData).toBe(true);
    expect(contact.fields.find((f) => f.name === "LawfulBasis")).toMatchObject({ csType: "LawfulBasis", maxLength: 32, required: true });
    expect(contact.fields.find((f) => f.name === "LawfulBasis")?.enum?.members.map((m) => m.name)).toEqual(["LegitimateInterest", "Consent", "Contract"]);
    expect(contact.fields.find((f) => f.name === "FirstName")).toMatchObject({ personal: true, maxLength: 100, searchable: true });
    expect(contact.fields.find((f) => f.name === "Tags")).toMatchObject({ csType: "List<string>", nullable: false, personal: true });
    expect(contact.fields.find((f) => f.name === "MarketingOptOut")).toMatchObject({ csType: "bool", defaultValue: "false", personal: false });
    expect(contact.access.read).toEqual({ kind: "policy", policy: "AdminOrMember", roles: ["Admin", "Member"] });
    expect(contact.access.delete).toEqual({ kind: "policy", policy: "AdminOnly", roles: ["Admin"] });

    const activity = entity(result, "Activity");
    expect(activity.plural).toBe("Activities");
    expect(activity.fields.find((f) => f.name === "Notes")).toMatchObject({ maxLength: 4000, personal: true });
    expect(activity.personalData).toBe(false);

    // an email marked personal by the design itself still makes its entity personal (assistants write it out)
    const explicit = resolveProject({ project: "Shop", roles: [{ name: "Admin" }], entities: [
      { name: "Customer", fields: [{ label: "Name", kind: "name", personal: true }, { label: "Email", kind: "email", personal: true }] },
    ] });
    expect(explicit.project!.entities[0]!.personalData).toBe(true);

    expect(result.project?.policies).toEqual([
      { name: "AdminOrMember", roles: ["Admin", "Member"] },
      { name: "AdminOnly", roles: ["Admin"] },
    ]);
    expect(result.project?.modules).toEqual([{ name: "Crm", description: "Companies, contacts, deals and activities", uses: [] }]);
  });
});

describe("checks", () => {
  it("rejects a form that is not even the right shape", () => {
    expect(codes({ project: "X" })).toContain("error:invalid_form");
    expect(codes(base({ roles: [] }))).toContain("error:no_roles");
  });

  it("stops a relation to an entity that does not exist", () => {
    const r = resolveProject(base({ entities: [{ name: "Visit", fields: [{ label: "Notes", kind: "text" }], belongsTo: [{ entity: "Customer" }] }] }));
    expect(r.project).toBeNull();
    expect(r.issues[0]).toMatchObject({ code: "unknown_entity", path: "entities[0].belongsTo[0]" });
  });

  it("stops names the template already uses and C# keywords", () => {
    expect(codes(base({ entities: [{ name: "User", fields: [{ label: "Nick", kind: "name" }] }] }))).toContain("error:reserved_entity");
    expect(codes(base({ entities: [{ name: "Patient", fields: [{ label: "Created at", kind: "dateTime" }] }] }))).toContain("error:reserved_field");
    expect(codes(base({ entities: [{ name: "Patient", fields: [{ label: "event", kind: "text" }] }] }))).toContain("error:csharp_keyword");
    expect(codes(base({ entities: [{ name: "Patient", fields: [{ label: "Patient", kind: "text" }] }] }))).toContain("error:member_named_like_entity");
    expect(codes(base({ modules: [{ name: "Identity", uses: [] }] }))).toContain("error:reserved_module");
  });

  it("stops two fields that end up with the same name", () => {
    expect(codes(base({ entities: [{ name: "Patient", fields: [{ label: "Email", kind: "email" }, { label: "e-mail", kind: "email", name: "Email" }] }] })))
      .toContain("error:duplicate_field");
  });

  it("refuses money as a plain number", () => {
    expect(codes(base({ entities: [{ name: "Treatment", fields: [{ label: "Price", kind: "decimal" }] }] }))).toContain("error:money_as_number");
    expect(codes(base({ entities: [{ name: "Treatment", fields: [{ label: "Precio", kind: "number" }] }] }))).toContain("error:money_as_number");
    expect(codes(base({ entities: [{ name: "Treatment", fields: [{ label: "Price", kind: "money" }] }] }))).toEqual([]);
  });

  it("marks an entity with an email as personal data and says so", () => {
    const r = resolveProject(base({ entities: [{ name: "Lead", fields: [{ label: "Name", kind: "name" }, { label: "Email", kind: "email" }] }] }));
    expect(r.issues.map((i) => i.code)).toEqual(["personal_marked"]);
    const lead = entity(r, "Lead");
    expect(lead.personalData).toBe(true);
    // the name came before the email, and is personal too
    expect(lead.fields.map((f) => f.personal)).toEqual([true, true]);
  });

  it("never lets personal data be read without a login", () => {
    const input = base({ entities: [{ name: "Patient", personalData: true, fields: [{ label: "Name", kind: "name" }], access: { read: "public" } }] });
    expect(codes(input)).toContain("error:personal_public");
  });

  it("only lets people without a login write when it is set by hand", () => {
    const entities = [{ name: "Review", fields: [{ label: "Text", kind: "longText" as const }], access: { read: "public" as const, write: "public" as const } }];
    expect(codes(base({ entities }))).toContain("error:public_write");
    expect(codes(base({ entities: [{ ...entities[0]!, allowPublicWrite: true }] }))).toEqual([]);
  });

  it("stops roles that do not exist", () => {
    expect(codes(base({ entities: [{ name: "Patient", fields: [{ label: "Name", kind: "name" }], access: { read: ["Accountant"] } }] })))
      .toContain("error:unknown_role");
  });

  it("stops modules that use each other", () => {
    const r = resolveProject(base({
      modules: [{ name: "Sales", uses: [] }, { name: "Billing", uses: [] }],
      entities: [
        { name: "Order", module: "Sales", fields: [{ label: "Number", kind: "text" }], belongsTo: [{ entity: "Invoice" }] },
        { name: "Invoice", module: "Billing", fields: [{ label: "Number", kind: "text" }], belongsTo: [{ entity: "Order" }] },
      ],
    }));
    expect(r.issues.find((i) => i.code === "module_cycle")?.message).toContain("Sales -> Billing -> Sales");
  });

  it("adds the module a relation needs", () => {
    const r = resolveProject(base({
      entities: [
        { name: "Order", module: "Sales", fields: [{ label: "Number", kind: "text" }], belongsTo: [{ entity: "Customer" }] },
        { name: "Customer", module: "People", fields: [{ label: "Name", kind: "name" }] },
      ],
    }));
    expect(r.project?.modules).toEqual([{ name: "Sales", uses: ["People"] }, { name: "People", uses: [] }]);
  });

  it("checks choices", () => {
    expect(codes(base({ entities: [{ name: "Ticket", fields: [{ label: "Priority", kind: "choice", values: ["High"] }] }] })))
      .toContain("error:choice_without_values");
    expect(codes(base({ entities: [{ name: "Ticket", fields: [{ label: "Priority", kind: "choice", values: ["High", "high"] }] }] })))
      .toContain("error:duplicate_value");
    expect(codes(base({ entities: [{ name: "Ticket", fields: [{ label: "Priority", kind: "choice", values: ["High", "Low"], default: "Medium" }] }] })))
      .toContain("error:default_not_in_values");
  });

  it("checks unique, slug, search and sort", () => {
    expect(codes(base({ entities: [{ name: "Patient", fields: [{ label: "Notes", kind: "longText", unique: true }] }] }))).toContain("error:unique_not_allowed");
    expect(codes(base({ entities: [{ name: "Page", fields: [{ label: "Slug", kind: "slug" }] }] }))).toContain("error:slug_without_name");
    const page = entity(resolveProject(base({ entities: [{ name: "Page", fields: [{ label: "Title", kind: "name" }, { label: "Slug", kind: "slug" }] }] })), "Page");
    expect(page.fields[1]).toMatchObject({ slugFrom: "Title", unique: true, inRequest: false, nullable: false, maxLength: 220 });
    expect(codes(base({ entities: [{ name: "Patient", fields: [{ label: "Name", kind: "name" }], search: ["Phone"] }] }))).toContain("error:unknown_field");
    expect(codes(base({ entities: [{ name: "Patient", fields: [{ label: "Born", kind: "date" }], search: ["Born"] }] }))).toContain("error:not_searchable");
  });

  it("checks what happens on delete", () => {
    const visit = (onDelete: "restrict" | "setNull" | "cascade", required = false) => base({
      entities: [
        { name: "Patient", fields: [{ label: "Name", kind: "name" }] },
        { name: "Visit", fields: [{ label: "Reason", kind: "text" }], belongsTo: [{ entity: "Patient", required, onDelete }] },
      ],
    });
    expect(codes(visit("setNull", true))).toContain("error:set_null_required");
    expect(codes(visit("cascade"))).toEqual(["warning:cascade_delete"]);
    expect(codes(visit("restrict"))).toEqual([]);
  });

  it("stops two members with the same name and suggests 'as'", () => {
    const r = resolveProject(base({
      entities: [
        { name: "Patient", fields: [{ label: "Name", kind: "name" }] },
        { name: "Visit", fields: [{ label: "Patient", kind: "text" }], belongsTo: [{ entity: "Patient" }] },
      ],
    }));
    expect(r.issues[0]).toMatchObject({ code: "duplicate_member" });
    expect(r.issues[0]?.message).toContain('"as"');
  });

  it("warns about options that do not apply and ignores them", () => {
    const r = resolveProject(base({ entities: [{ name: "Patient", fields: [{ label: "Born", kind: "date", maxLength: 10 }] }] }));
    expect(r.issues.map((i) => i.code)).toEqual(["ignored_option"]);
    expect(entity(r, "Patient").fields[0]?.maxLength).toBeUndefined();
  });
});
