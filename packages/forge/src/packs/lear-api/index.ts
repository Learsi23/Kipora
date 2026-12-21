import { randomUUID } from "node:crypto";
import type { ForgeIssue, ForgeProject } from "../../resolve.ts";
import type { BaseEdit, GeneratedFile, Pack } from "../../pack.ts";
import {
  configurationFile, contractsFile, domainFile, endpointsFile, enumFile, errorsFile, moduleFile, serviceFile, validatorFile,
} from "./entity.ts";
import {
  apiDir, apiKeysFile, architectureTestsFile, authorizationFile, contextDbSets, contextUserReferences, contextUsings, policiesFile,
  programEndpoints, programServices, programUsings, rolesFile, scopesFile, testFactoryFile, testsDir,
} from "./project.ts";
import { str } from "./csharp.ts";
import { apiHelperFile, apiKeyTestsFile, entityTestsFile, samplesFile } from "./tests.ts";
import { solutionFile, solutionLaunchFile, webFiles } from "./web.ts";
import { USERS_ROUTE, userFiles } from "./users.ts";
import { databasePort, readmeFile } from "./readme.ts";

/**
 * lear-api: your Lear.Foundation boilerplate, as Kundkollen left it (composite foreign keys
 * per tenant, PostgreSQL Row-Level Security, an append-only audit log), without the CRM.
 */

/** Files of the boilerplate that Forge writes itself, from forge.json. */
const OWNED_IN_BASE = [
  /^README\.md$/,
  /^[^/]+\.slnx$/,
  /^src\/[^/]+\.Api\/Shared\/Security\/AppRoles\.cs$/,
  /^src\/[^/]+\.Api\/Shared\/Security\/AppPolicies\.cs$/,
  /^src\/[^/]+\.Api\/Shared\/Extensions\/AuthorizationExtensions\.cs$/,
  /^tests\/[^/]+\.IntegrationTests\/ArchitectureTests\.cs$/,
  /^tests\/[^/]+\.IntegrationTests\/IntegrationTestFactory\.cs$/,
];

function check(p: ForgeProject): ForgeIssue[] {
  const issues: ForgeIssue[] = [];
  const add = (severity: ForgeIssue["severity"], code: string, path: string, message: string) => issues.push({ code, severity, path, message });

  if (p.database !== "postgres") {
    add("error", "pack_postgres_only", "database", "lear-api (from Kundkollen) uses PostgreSQL Row-Level Security: set \"database\": \"postgres\".");
  }
  if (!p.roles.some((r) => r.name === "Admin")) {
    add("error", "pack_needs_admin", "roles", "lear-api seeds an administrator with the role Admin: add a role called Admin.");
  }

  p.entities.forEach((e, i) => {
    const own = e.personalData ? e.fields.find((f) => f.name === "AnonymizedAt") : undefined;
    if (own && (own.kind !== "dateTime" || !own.nullable)) {
      add("error", "pack_reserved_field", `entities[${i}]`,
        `${e.name} holds personal data, so Forge fills AnonymizedAt itself: make it an optional date and time, or rename it.`);
    }
  });

  // user management is built in: /api/users and the Users pages belong to it
  p.entities.forEach((e, i) => {
    if (e.route === USERS_ROUTE || e.plural === "Users" || e.name === "UserAccount") {
      add("error", "pack_name_clash", `entities[${i}]`,
        `${e.name} would use ${USERS_ROUTE}, where lear-api already manages the people who sign in. Rename it (Customer, Member...) or give it another route.`);
    }
  });

  const taken = new Map<string, string>();
  for (const m of p.modules) taken.set(m.name, `module ${m.name}`);
  p.entities.forEach((e, i) => {
    if (taken.has(e.name)) add("error", "pack_name_clash", `entities[${i}]`, `${e.name} is also the name of a ${taken.get(e.name)}: C# would confuse them.`);
    taken.set(e.name, `entity ${e.name}`);
  });
  p.entities.forEach((e, i) => {
    for (const f of e.fields) {
      if (!f.enum) continue;
      const other = taken.get(f.enum.name);
      if (other && other !== `enum of ${e.name}.${f.name}`) {
        add("error", "pack_name_clash", `entities[${i}]`, `The choice ${e.name}.${f.name} would create the enum ${f.enum.name}, which is already a ${other}. Give it another enumName.`);
      }
      taken.set(f.enum.name, `enum of ${e.name}.${f.name}`);
    }
  });

  // required references in a circle: no row could ever be the first one
  const visit = (name: string, path: string[]): string[] | null => {
    if (path.includes(name)) return [...path.slice(path.indexOf(name)), name];
    const e = p.entities.find((x) => x.name === name);
    for (const r of e?.relations ?? []) {
      if (!r.required || r.toUser) continue;
      const c = visit(r.target, [...path, name]);
      if (c) return c;
    }
    return null;
  };
  for (const e of p.entities) {
    const cycle = visit(e.name, []);
    if (cycle) {
      add("error", "required_cycle", "entities", `Required references go round in a circle (${cycle.join(" -> ")}): no ${cycle[0]} could be created first. Make one of them optional.`);
      break;
    }
  }

  p.entities.forEach((e, i) => {
    const across = p.entities.flatMap((d) => d.module === e.module ? [] : d.relations.filter((r) => r.target === e.name).map(() => d.name));
    if (across.length) {
      add("warning", "pack_cross_module_delete", `entities[${i}]`, `${[...new Set(across)].join(", ")} (another module) point at ${e.name}; deleting a ${e.name} does not check them yet.`);
    }
  });
  return issues;
}

