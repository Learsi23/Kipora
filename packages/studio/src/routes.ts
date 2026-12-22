/**
 * Studio's HTTP routes, added to Kipora's own server (ApiOptions.routes):
 *   GET  /studio                         the page (public: it holds no data; it asks for the key)
 *   /studio/api/...                      the data, only with a key that has the "studio" scope
 */
import { readFileSync } from "node:fs";
import { z } from "zod";
import { HttpError, type ApiOptions } from "@kipora/server";
import { CREATOR_AGENT } from "@kipora/spec";
import { blankSpec, loadTemplate, TEMPLATES } from "./templates.ts";
import { pascal } from "@kipora/forge";
import type { ForgeStudio } from "./forge.ts";
import type { StudioGuard } from "./guard.ts";
import { AI_LANGUAGES, alertStyle, alertStyleSchema, openAlerts, reviewMarkdown, setAlertStyle } from "@kipora/guard";
import { explainModelError, type StudioRuntime } from "./runtime.ts";
import { WEBHOOK_EVENTS } from "./store.ts";
import { webhookUrlError } from "./webhooks.ts";

const UI = new URL("../ui/", import.meta.url);
const ID = /^[a-z0-9][a-z0-9-]{1,39}$/;
// The page loads only its own files and talks only to this server.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const newAgent = z.object({ id: z.string().regex(ID), template: z.enum(TEMPLATES).default("blank") });
const tryBody = z.object({ message: z.string().trim().min(1).max(2000), thread: z.string().regex(/^[A-Za-z0-9-]{8,64}$/) });
const assistBody = z.object({
  message: z.string().trim().min(1).max(6000),
  thread: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
  agent: z.string().regex(ID).optional(),
});
const inboxBody = z.object({ status: z.enum(["open", "done"]) });
const webhookBody = z.object({
  url: z.string().trim().max(2000).superRefine((u, ctx) => {
    const error = webhookUrlError(u);
    if (error) ctx.addIssue({ code: "custom", message: error });
  }),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).transform((e) => [...new Set(e)]),
  description: z.string().trim().max(200).default(""),
});
const newProject = z.object({ id: z.string().regex(ID) });
const projectBody = z.object({ form: z.record(z.string(), z.unknown()) });
const forgeAssistBody = z.object({
  message: z.string().trim().min(1).max(8000),
  thread: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
  project: z.string().regex(ID).optional(),
});
const HOOK = /^wh_[a-f0-9]{16}$/;
const DELIVERY = /^dl_[a-f0-9]{20}$/;

async function body<T>(c: { req: { json(): Promise<unknown> } }, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new HttpError(400, "The body must be JSON");
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return r.data;
}

function idParam(id: string): string {
  if (!ID.test(id)) throw new HttpError(400, "Invalid agent id");
  return id;
}

