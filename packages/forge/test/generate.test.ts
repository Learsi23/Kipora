import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { databasePort } from "../src/packs/lear-api/readme.ts";
import {
  applyGeneration, bundledBase, copyBase, fillRegion, PACKS, planGeneration, resolveProject, runForge,
  type ForgeInput, type ForgeProject, type Pack,
} from "../src/index.ts";

const kundkollen = JSON.parse(readFileSync(new URL("../examples/kundkollen-crm.json", import.meta.url), "utf8")) as ForgeInput;
const learApi = PACKS["lear-api"]!;

function project(input: ForgeInput): ForgeProject {
  const { project, issues } = resolveProject(input);
  expect(issues.filter((i) => i.severity === "error")).toEqual([]);
  return project!;
}

const dirs: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "forge-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function write(root: string, rel: string, text: string) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

/** A tiny pack: one owned file per entity and one region in a file of the base. */
const tinyPack: Pack = {
  name: "tiny",
  description: "test pack",
  check: () => [],
  base: {
    sourceName: "Demo",
    exclude: (rel) => rel.startsWith("bin/"),
    edits: () => [
      { file: "src/App.cs", find: "// CUT START", until: "// CUT END\n", replace: "// <forge:list>\n// </forge:list>\n" },
    ],
  },
  files: (p) => p.entities.map((e) => ({ path: `src/${e.name}.cs`, content: `class ${e.name} {}\n` })),
  regions: (p) => [{ file: "src/App.cs", name: "list", content: p.entities.map((e) => `// ${e.name}`).join("\n") }],
};

function tinyBase(): string {
  const base = tempDir();
  write(base, "src/App.cs", "namespace Demo;\n// CUT START\nold domain\n// CUT END\nclass App {}\n");
  write(base, "Demo.slnx", "<Project Path=\"src/Demo.csproj\" />\n");
  write(base, "bin/junk.dll", "x");
  return base;
}

describe("fillRegion", () => {
  it("replaces only the text between the markers and keeps CRLF files CRLF", () => {
    const text = "a\r\n  // <forge:x>\r\n  old\r\n  // </forge:x>\r\nb\r\n";
    expect(fillRegion(text, "x", "new1\nnew2")).toBe("a\r\n  // <forge:x>\r\nnew1\r\nnew2\r\n  // </forge:x>\r\nb\r\n");
  });

  it("returns null when the markers are missing", () => {
    expect(fillRegion("nothing here", "x", "y")).toBeNull();
  });
});

describe("copyBase", () => {
  it("renames, leaves out excluded paths and applies span edits", () => {
    const out = join(tempDir(), "Shop");
    const p = project({ project: "Shop", roles: [{ name: "Admin" }], entities: [{ name: "Order", fields: [{ label: "Code", kind: "text" }] }] });
    copyBase({ baseDir: tinyBase(), outDir: out, pack: tinyPack, project: p });

    expect(readFileSync(join(out, "Shop.slnx"), "utf8")).toContain("src/Shop.csproj");
    expect(readFileSync(join(out, "src/App.cs"), "utf8")).toBe("namespace Shop;\n// <forge:list>\n// </forge:list>\nclass App {}\n");
    expect(() => readFileSync(join(out, "bin/junk.dll"))).toThrow();
  });

  it("refuses a folder that is not empty", () => {
    const out = tempDir();
    write(out, "keep.txt", "mine");
    const p = project({ project: "Shop", roles: [{ name: "Admin" }], entities: [] });
    expect(() => copyBase({ baseDir: tinyBase(), outDir: out, pack: tinyPack, project: p })).toThrow();
  });

  it("stops when an edit does not match exactly once", () => {
    const base = tinyBase();
    write(base, "src/App.cs", "namespace Demo;\nclass App {}\n");
    const p = project({ project: "Shop", roles: [{ name: "Admin" }], entities: [] });
    expect(() => copyBase({ baseDir: base, outDir: join(tempDir(), "x"), pack: tinyPack, project: p })).toThrow();
  });
});

