import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyGeneration, copyBase, fillRegion, PACKS, planGeneration, resolveProject,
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

  it("adds Row-Level Security for new tables, and the audit log the first time", () => {
    const first = learApi.migration!.patch(p, ["companies"], true);
    expect(first.up).toContain('EnableFor(migrationBuilder, "companies", "audit_events")');
    expect(first.up).toContain("MakeAppendOnly");
    expect(learApi.migration!.patch(p, [], false)).toEqual({ up: "", down: "" });
  });
});