function files(p: ForgeProject): GeneratedFile[] {
  const out: GeneratedFile[] = [];
  const api = apiDir(p);
  const tests = testsDir(p);
  const ns = p.namespace;

  out.push({ path: `${api}/Shared/Security/AppRoles.cs`, content: rolesFile(p) });
  out.push({ path: `${api}/Shared/Security/AppPolicies.cs`, content: policiesFile(p) });
  out.push({ path: `${api}/Shared/Extensions/AuthorizationExtensions.cs`, content: authorizationFile(p) });
  out.push({ path: `${api}/Shared/Security/AppScopes.cs`, content: scopesFile(p) });
  out.push({ path: `${api}/Shared/Security/ApiKeyEndpoints.cs`, content: apiKeysFile(p) });
  out.push({ path: `${tests}/ArchitectureTests.cs`, content: architectureTestsFile(p) });
  out.push({ path: `${tests}/IntegrationTestFactory.cs`, content: testFactoryFile(p) });
  out.push(...userFiles(p));
  out.push({ path: "README.md", content: readmeFile(p) });

  for (const mod of p.modules) {
    const m = mod.name;
    const dir = `${api}/Modules/${m}`;
    out.push({ path: `${dir}/${m}Module.cs`, content: moduleFile(p, ns, m) });
    out.push({ path: `${dir}/Services/${m}Errors.cs`, content: errorsFile(p, ns, m) });
    for (const e of p.entities.filter((x) => x.module === m)) {
      const c = { p, e, ns, m };
      out.push({ path: `${dir}/Domain/${e.name}.cs`, content: domainFile(c) });
      for (const f of e.fields) if (f.enum) out.push({ path: `${dir}/Domain/${f.enum.name}.cs`, content: enumFile(c, f.enum) });
      out.push({ path: `${dir}/Persistence/${e.name}Configuration.cs`, content: configurationFile(c) });
      out.push({ path: `${dir}/Contracts/${e.name}Contracts.cs`, content: contractsFile(c) });
      out.push({ path: `${dir}/Validators/${e.name}RequestValidator.cs`, content: validatorFile(c) });
      out.push({ path: `${dir}/Services/${e.name}Service.cs`, content: serviceFile(c) });
      out.push({ path: `${dir}/Endpoints/${e.name}Endpoints.cs`, content: endpointsFile(c) });
      out.push({ path: `${tests}/Forge/${e.name}ApiTests.cs`, content: entityTestsFile(p, e) });
    }
  }
  out.push({ path: `${p.project}.slnx`, content: solutionFile(p) });
  if (p.frontend === "razorPages") {
    out.push({ path: `${p.project}.slnLaunch`, content: solutionLaunchFile(p) });
    out.push(...webFiles(p));
  }
  if (p.entities.length) {
    out.push({ path: `${tests}/Forge/ForgeApi.cs`, content: apiHelperFile(p) });
    out.push({ path: `${tests}/Forge/ForgeSamples.cs`, content: samplesFile(p) });
    const keys = apiKeyTestsFile(p);
    if (keys) out.push({ path: `${tests}/Forge/ApiKeyTests.cs`, content: keys });
  }
  return out;
}