describe("the built-in template", () => {
  it("ships for lear-api, named Starter, with Forge's markers in place and nothing of the old product", () => {
    const dir = bundledBase(learApi)!;
    expect(dir).toBeTruthy();
    expect(JSON.parse(readFileSync(join(dir, "forge-template.json"), "utf8"))).toEqual({ sourceName: "Starter", prepared: true });
    const ctx = readFileSync(join(dir, "src/Starter.Api/Shared/Persistence/AppDbContext.cs"), "utf8");
    expect(ctx).toContain("// <forge:dbsets>");
    expect(ctx).not.toMatch(/Crm|Kundkollen/);
  });

  it("starts a project with the project's name, its own .gitignore and without the template's license", () => {
    const out = join(tempDir(), "Clinic");
    const files = copyBase({ baseDir: bundledBase(learApi)!, outDir: out, pack: learApi, project: project({ ...kundkollen, project: "Clinic" }) });
    expect(files).toContain(".gitignore");
    expect(files).toContain("src/Clinic.Api/Clinic.Api.csproj");
    expect(files.some((f) => /Starter|^LICENSE$|^gitignore$|forge-template\.json/.test(f))).toBe(false);
    expect(readFileSync(join(out, "src/Clinic.Api/Program.cs"), "utf8")).toContain("// <forge:endpoints>");
  });

  it("is used when no boilerplate is given", async () => {
    const r = await runForge({ input: kundkollen, outDir: join(tempDir(), "Crm"), dryRun: true });
    expect(r.ok).toBe(true);
    expect(r.message).toContain("built-in lear-api template");
  });
});

describe("planGeneration", () => {
  const input = (fields: string[]): ForgeInput => ({
    project: "Shop",
    roles: [{ name: "Admin" }],
    entities: fields.map((name) => ({ name, fields: [{ label: "Code", kind: "text" }] })),
  });

  function generated(entities: string[]) {
    const out = join(tempDir(), "Shop");
    const p = project(input(entities));
    copyBase({ baseDir: tinyBase(), outDir: out, pack: tinyPack, project: p });
    applyGeneration(out, planGeneration({ outDir: out, pack: tinyPack, project: p }));
    return out;
  }

  it("creates the files, fills the regions and remembers new tables", () => {
    const out = join(tempDir(), "Shop");
    const p = project(input(["Order"]));
    copyBase({ baseDir: tinyBase(), outDir: out, pack: tinyPack, project: p });
    const plan = planGeneration({ outDir: out, pack: tinyPack, project: p });

    expect(plan.first).toBe(true);
    expect(plan.newTables).toEqual(["orders"]);
    expect(plan.changes.map((c) => `${c.action} ${c.path}`)).toEqual(["create src/Order.cs", "update src/App.cs"]);

    applyGeneration(out, plan);
    expect(readFileSync(join(out, "src/App.cs"), "utf8")).toContain("// <forge:list>\n// Order\n// </forge:list>");
  });

  it("changes nothing on a second run with the same forge.json", () => {
    const out = generated(["Order"]);
    const plan = planGeneration({ outDir: out, pack: tinyPack, project: project(input(["Order"])) });
    expect(plan.changes.every((c) => c.action === "unchanged")).toBe(true);
    expect(plan.first).toBe(false);
    expect(plan.newTables).toEqual([]);
  });

  it("never overwrites a file edited by hand, and deletes files of removed entities", () => {
    const out = generated(["Order", "Invoice"]);
    writeFileSync(join(out, "src/Order.cs"), "class Order { /* mine */ }\n");

    const plan = planGeneration({ outDir: out, pack: tinyPack, project: project(input(["Order", "Customer"])) });
    const actions = Object.fromEntries(plan.changes.map((c) => [c.path, c.action]));
    expect(actions["src/Order.cs"]).toBe("unchanged");
    expect(actions["src/Invoice.cs"]).toBe("delete");
    expect(actions["src/Customer.cs"]).toBe("create");
    expect(plan.newTables).toEqual(["customers"]);
  });

  it("reports a conflict when a hand-edited file would change", () => {
    const out = generated(["Order"]);
    writeFileSync(join(out, "src/Order.cs"), "class Order { /* mine */ }\n");
    const changed: Pack = { ...tinyPack, files: (p) => p.entities.map((e) => ({ path: `src/${e.name}.cs`, content: `sealed class ${e.name} {}\n` })) };

    const plan = planGeneration({ outDir: out, pack: changed, project: project(input(["Order"])) });
    expect(plan.changes.find((c) => c.path === "src/Order.cs")?.action).toBe("conflict");

    applyGeneration(out, plan);
    expect(readFileSync(join(out, "src/Order.cs"), "utf8")).toContain("mine");
  });

  it("reports a conflict when a region's markers were removed", () => {
    const out = generated(["Order"]);
    writeFileSync(join(out, "src/App.cs"), "class App {}\n");
    const plan = planGeneration({ outDir: out, pack: tinyPack, project: project(input(["Order", "Customer"])) });
    expect(plan.changes.find((c) => c.path === "src/App.cs")?.action).toBe("conflict");
  });
});