export function studioRoutes(runtime: StudioRuntime, info: { models: string[]; creatorModels?: string[]; embedder?: string }, forge?: ForgeStudio, guard?: StudioGuard): NonNullable<ApiOptions["routes"]> {
  const store = runtime.store;
  // Read once: the files do not change while the server runs.
  const files = {
    html: readFileSync(new URL("index.html", UI), "utf8"),
    js: readFileSync(new URL("app.js", UI), "utf8"),
    css: readFileSync(new URL("app.css", UI), "utf8"),
  };

  return {
    public(app) {
      const asset = (content: string, type: string) => (c: any) => {
        c.header("Content-Security-Policy", CSP);
        c.header("Cache-Control", "no-cache");
        return c.body(content, 200, { "Content-Type": `${type}; charset=utf-8` });
      };
      app.get("/studio", asset(files.html, "text/html"));
      app.get("/studio/app.js", asset(files.js, "text/javascript"));
      app.get("/studio/app.css", asset(files.css, "text/css"));
      guard?.mount(app);
    },

    private(app, { need }) {
      app.use("/studio/api/*", need("studio"));

      app.get("/studio/api/info", (c) => c.json({ models: info.models, creatorModels: info.creatorModels ?? info.models, embedder: info.embedder ?? null, templates: TEMPLATES, webhookEvents: WEBHOOK_EVENTS,
        forge: forge ? { enabled: true, root: forge.root, bases: forge.bases } : { enabled: false }, guard: !!guard }));

      app.get("/studio/api/agents", (c) => c.json(store.list().map((r) => ({
        id: r.id,
        name: (r.draft as { name?: string })?.name ?? r.id,
        version: r.version,
        published: r.published !== null,
        // The draft differs from what is published: there are changes to publish.
        changed: r.published !== null && JSON.stringify(r.draft) !== JSON.stringify(r.published),
        updatedAt: r.updatedAt,
        publishedAt: r.publishedAt,
      }))));

      app.post("/studio/api/agents", async (c) => {
        const { id, template } = await body(c, newAgent);
        if (store.get(id) || id === CREATOR_AGENT) throw new HttpError(409, `An agent "${id}" already exists`);
        const draft = template === "blank" ? blankSpec(id) : { ...loadTemplate(template), id };
        store.create(id, draft);
        return c.json({ id }, 201);
      });

      app.get("/studio/api/agents/:id", (c) => {
        const row = store.get(idParam(c.req.param("id")));
        if (!row) throw new HttpError(404, "No such agent");
        return c.json({ ...row, check: runtime.check(row.draft) });
      });

      // Saves the draft even when it is not valid yet (you save while writing); the errors come back to show them.
      app.put("/studio/api/agents/:id", async (c) => {
        const id = idParam(c.req.param("id"));
        if (!store.get(id)) throw new HttpError(404, "No such agent");
        const { spec } = await body(c, z.object({ spec: z.record(z.string(), z.unknown()) }));
        if (spec.id !== id) throw new HttpError(400, `The id cannot change: it must stay "${id}"`);
        store.saveDraft(id, spec);
        return c.json({ saved: true, check: runtime.check(spec) });
      });

      app.post("/studio/api/agents/:id/publish", async (c) => {
        const r = await runtime.publish(idParam(c.req.param("id")));
        return c.json(r, r.ok ? 200 : 422);
      });

      app.delete("/studio/api/agents/:id", (c) => {
        const id = idParam(c.req.param("id"));
        if (!store.get(id)) throw new HttpError(404, "No such agent");
        runtime.remove(id);
        return c.json({ deleted: true });
      });

      app.post("/studio/api/agents/:id/try", async (c) => {
        const id = idParam(c.req.param("id"));
        const { message, thread } = await body(c, tryBody);
        const r = await runtime.tryDraft(id, message, thread);
        return c.json(r, r.ok ? 200 : 422);
      });

      // The creator assistant: makes a new agent from a description, or changes one (its draft) as asked.
      app.post("/studio/api/assistant", async (c) => {
        const { message, thread, agent } = await body(c, assistBody);
        if (agent && !store.get(agent)) throw new HttpError(404, "No such agent");
        const r = await runtime.assist({ message, thread, ...(agent ? { agent } : {}) });
        return c.json(r, r.ok ? 200 : 422);
      });

      // ---------- Kipora Forge projects ----------
      const projectParam = (id: string) => {
        if (!forge) throw new HttpError(404, "Kipora Forge is not enabled on this server (KIPORA_FORGE_ROOT)");
        if (!ID.test(id) || !store.project(id)) throw new HttpError(404, "No such project");
        return id;
      };
      const needForge = () => {
        if (!forge) throw new HttpError(404, "Kipora Forge is not enabled on this server (KIPORA_FORGE_ROOT)");
        return forge;
      };

      app.get("/studio/api/projects", (c) => {
        const f = needForge();
        return c.json(store.projects().map((p) => ({
          id: p.id,
          name: (p.form as { project?: string })?.project ?? p.id,
          entities: ((p.form as { entities?: unknown[] })?.entities ?? []).length,
          generated: f.generated(p.id),
          running: f.run(p.id)?.running ?? false,
          lastRun: p.lastRun,
          updatedAt: p.updatedAt,
        })));
      });

      app.post("/studio/api/projects", async (c) => {
        const f = needForge();
        const { id } = await body(c, newProject);
        if (store.project(id)) throw new HttpError(409, `A project "${id}" already exists`);
        const form = { project: pascal(id.replace(/-/g, " ")).replace(/[^A-Za-z0-9]/g, ""), roles: [{ name: "Admin" }, { name: "Member" }], entities: [] };
        store.createProject(id, form, f.bases[0] ?? "lear-api");
        return c.json({ id }, 201);
      });

      app.get("/studio/api/projects/:id", (c) => {
        const f = needForge();
        const row = store.project(projectParam(c.req.param("id")))!;
        return c.json({ ...row, folder: f.folder(row.id), generated: f.generated(row.id), check: f.check(row.form), run: f.run(row.id) ?? null });
      });

      // Saves even when it has errors (you save while writing); the check comes back to show them.
      app.put("/studio/api/projects/:id", async (c) => {
        const f = needForge();
        const id = projectParam(c.req.param("id"));
        const { form } = await body(c, projectBody);
        store.saveProject(id, form);
        return c.json({ saved: true, check: f.check(form) });
      });

      app.delete("/studio/api/projects/:id", (c) => {
        const id = projectParam(c.req.param("id"));
        if (needForge().run(id)?.running) throw new HttpError(409, "It is being generated: wait until it finishes");
        store.removeProject(id);
        return c.json({ deleted: true, folderKept: true });
      });

      app.post("/studio/api/projects/:id/plan", async (c) => {
        const f = needForge();
        const id = projectParam(c.req.param("id"));
        const check = f.check(store.project(id)!.form);
        if (!check.ok) return c.json({ ok: false, stage: "check", issues: check.issues, changes: [] }, 422);
        const r = await f.plan(id);
        return c.json(r, r.ok ? 200 : 422);
      });

      // Generating takes a while (dotnet): it runs in the background, and GET /projects/:id shows how it goes.
      app.post("/studio/api/projects/:id/generate", async (c) => {
        const f = needForge();
        const id = projectParam(c.req.param("id"));
        const { verify } = await body(c, z.object({ verify: z.boolean().default(false) }));
        const check = f.check(store.project(id)!.form);
        if (!check.ok) return c.json({ ok: false, issues: check.issues }, 422);
        if (!f.start(id, verify)) throw new HttpError(409, "It is already being generated");
        return c.json({ started: true }, 202);
      });

      // The Forge assistant: makes a new project from a description, or changes one as asked.
      app.post("/studio/api/forge/assistant", async (c) => {
        const f = needForge();
        const { message, thread, project } = await body(c, forgeAssistBody);
        if (project) projectParam(project);
        const r = await f.assist({ message, thread, ...(project ? { project } : {}) });
        return c.json(r, r.ok ? 200 : 422);
      });

      app.get("/studio/api/inbox", (c) => {
        const status = c.req.query("status");
        return c.json(store.inbox(status === "done" || status === "all" ? status : "open"));
      });

      // ---------- webhooks ----------
      const hookParam = (id: string) => {
        if (!HOOK.test(id) || !store.webhooks().some((w) => w.id === id)) throw new HttpError(404, "No such webhook");
        return id;
      };

      app.get("/studio/api/webhooks", (c) => c.json(store.webhooks().map((w) => {
        const last = store.deliveries(w.id, 20);
        return { ...w, recent: { ok: last.filter((d) => d.status === "ok").length, failed: last.filter((d) => d.status === "failed").length, pending: last.filter((d) => d.status === "pending").length } };
      })));

      // The answer carries the secret: the only time it is shown.
      app.post("/studio/api/webhooks", async (c) => c.json(store.addWebhook(await body(c, webhookBody)), 201));

      app.post("/studio/api/webhooks/:id/active", async (c) => {
        const { active } = await body(c, z.object({ active: z.boolean() }));
        store.setWebhookActive(hookParam(c.req.param("id")), active);
        return c.json({ ok: true });
      });

      app.delete("/studio/api/webhooks/:id", (c) => {
        store.removeWebhook(hookParam(c.req.param("id")));
        return c.json({ deleted: true });
      });

      // A "ping" notice, only to this webhook, to check the receiver (it is sent within seconds).
      app.post("/studio/api/webhooks/:id/test", (c) => {
        store.emit("ping", { message: "Hello from Kipora: this webhook works." }, hookParam(c.req.param("id")));
        return c.json({ queued: true });
      });

      // The last notices, without their content: it may carry customers' data.
      app.get("/studio/api/webhooks/:id/deliveries", (c) => c.json(store.deliveries(hookParam(c.req.param("id"))).map(({ payload: _p, ...d }) => d)));

      app.post("/studio/api/deliveries/:id/retry", (c) => {
        const id = c.req.param("id");
        if (!DELIVERY.test(id) || !store.retryDelivery(id)) throw new HttpError(404, "No such delivery to retry");
        return c.json({ ok: true });
      });

      app.post("/studio/api/inbox/:item", async (c) => {
        const { status } = await body(c, inboxBody);
        if (!store.setInboxStatus(c.req.param("item"), status)) throw new HttpError(404, "No such item");
        return c.json({ ok: true });
      });

      if (guard) securityRoutes(app, guard);
    },
  };
}