/** The boilerplate shows its API with Scalar; Swagger UI or nothing instead, as the design asks. */
function apiDocsEdits(p: ForgeProject): BaseEdit[] {
  const P = p.project;
  // The API's own rule (no scripts, nothing loaded) would leave the documentation page blank.
  // It is mapped only while developing, so only its own address gets a looser rule.
  const docsPolicy: BaseEdit[] = p.apiDocs === "none" ? [] : [{
    file: `src/${P}.Api/Shared/Middleware/SecurityHeadersMiddleware.cs`,
    find: `        headers["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'";\n`,
    replace: [
      `        // The documentation page (only mapped while developing) is the one page here: it needs its own scripts.`,
      `        headers["Content-Security-Policy"] = context.Request.Path.StartsWithSegments("/${p.apiDocs === "swagger" ? "swagger" : "scalar"}", StringComparison.OrdinalIgnoreCase)`,
      `            ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-ancestors 'none'"`,
      `            : "default-src 'none'; frame-ancestors 'none'";`,
      "",
    ].join("\n"),
  }];
  if (p.apiDocs === "scalar") return docsPolicy;
  const program = `src/${P}.Api/Program.cs`;
  const csproj = `src/${P}.Api/${P}.Api.csproj`;
  const scalarPackage = /    <PackageReference Include="Scalar\.AspNetCore" Version="[^"]+" \/>\n/;
  return [
    { file: program, find: "using Scalar.AspNetCore;\n\n", replace: "" },
    {
      file: program,
      find: "    app.MapScalarApiReference().AllowAnonymous();\n",
      // The OpenAPI document itself stays: Kipora's agent reads it to know the API.
      replace: p.apiDocs === "swagger" ? '    app.UseSwaggerUI(options => options.SwaggerEndpoint("/openapi/v1.json", "v1"));\n' : "",
    },
    {
      file: csproj,
      find: scalarPackage,
      replace: p.apiDocs === "swagger" ? '    <PackageReference Include="Swashbuckle.AspNetCore.SwaggerUI" Version="11.0.1" />\n' : "",
    },
    ...docsPolicy,
  ];
}

/** Where F5 opens the browser: the API's documentation page. */
const DOCS_URL = { scalar: "scalar/v1", swagger: "swagger", none: "openapi/v1.json" } as const;

