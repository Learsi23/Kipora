import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MemoryStore } from "@kipora/ledger";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { Kipora } from "@kipora/core";
import { createApi, generateApiKey } from "@kipora/server";
import { PACKS, resolveProject, type Runner } from "@kipora/forge";
import { ForgeStudio, StudioRuntime, StudioStore, parseBases, studioRoutes } from "../src/index.ts";

const admin = generateApiKey("admin", ["studio"]);

/** A boilerplate with only the text lear-api cuts out of Kundkollen, so copyBase works without the real one. */
function fakeBase(): string {
  const dir = mkdtempSync(join(tmpdir(), "forge-base-"));
  const { project } = resolveProject({ project: "Kundkollen", roles: [{ name: "Admin" }], entities: [] });
  const files = new Map<string, string>();
  for (const e of PACKS["lear-api"]!.base.edits(project!)) files.set(e.file, (files.get(e.file) ?? "") + e.find + (e.until ?? "") + "\n");
  for (const [file, text] of files) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}

/** dotnet, pretended: "ef migrations add X" writes a migration file; everything else succeeds. */
function fakeDotnet(calls: string[]): Runner {
  return async (cmd, args, cwd) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    if (args[0] === "ef" && args[1] === "migrations") {
      const dir = join(cwd, args[args.indexOf("--project") + 1]!, args[args.indexOf("--output-dir") + 1]!);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `20270101000000_${args[3]}.cs`), [
        "public partial class X : Migration",
        "{",
        "        protected override void Up(MigrationBuilder migrationBuilder)",
        "        {",
        "            migrationBuilder.CreateTable(name: \"companies\");",
        "        }",
        "",
        "        protected override void Down(MigrationBuilder migrationBuilder)",
        "        {",
        "            migrationBuilder.DropTable(name: \"companies\");",
        "        }",
        "}",
      ].join("\n"));
    }
    return { ok: true, output: "Passed!  - Failed: 0, Passed: 1" };
  };
}

const crmForm = {
  project: "ShopCrm",
  roles: [{ name: "Admin" }, { name: "Member" }],
  entities: [
    { name: "Company", fields: [{ label: "Name", kind: "name", required: true }, { label: "Website", kind: "url" }] },
    { name: "Contact", personalData: true, fields: [{ label: "Full name", kind: "name", required: true }, { label: "Email", kind: "email" }],
      belongsTo: [{ entity: "Company", required: true }] },
  ],
};

function setup(script: Parameters<typeof mockProvider>[0]["script"] = [], withForge = true) {
  const llm = mockProvider({ id: "m", script });
  const kipora = new Kipora({ store: new MemoryStore(), providers: [llm], agents: [] });
  const store = new StudioStore(":memory:");
  const runtime = new StudioRuntime({ kipora, store, model: router({ tiers: ["m/x"] }) });
  const root = mkdtempSync(join(tmpdir(), "forge-root-"));
  const calls: string[] = [];
  const forge = withForge
    ? new ForgeStudio({ kipora, store, model: router({ tiers: ["m/x"] }), root, bases: { "lear-api": fakeBase() }, runner: fakeDotnet(calls) })
    : undefined;
  const app = createApi({ kipora, keys: [admin.entry], onError: () => {}, routes: studioRoutes(runtime, { models: ["m/x"] }, forge) });
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method, headers: { authorization: `Bearer ${admin.key}`, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() as any };
  };
  return { call, store, forge: forge!, root, calls, llm };
}