describe("lear-api pack", () => {
  const p = project(kundkollen);

  it("accepts the Kundkollen CRM", () => {
    expect(learApi.check(p).filter((i) => i.severity === "error")).toEqual([]);
  });

  it("writes every layer of every entity and a test file each", () => {
    const paths = learApi.files(p).map((f) => f.path);
    for (const e of ["Company", "Contact", "Deal", "Activity"]) {
      for (const part of [`Domain/${e}.cs`, `Persistence/${e}Configuration.cs`, `Contracts/${e}Contracts.cs`,
        `Validators/${e}RequestValidator.cs`, `Services/${e}Service.cs`, `Endpoints/${e}Endpoints.cs`]) {
        expect(paths).toContain(`src/Kundkollen.Api/Modules/Crm/${part}`);
      }
      expect(paths).toContain(`tests/Kundkollen.IntegrationTests/Forge/${e}ApiTests.cs`);
    }
    expect(paths).toContain("src/Kundkollen.Api/Modules/Crm/Domain/DealStage.cs");
  });

  it("puts composite tenant keys and policies into the code", () => {
    const files = Object.fromEntries(learApi.files(p).map((f) => [f.path, f.content]));
    const deal = files["src/Kundkollen.Api/Modules/Crm/Persistence/DealConfiguration.cs"]!;
    expect(deal).toContain("HasForeignKey(x => new { x.TenantId, x.CompanyId })");
    expect(files["src/Kundkollen.Api/Modules/Crm/Endpoints/CompanyEndpoints.cs"]).toContain("RequireAccess(");
    const regions = learApi.regions(p).find((r) => r.name === "user-references")!;
    expect(regions.content).toContain("Entity<Deal>()");
  });

  it("refuses SQL Server, a missing Admin role and required references in a circle", () => {
    const sql = project({ ...kundkollen, database: "sqlserver" });
    expect(learApi.check(sql).map((i) => i.code)).toContain("pack_postgres_only");

    const noAdmin = project({ project: "Shop", roles: [{ name: "Staff" }], entities: [] });
    expect(learApi.check(noAdmin).map((i) => i.code)).toContain("pack_needs_admin");

    const circle = project({
      project: "Shop",
      roles: [{ name: "Admin" }],
      entities: [
        { name: "Egg", fields: [{ label: "Code", kind: "text" }], belongsTo: [{ entity: "Hen", required: true }] },
        { name: "Hen", fields: [{ label: "Code", kind: "text" }], belongsTo: [{ entity: "Egg", required: true }] },
      ],
    });
    expect(learApi.check(circle).map((i) => i.code)).toContain("required_cycle");
  });

  it("gives personal entities export and erasure (GDPR), audited, and leaves the others alone", () => {
    const files = Object.fromEntries(learApi.files(p).map((f) => [f.path, f.content]));
    const crm = "src/Kundkollen.Api/Modules/Crm";
    const service = files[`${crm}/Services/ContactService.cs`]!;
    expect(files[`${crm}/Endpoints/ContactEndpoints.cs`]).toContain('MapGet("/{id:guid}/personal-data"');
    expect(files[`${crm}/Endpoints/ContactEndpoints.cs`]).toContain('MapDelete("/{id:guid}/personal-data"');
    expect(service).toContain("AuditActions.PersonalDataExported");
    expect(service).toContain("AuditActions.PersonalDataAnonymized");
    // the email stays unique after erasing; deleting also erases; an anonymized row cannot be written back
    expect(service).toMatch(/entity\.Email = \$"erased-\{entity\.Id:N\}@erased\.invalid";|entity\.Email = null;/);
    expect(service).toContain("Erase(entity);");
    expect(service).toContain("CrmErrors.ContactAnonymized");
    expect(files[`${crm}/Contracts/ContactContracts.cs`]).toContain("record ContactPersonalData(");
    // the CRM declares its own "Anonymized at": Forge does not add a second one
    expect(files[`${crm}/Domain/Contact.cs`]!.match(/AnonymizedAt/g)).toHaveLength(1);
    expect(files["tests/Kundkollen.IntegrationTests/Forge/ContactApiTests.cs"]).toContain("Personal_data_can_be_exported_and_anonymized");

    expect(files[`${crm}/Endpoints/DealEndpoints.cs`]).not.toContain("personal-data");
    expect(files[`${crm}/Services/DealService.cs`]).not.toContain("IAuditLog");
  });

  it("refuses an AnonymizedAt that is not an optional date on a personal entity", () => {
    const bad = project({ project: "Shop", roles: [{ name: "Admin" }], entities: [
      { name: "Customer", personalData: true, fields: [{ label: "Name", kind: "text", required: true }, { label: "Anonymized at", kind: "text" }] },
    ] });
    expect(learApi.check(bad).map((i) => i.code)).toContain("pack_reserved_field");
  });

  it("writes a Razor Pages site that calls the API, only when the design asks for one", () => {
    expect(learApi.files(p).some((f) => f.path.includes(".Web/"))).toBe(false);
    expect(learApi.files(p).find((f) => f.path === "Kundkollen.slnx")!.content).not.toContain(".Web");

    const site = project({ ...kundkollen, frontend: "razorPages" });
    const files = Object.fromEntries(learApi.files(site).map((f) => [f.path, f.content]));
    const web = "src/Kundkollen.Web";
    expect(files["Kundkollen.slnx"]).toContain(`${web}/Kundkollen.Web.csproj`);
    expect(files["Kundkollen.slnLaunch"]).toContain("Kundkollen.Web.csproj");
    // every page needs a role, and the site never keeps cookies of one person for another
    expect(files[`${web}/Program.cs`]).toContain('AuthorizeFolder("/")');
    expect(files[`${web}/Program.cs`]).toContain("UseCookies = false");
    expect(files[`${web}/Pages/Deals/Index.cshtml.cs`]).toContain("[Authorize(Roles = AppAccess.Deals.Read)]");
    expect(files[`${web}/Pages/Deals/Delete.cshtml.cs`]).toContain("[Authorize(Roles = AppAccess.Deals.Delete)]");
    // a reference becomes a drop-down, a personal entity gets export and anonymize
    expect(files[`${web}/Pages/Deals/Create.cshtml`]).toContain('asp-items="Model.CompanyOptions"');
    expect(files[`${web}/Pages/Contacts/Edit.cshtml.cs`]).toContain("OnGetExportAsync");
    expect(files[`${web}/Pages/Contacts/Anonymize.cshtml.cs`]).toContain("/personal-data");
    expect(files[`${web}/Pages/Deals/Anonymize.cshtml.cs`]).toBeUndefined();
  });

  it("lets administrators manage users: API, audit, tests and (with a site) a Users page", () => {
    const files = Object.fromEntries(learApi.files(p).map((f) => [f.path, f.content]));
    const id = "src/Kundkollen.Api/Modules/Identity";
    const endpoints = files[`${id}/Endpoints/UserEndpoints.cs`]!;
    expect(endpoints).toContain('MapGroup("/api/users")');
    expect(endpoints).toContain("RequireAuthorization(AppPolicies.AdminOnly)");
    expect(endpoints).toContain('MapPut("/{id:guid}/role"');
    expect(endpoints).toContain(".WithValidation<CreateUserRequest>()");
    const service = files[`${id}/Services/UserAccountService.cs`]!;
    expect(service).toContain("UserAuditActions.Invited");
    expect(service).toContain("UpdateSecurityStampAsync");
    expect(files[`${id}/Validators/UserAccountValidators.cs`]).toContain("AppRoles.All.Contains(role");
    expect(learApi.regions(p).find((r) => r.name === "services")!.content).toContain(".AddUserManagement()");
    expect(learApi.regions(p).find((r) => r.name === "endpoints")!.content).toContain("app.MapUserEndpoints();");

    // a Member signs in and is refused user management and deleting companies (Admin only)
    const tests = files["tests/Kundkollen.IntegrationTests/Forge/UserManagementTests.cs"]!;
    expect(tests).toContain("An_administrator_adds_a_member_who_can_then_sign_in");
    expect(tests).toContain("A_member_cannot_manage_users_nor_delete_companies");
    expect(tests).toContain('DeleteAsync(new Uri($"/api/companies/{Guid.NewGuid()}"');

    // only Admin: no tests that need a second role
    const solo = project({ project: "Solo", roles: [{ name: "Admin" }], entities: [] });
    const soloTests = learApi.files(solo).find((f) => f.path.endsWith("UserManagementTests.cs"))!.content;
    expect(soloTests).toContain("An_administrator_adds_a_admin_who_can_then_sign_in");
    expect(soloTests).not.toContain("A_new_role_ends_the_old_sessions");
    expect(learApi.regions(solo).find((r) => r.name === "services")!.content).toBe("builder.Services\n    .AddUserManagement();");

    expect(Object.keys(files).some((f) => f.includes("Pages/Users"))).toBe(false);
    const site = Object.fromEntries(learApi.files(project({ ...kundkollen, frontend: "razorPages" })).map((f) => [f.path, f.content]));
    const web = "src/Kundkollen.Web";
    expect(site[`${web}/Pages/Users/Index.cshtml.cs`]).toContain("[Authorize(Roles = AppAccess.Users.Manage)]");
    expect(site[`${web}/Pages/Users/Index.cshtml.cs`]).toContain("OnPostDeactivateAsync");
    expect(site[`${web}/Pages/Users/Create.cshtml.cs`]).toContain('PostAsync<UserAccountResponse>("/api/users"');
    expect(site[`${web}/AppAccess.cs`]).toContain('Roles = ["Admin", "Member"]');
    expect(site[`${web}/Pages/Shared/_Layout.cshtml`]).toContain('asp-page="/Users/Index"');
    expect(site[`${web}/Models/UserModels.cs`]).toContain('Role { get; set; } = "Member";');
  });

  it("writes the project's own README instead of the boilerplate's", () => {
    expect(learApi.base.exclude("README.md")).toBe(true);
    const readme = learApi.files(p).find((f) => f.path === "README.md")!.content;
    expect(readme).toContain("# Kundkollen");
    expect(readme).toContain("| Company | `/api/companies` | Admin, Member | Admin, Member | Admin |");
    expect(readme).toContain("npx kipora forge setup .");
    expect(readme).toContain(`port ${databasePort(p)}`);
    expect(learApi.base.transform!("docker-compose.yml", '      - "127.0.0.1:5446:5432"\n', p)).toBe(`      - "127.0.0.1:${databasePort(p)}:5432"\n`);
    expect(learApi.base.transform!("src/Kundkollen.Api/appsettings.Development.json", "Host=localhost;Port=5446;Database=x", p))
      .toBe(`Host=localhost;Port=${databasePort(p)};Database=x`);
    expect(databasePort({ project: "Cykelkungen" })).not.toBe(databasePort({ project: "Teamdesk" }));
    expect(readme).not.toContain("Kundkollen.Web");
    const site = learApi.files(project({ ...kundkollen, frontend: "razorPages" })).find((f) => f.path === "README.md")!.content;
    expect(site).toContain("dotnet run --project src/Kundkollen.Web");
  });

  it("refuses an entity that would take the users' route", () => {
    const clash = project({ project: "Shop", roles: [{ name: "Admin" }], entities: [
      { name: "Person", plural: "Users", fields: [{ label: "Name", kind: "text", required: true }] },
    ] });
    expect(learApi.check(clash).map((i) => i.code)).toContain("pack_name_clash");
  });

  it("shows the API with Scalar, Swagger UI or nothing, and F5 opens that page", () => {
    const swagger = project({ ...kundkollen, apiDocs: "swagger" });
    const edits = learApi.base.edits(swagger);
    expect(edits.some((e) => e.replace.includes("UseSwaggerUI"))).toBe(true);
    expect(edits.some((e) => e.replace.includes("Swashbuckle.AspNetCore.SwaggerUI"))).toBe(true);
    expect(learApi.base.edits(p).some((e) => String(e.find).includes("Scalar"))).toBe(false);
    const launch = '{ "http": { "launchBrowser": true, "applicationUrl": "http://localhost:5265" } }';
    expect(learApi.base.transform!("src/Kundkollen.Api/Properties/launchSettings.json", launch, swagger)).toContain('"launchUrl": "swagger"');
  });

  it("adds Row-Level Security for new tables, and the audit log the first time", () => {
    const first = learApi.migration!.patch(p, ["companies"], true);
    expect(first.up).toContain('EnableFor(migrationBuilder, "companies", "audit_events")');
    expect(first.up).toContain("MakeAppendOnly");
    expect(learApi.migration!.patch(p, [], false)).toEqual({ up: "", down: "" });
  });
});