export const learApi: Pack = {
  name: "lear-api",
  description: "ASP.NET Core multi-tenant API from Lear.Foundation, with Kundkollen's PostgreSQL Row-Level Security",
  check,

  base: {
    sourceName: "Kundkollen",
    exclude(rel) {
      if (/(^|\/)(bin|obj|\.vs|\.git|\.claude|\.forge|TestResults|node_modules)(\/|$)/.test(rel)) return true;
      if (rel === "forge.json") return true;
      if (/^src\/[^/]+\.Api\/Shared\/Persistence\/Migrations\//.test(rel)) return true;
      // the boilerplate's own domain modules: only Identity is kept
      const mod = /^src\/[^/]+\.Api\/Modules\/([^/]+)\//.exec(rel);
      if (mod && mod[1] !== "Identity") return true;
      return OWNED_IN_BASE.some((re) => re.test(rel));
    },
    edits(p) {
      const P = p.project;
      const ctx = `src/${P}.Api/Shared/Persistence/AppDbContext.cs`;
      const program = `src/${P}.Api/Program.cs`;
      const authTests = `tests/${P}.IntegrationTests/AuthenticationTests.cs`;
      return [
        ...apiDocsEdits(p),
        {
          file: `src/${P}.Api/Shared/Extensions/SharedServicesExtensions.cs`,
          find: "using FluentValidation;\n",
          replace: "using System.Globalization;\n\nusing FluentValidation;\n",
        },
        {
          // Without this, the messages follow the language of the server's Windows (Swedish, Spanish...).
          file: `src/${P}.Api/Shared/Extensions/SharedServicesExtensions.cs`,
          find: "        services.AddValidatorsFromAssembly(typeof(SharedServicesExtensions).Assembly, includeInternalTypes: true);\n",
          replace: "        services.AddValidatorsFromAssembly(typeof(SharedServicesExtensions).Assembly, includeInternalTypes: true);\n\n" +
            "        // Error messages in English, whatever the language of the server's Windows.\n" +
            '        ValidatorOptions.Global.LanguageManager.Culture = CultureInfo.GetCultureInfo("en");\n',
        },
        {
          // The reference page says what THIS API is, not what the template was.
          file: `src/${P}.Api/Shared/Extensions/OpenApiExtensions.cs`,
          find: 'Description = "Multi-tenant API boilerplate: Identity, JWT with refresh rotation, and a product catalogue."',
          replace: `Description = ${str(p.description ?? `The ${P} API.`)}`,
        },
        { file: ctx, find: `using ${P}.Api.Modules.Crm.Domain;\n`, replace: "// <forge:usings>\n// </forge:usings>\n", inTemplate: true },
        {
          file: ctx,
          find: "    // CRM\n    public DbSet<Company> Companies => Set<Company>();\n    public DbSet<Contact> Contacts => Set<Contact>();\n" +
            "    public DbSet<Deal> Deals => Set<Deal>();\n    public DbSet<Activity> Activities => Set<Activity>();\n",
          replace: "    // <forge:dbsets>\n    // </forge:dbsets>\n",
          inTemplate: true,
        },
        {
          file: ctx,
          find: [
            "    /// <summary>",
            "    /// Deal owners and activity authors are users of the SAME tenant. A composite foreign key",
            "    /// (tenant_id, user_id) makes the database itself refuse anything else. It lives here,",
            "    /// not in the CRM module, because the user entity belongs to the Identity module.",
            "    /// </summary>",
            "    private static void ReferenceUsersWithinTenant(ModelBuilder builder)",
            "    {",
            "        builder.Entity<Deal>()",
            "            .HasOne<ApplicationUser>()",
            "            .WithMany()",
            "            .HasForeignKey(d => new { d.TenantId, d.OwnerId })",
            "            .HasPrincipalKey(u => new { u.TenantId, u.Id })",
            "            .OnDelete(DeleteBehavior.Restrict);",
            "",
            "        builder.Entity<Activity>()",
            "            .HasOne<ApplicationUser>()",
            "            .WithMany()",
            "            .HasForeignKey(a => new { a.TenantId, a.UserId })",
            "            .HasPrincipalKey(u => new { u.TenantId, u.Id })",
            "            .OnDelete(DeleteBehavior.Restrict);",
            "    }",
          ].join("\n"),
          replace: [
            "    /// <summary>",
            "    /// References to users are users of the SAME tenant: a composite foreign key",
            "    /// (tenant_id, user_id) makes the database itself refuse anything else. They live here,",
            "    /// not in their modules, because the user entity belongs to the Identity module.",
            "    /// </summary>",
            "    private static void ReferenceUsersWithinTenant(ModelBuilder builder)",
            "    {",
            "        // <forge:user-references>",
            "        // </forge:user-references>",
            "    }",
          ].join("\n"),
          inTemplate: true,
        },
        { file: program, find: `using ${P}.Api.Modules.Identity.Endpoints;\n`, replace: `// <forge:usings>\n// </forge:usings>\nusing ${P}.Api.Modules.Identity.Endpoints;\n`, inTemplate: true },
        {
          file: program,
          find: "    .AddCustomReverseProxy(builder.Configuration);\n",
          replace: "    .AddCustomReverseProxy(builder.Configuration);\n\n// <forge:services>\n// </forge:services>\n",
          inTemplate: true,
        },
        { file: program, find: "app.MapAuthEndpoints();\n", replace: "app.MapAuthEndpoints();\n\n// <forge:endpoints>\n// </forge:endpoints>\n", inTemplate: true },
        // Kundkollen closed self-registration (users are invited), but two of the boilerplate's
        // tests still call /api/auth/register and no longer compile: they are left out.
        {
          file: authTests,
          find: "    [Fact]\n    public async Task An_unconfirmed_account_is_revealed_only_to_a_caller_who_knows_the_password()",
          until: "        wrongPassword.StatusCode.ShouldBe(HttpStatusCode.Unauthorized);\n    }\n\n",
          replace: "",
          inTemplate: true,
        },
        {
          file: authTests,
          find: "    [Fact]\n    public async Task Register_rejects_a_short_password_with_field_level_errors()",
          until: "        problem.ShouldContain(\"Password\");\n    }\n\n",
          replace: "",
          inTemplate: true,
        },
      ];
    },
    transform(rel, text, p) {
      // F5 in Visual Studio (or dotnet run --launch-profile) opens the API's documentation
      if (/^src\/[^/]+\.Api\/Properties\/launchSettings\.json$/.test(rel)) {
        return text.replace(/("launchBrowser": true,)/g, `$1\n      "launchUrl": "${DOCS_URL[p.apiDocs]}",`);
      }
      // every project gets its own user-secrets store
      if (rel.endsWith(".csproj")) return text.replace(/<UserSecretsId>[^<]*<\/UserSecretsId>/, `<UserSecretsId>${randomUUID()}</UserSecretsId>`);
      // the boilerplate pins SDK 10.0.400; let a newer installed SDK build it
      if (rel === "global.json") return text.replace(/"rollForward":\s*"latestFeature"/, '"rollForward": "latestMajor"');
      // a fixed container name clashes with the boilerplate's own database: Docker names it after the folder instead
      // and each project gets its own database port, so two projects' databases can run at the same time
      if (rel === "docker-compose.yml") {
        return text.replace(/^[ \t]*container_name:.*\r?\n/m, "").replace(/(127\.0\.0\.1:)\d+(:5432)/, `$1${databasePort(p)}$2`);
      }
      if (/^src\/[^/]+\.Api\/appsettings[^/]*\.json$/.test(rel)) return text.replace(/(Host=localhost;Port=)\d+/g, `$1${databasePort(p)}`);
      return text;
    },
  },

  files,

  regions(p) {
    const ctx = `${apiDir(p)}/Shared/Persistence/AppDbContext.cs`;
    const program = `${apiDir(p)}/Program.cs`;
    return [
      { file: ctx, name: "usings", content: contextUsings(p) },
      { file: ctx, name: "dbsets", content: contextDbSets(p) },
      { file: ctx, name: "user-references", content: contextUserReferences(p) },
      { file: program, name: "usings", content: programUsings(p) },
      { file: program, name: "services", content: programServices(p) },
      { file: program, name: "endpoints", content: programEndpoints(p) },
    ];
  },

  migration: {
    project: (p) => apiDir(p),
    outputDir: "Shared/Persistence/Migrations",
    patch(_p, newTables, first) {
      const tables = [...newTables, ...(first ? ["audit_events"] : [])];
      if (!tables.length) return { up: "", down: "" };
      const list = tables.map((t) => `"${t}"`).join(", ");
      return {
        up: [
          "// Added by Kipora Forge: PostgreSQL itself refuses rows of another tenant in these tables.",
          `Persistence.RowLevelSecurity.EnableFor(migrationBuilder, ${list});`,
          first ? "Persistence.RowLevelSecurity.MakeAppendOnly(migrationBuilder, \"audit_events\");" : null,
        ].filter(Boolean).join("\n"),
        down: `Persistence.RowLevelSecurity.DisableFor(migrationBuilder, ${list});`,
      };
    },
  },
};