describe("Studio projects (Kipora Forge)", () => {
  it("is off unless a folder is configured", async () => {
    const { call } = setup([], false);
    expect((await call("GET", "/studio/api/info")).body.forge).toEqual({ enabled: false });
    expect((await call("GET", "/studio/api/projects")).status).toBe(404);
  });

  it("reads the boilerplates from the .env", () => {
    expect(parseBases("lear-api=C:/Source/MyProjects/Kundkollen; other = D:/x ")).toEqual({ "lear-api": "C:/Source/MyProjects/Kundkollen", other: "D:/x" });
  });

  it("creates an empty project, saves a schema and shows its checks", async () => {
    const { call, root } = setup();
    expect((await call("POST", "/studio/api/projects", { id: "shop-crm" })).status).toBe(201);
    expect((await call("POST", "/studio/api/projects", { id: "shop-crm" })).status).toBe(409);
    expect((await call("POST", "/studio/api/projects", { id: "../etc" })).status).toBe(400);

    const got = await call("GET", "/studio/api/projects/shop-crm");
    expect(got.body.folder).toBe(join(root, "shop-crm"));
    expect(got.body.check.ok).toBe(true);

    const bad = await call("PUT", "/studio/api/projects/shop-crm", { form: { ...crmForm, roles: [{ name: "Member" }] } });
    expect(bad.body.check.ok).toBe(false);
    expect(bad.body.check.issues.map((i: any) => i.code)).toContain("pack_needs_admin");
    expect((await call("POST", "/studio/api/projects/shop-crm/generate", {})).status).toBe(422);

    const good = await call("PUT", "/studio/api/projects/shop-crm", { form: crmForm });
    expect(good.body.check.ok).toBe(true);
    expect(good.body.check.summary.entities.map((e: any) => e.name)).toEqual(["Company", "Contact"]);
  });

  it("previews, generates in the background, and the second time changes nothing", async () => {
    const { call, forge, root, calls } = setup();
    await call("POST", "/studio/api/projects", { id: "shop-crm" });
    await call("PUT", "/studio/api/projects/shop-crm", { form: crmForm });

    const plan = await call("POST", "/studio/api/projects/shop-crm/plan");
    expect(plan.body.message).toContain("Would create");
    expect(existsSync(join(root, "shop-crm"))).toBe(false);

    expect((await call("POST", "/studio/api/projects/shop-crm/generate", { verify: true })).status).toBe(202);
    const run = await forge.settled("shop-crm");
    expect(run?.result?.ok).toBe(true);
    expect(run?.result?.verify?.ok).toBe(true);
    expect(calls.some((c) => c.startsWith("dotnet ef migrations add InitialCreate"))).toBe(true);

    const folder = join(root, "shop-crm");
    expect(existsSync(join(folder, "src/ShopCrm.Api/Modules/Main/Endpoints/CompanyEndpoints.cs"))).toBe(true);
    expect(JSON.parse(readFileSync(join(folder, "forge.json"), "utf8")).project).toBe("ShopCrm");
    const migrations = join(folder, "src/ShopCrm.Api/Shared/Persistence/Migrations");
    const migration = readFileSync(join(migrations, readdirSync(migrations)[0]!), "utf8");
    expect(migration).toContain('EnableFor(migrationBuilder, "companies", "contacts", "audit_events")');

    const got = await call("GET", "/studio/api/projects/shop-crm");
    expect(got.body.generated).toBe(true);
    expect(got.body.lastRun).toMatchObject({ ok: true, tests: "passed", migration: expect.stringContaining("InitialCreate") });

    const again = await call("POST", "/studio/api/projects/shop-crm/plan");
    expect(again.body.changes.every((c: any) => c.action === "unchanged")).toBe(true);
  });

  it("forgets a project without touching its folder", async () => {
    const { call, forge, root } = setup();
    await call("POST", "/studio/api/projects", { id: "shop-crm" });
    await call("PUT", "/studio/api/projects/shop-crm", { form: crmForm });
    await call("POST", "/studio/api/projects/shop-crm/generate", {});
    await forge.settled("shop-crm");
    expect((await call("DELETE", "/studio/api/projects/shop-crm")).body).toEqual({ deleted: true, folderKept: true });
    expect(existsSync(join(root, "shop-crm", "forge.json"))).toBe(true);
    expect((await call("GET", "/studio/api/projects/shop-crm")).status).toBe(404);
  });

  it("the assistant creates a project from a description, retrying when its first schema has errors", async () => {
    const wrong = { ...crmForm, entities: [{ ...crmForm.entities[1], belongsTo: [{ entity: "Customer", required: true }] }] };
    const { call, llm } = setup([
      callTool("propose_schema", wrong),
      callTool("propose_schema", crmForm),
      say("I made Company and Contact."),
    ]);
    const r = await call("POST", "/studio/api/forge/assistant", { message: "I keep companies and their contacts", thread: "thread-0001" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, id: "shop-crm", created: true, reply: "I made Company and Contact." });
    // the first schema came back to the model with the error, in words it can fix
    expect(JSON.stringify(llm.calls[1]!.messages)).toContain("Customer");

    const got = await call("GET", "/studio/api/projects/shop-crm");
    expect(got.body.form.entities[1].allowPublicWrite).toBe(false);
    expect(got.body.check.ok).toBe(true);
  });

  it("the assistant changes a project, and what it dropped is shown", async () => {
    const smaller = { ...crmForm, entities: [{ ...crmForm.entities[0], fields: [crmForm.entities[0]!.fields[0]] }, crmForm.entities[1]] };
    const { call, store } = setup([callTool("propose_schema", smaller), say("Done.")]);
    await call("POST", "/studio/api/projects", { id: "shop-crm" });
    // a person set an option the assistant's form does not have: it must survive the change
    await call("PUT", "/studio/api/projects/shop-crm", { form: { ...crmForm, entities: [{ ...crmForm.entities[0], search: ["Name", "Website"] }, crmForm.entities[1]] } });

    const r = await call("POST", "/studio/api/forge/assistant", { message: "remove the website", thread: "thread-0002", project: "shop-crm" });
    expect(r.body.changes).toEqual([{ code: "field_removed", entity: "Company", field: "Website" }]);
    expect((store.project("shop-crm")!.form as any).entities[0].search).toEqual(["Name"]);
  });
});