// ---------- Kipora Guard: Studio > Security ----------

const INC = /^inc_[a-f0-9]{16}$/;
const REV = /^rev_[a-f0-9]{8,30}$/;
const ruleTuningBody = z.object({
  enabled: z.boolean(),
  count: z.number().int().min(1).max(10_000),
  windowMin: z.number().int().min(1).max(1440),
  severity: z.enum(["low", "medium", "high", "critical"]),
}).strict();
const quietBody = z.object({ days: z.number().int().min(1).max(90), note: z.string().trim().max(300).optional() }).strict();
const aiSettingsBody = z.object({
  autoExplain: z.boolean(),
  language: z.enum(["en", "sv", "es"]),
  digestHour: z.number().int().min(0).max(23).nullable(),
}).strict();
const reviewBody = z.object({ path: z.string().trim().min(1).max(500), ai: z.boolean().default(false) }).strict();
const BLK = /^blk_[a-f0-9]{16}$/;
const SRC = /^src_[a-f0-9]{16}$/;
const minutes = z.number().int().min(1).max(366 * 24 * 60).nullable();
const decideBody = z.object({ status: z.enum(["open", "acknowledged", "false-alarm"]), note: z.string().trim().max(500).optional() });
const blockBody = z.object({
  kind: z.enum(["ip", "user", "key"]), value: z.string().trim().min(1).max(200), minutes, reason: z.string().trim().min(1).max(200),
  incidentId: z.string().regex(INC).optional(),
});
const extendBody = z.object({ minutes });
const permissionBody = z.object({ enabled: z.boolean(), maxMinutes: z.number().int().min(1).max(7 * 24 * 60) });
const permissionsBody = z.object({
  block: z.object({ ip: permissionBody, user: permissionBody, key: permissionBody }),
  allowlist: z.array(z.string().trim().min(2).max(64)).max(200),
});
const sourceBody = z.object({ name: z.string().regex(ID), heartbeatMin: z.number().int().min(1).max(7 * 24 * 60).nullable().default(null) });
const sourcePatch = z.object({ active: z.boolean().optional(), heartbeatMin: z.number().int().min(1).max(7 * 24 * 60).nullable().optional() });

