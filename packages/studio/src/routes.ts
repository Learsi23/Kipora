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
import type { StudioRuntime } from "./runtime.ts";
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

export function studioRoutes(runtime: StudioRuntime, info: { models: string[]; creatorModels?: string[]; embedder?: string }, forge?: ForgeStudio): NonNullable<ApiOptions["routes"]> {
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
    },

    private(app, { need }) {
      app.use("/studio/api/*", need("studio"));

      app.get("/studio/api/info", (c) => c.json({ models: info.models, creatorModels: info.creatorModels ?? info.models, embedder: info.embedder ?? null, templates: TEMPLATES, webhookEvents: WEBHOOK_EVENTS,
        forge: forge ? { enabled: true, root: forge.root, bases: forge.bases } : { enabled: false } }));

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
    },
  };
}