function securityRoutes(app: Parameters<NonNullable<NonNullable<ApiOptions["routes"]>["private"]>>[0], sg: StudioGuard): void {
  const g = sg.guard;
  const who = (c: any) => `admin:${c.get("apiKey").name}`;
  const param = (c: any, re: RegExp, what: string) => {
    const v = c.req.param("id");
    if (!re.test(v)) throw new HttpError(400, `Invalid ${what} id`);
    return v;
  };
  const sourcesView = () => {
    const now = Date.now();
    const day = g.store.countsSince(new Date(now - 86_400_000).toISOString());
    return g.store.sources().map((s) => ({
      ...s,
      events24h: day[s.id] ?? 0,
      quiet: !!(s.active && s.heartbeatMin && now - new Date(s.lastEventAt ?? s.createdAt).getTime() > s.heartbeatMin * 60_000),
      log: s.kind === "log" ? sg.logs.find((l) => l.name === s.name) ?? null : null,
    }));
  };

  app.get("/studio/api/security", (c) => {
    const incidents = g.store.incidents({ status: "all", limit: 150 });
    return c.json({
      permissions: g.permissions(),
      rules: g.rulesInfo(),
      sources: sourcesView(),
      incidents: incidents.map((i) => ({ ...i, summary: g.summary(i) })),
      blocks: g.store.blocks({ active: true }),
      open: incidents.filter((i) => i.status === "open").length,
      quiets: g.quiets(),
      advice: g.tuningAdvice(),
    });
  });

  // ---------- G4: tuning the fixed rules, and false alarms ----------

  app.put("/studio/api/security/rules/:id", async (c) => {
    const id = c.req.param("id");
    if (!/^[a-z0-9-]{2,60}$/.test(id)) throw new HttpError(400, "Invalid rule id");
    const t = await body(c, ruleTuningBody);
    try {
      g.tuneRule(id, t, who(c));
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
    return c.json(g.rulesInfo().find((r) => r.id === id));
  });

  app.delete("/studio/api/security/rules/:id", (c) => {
    const id = c.req.param("id");
    try {
      g.tuneRule(id, null, who(c));
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
    return c.json(g.rulesInfo().find((r) => r.id === id));
  });

  app.post("/studio/api/security/incidents/:id/quiet", async (c) => {
    const id = param(c, INC, "incident");
    const b = await body(c, quietBody);
    try {
      return c.json(g.quiet(id, b.days, who(c), b.note));
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  });

  app.delete("/studio/api/security/quiets/:id", (c) => {
    const id = c.req.param("id");
    if (!/^qt_[a-z0-9]{4,30}$/.test(id)) throw new HttpError(400, "Invalid id");
    if (!g.unquiet(id, who(c))) throw new HttpError(404, "Not on the quiet list");
    return c.json({ ok: true });
  });

  // What the pop-up needs, asked every few seconds by Studio: the design and the open incidents.
  app.get("/studio/api/security/alerts", (c) => c.json({ style: alertStyle(g), incidents: openAlerts(g) }));

  app.put("/studio/api/security/alert-style", async (c) => c.json(setAlertStyle(g, await body(c, alertStyleSchema))));

  app.get("/studio/api/security/incidents/:id", (c) => {
    const id = param(c, INC, "incident");
    const i = g.store.incident(id);
    if (!i) throw new HttpError(404, "No such incident");
    return c.json({ ...i, summary: g.summary(i), explain: g.explain(i.rule), events: g.store.incidentEvents(id, 100), blocks: g.store.blocksOf(id), aiNote: g.store.aiNote(id) ?? null });
  });

  // ---------- G3: the AI helper. It explains; it never acts. ----------

  app.get("/studio/api/security/ai", (c) => c.json({
    model: sg.ai.model?.name ?? null,
    reviewModel: sg.ai.reviewModel?.name ?? null,
    notes: sg.ai.notes,
    settings: sg.ai.settings(),
    languages: AI_LANGUAGES,
    reviewRoots: sg.ai.reviewRoots,
    digests: g.store.digests(5),
    reviews: g.store.reviews(10).map((r) => ({ id: r.id, root: r.root, createdAt: r.createdAt, status: r.status, files: r.files, model: r.model, error: r.error, aiDropped: r.aiDropped,
      high: r.findings.filter((f) => f.severity === "high").length, medium: r.findings.filter((f) => f.severity === "medium").length, low: r.findings.filter((f) => f.severity === "low").length })),
  }));

  app.put("/studio/api/security/ai", async (c) => c.json(sg.ai.setSettings(await body(c, aiSettingsBody))));

  app.post("/studio/api/security/incidents/:id/explain", async (c) => {
    const id = param(c, INC, "incident");
    if (!g.store.incident(id)) throw new HttpError(404, "No such incident");
    try {
      return c.json(await sg.ai.explain(id));
    } catch (err) {
      throw new HttpError(409, `The AI could not explain it: ${err instanceof Error ? explainModelError(err.message) : String(err)}`);
    }
  });

  app.post("/studio/api/security/digest", async (c) => c.json(await sg.ai.digestNow()));

  app.post("/studio/api/security/reviews", async (c) => {
    const b = await body(c, reviewBody);
    try {
      return c.json(sg.ai.startReview(b.path, b.ai), 202);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  });

  app.get("/studio/api/security/reviews/:id", (c) => {
    const r = g.store.review(param(c, REV, "review"));
    if (!r) throw new HttpError(404, "No such review");
    return c.json(r);
  });

  app.get("/studio/api/security/reviews/:id/report.md", (c) => {
    const r = g.store.review(param(c, REV, "review"));
    if (!r) throw new HttpError(404, "No such review");
    c.header("Content-Disposition", `attachment; filename="kipora-guard-review-${r.createdAt.slice(0, 10)}.md"`);
    return c.text(reviewMarkdown(r), 200, { "content-type": "text/markdown; charset=utf-8" });
  });

  app.post("/studio/api/security/incidents/:id", async (c) => {
    const id = param(c, INC, "incident");
    const { status, note } = await body(c, decideBody);
    if (!g.decide(id, status, who(c), note)) throw new HttpError(404, "No such incident");
    return c.json({ ok: true });
  });

  app.post("/studio/api/security/blocks", async (c) => {
    const b = await body(c, blockBody);
    try {
      return c.json(g.block({ ...b, by: who(c) }), 201);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  });

  app.post("/studio/api/security/blocks/:id/lift", (c) => {
    if (!g.lift(param(c, BLK, "block"), who(c))) throw new HttpError(404, "No such active block");
    return c.json({ ok: true });
  });

  app.post("/studio/api/security/blocks/:id", async (c) => {
    const id = param(c, BLK, "block");
    const { minutes: m } = await body(c, extendBody);
    if (!g.extend(id, m, who(c))) throw new HttpError(404, "No such active block");
    return c.json({ ok: true });
  });

  app.put("/studio/api/security/permissions", async (c) => {
    const p = await body(c, permissionsBody);
    try {
      return c.json(g.setPermissions(p, who(c)));
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  });

  app.post("/studio/api/security/sources", async (c) => {
    const { name, heartbeatMin } = await body(c, sourceBody);
    try {
      const s = g.addSource(name, heartbeatMin);
      return c.json({ id: s.id, name: s.name, secret: s.secret }, 201);
    } catch (err) {
      throw new HttpError(409, err instanceof Error ? err.message : String(err));
    }
  });

  app.post("/studio/api/security/sources/:id", async (c) => {
    const id = param(c, SRC, "source");
    const patch = await body(c, sourcePatch);
    if (!g.store.setSource(id, patch)) throw new HttpError(404, "No such source");
    return c.json({ ok: true });
  });

  app.delete("/studio/api/security/sources/:id", (c) => {
    const id = param(c, SRC, "source");
    if (!g.store.removeSource(id)) throw new HttpError(404, "No such source");
    return c.json({ ok: true });
  });
}
