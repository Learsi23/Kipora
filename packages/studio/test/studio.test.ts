import { describe, expect, it } from "vitest";
import { mkdtempSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "@kipora/ledger";
import { callTool, mockProvider, router, say } from "@kipora/models";
import { Kipora } from "@kipora/core";
import { createApi, generateApiKey } from "@kipora/server";
import { DEV_ADMIN_KEY, StudioRuntime, StudioStore, WebhookSender, initStudio, rotateAdminKey, startStudio, usesDevKey, signWebhook, studioRoutes, verifyWebhook, webhookUrlError } from "../src/index.ts";

const admin = generateApiKey("admin", ["studio", "runs:read"]);
const reader = generateApiKey("reader", ["runs:read"]);

function setup(script: Parameters<typeof mockProvider>[0]["script"] = []) {
  const llm = mockProvider({ id: "m", script });
  const kipora = new Kipora({ store: new MemoryStore(), providers: [llm], agents: [] });
  const store = new StudioStore(":memory:");
  const runtime = new StudioRuntime({ kipora, store, model: router({ tiers: ["m/x"] }) });
  const app = createApi({ kipora, keys: [admin.entry, reader.entry], onError: () => {}, routes: studioRoutes(runtime, { models: ["m/x"] }) });
  const call = async (method: string, path: string, body?: unknown, key = admin.key) => {
    const res = await app.request(path, {
      method, headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? await res.json() as any : await res.text() };
  };
  return { app, call, kipora, store, runtime, llm };
}

const facts = { type: "facts", id: "prices", title: "Prices", items: [{ label: "Haircut", value: "£18" }] };
const collect = { type: "collect", id: "appointment", title: "Appointment", purpose: "book an appointment", fields: [{ name: "phone", label: "Phone", kind: "phone" }] };

describe("Studio API", () => {
  it("serves the page without a key, but the data only with the studio scope", async () => {
    const { app, call } = setup();
    const page = await app.request("/studio");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect((await app.request("/studio/api/agents")).status).toBe(401);
    expect((await call("GET", "/studio/api/agents", undefined, reader.key)).status).toBe(403);
    expect((await call("GET", "/studio/api/agents")).body).toEqual([]);
  });

  it("creates, edits, checks and publishes an agent", async () => {
    const { call, kipora } = setup();
    expect((await call("POST", "/studio/api/agents", { id: "salon" })).status).toBe(201);
    expect((await call("POST", "/studio/api/agents", { id: "salon" })).status).toBe(409);
    const got = await call("GET", "/studio/api/agents/salon");
    expect(got.body.check.ok).toBe(true);

    // A draft with an error is saved anyway, and the error comes back.
    const bad = { ...got.body.draft, blocks: [{ ...facts, items: [] }] };
    const saved = await call("PUT", "/studio/api/agents/salon", { spec: bad });
    expect(saved.body.check.ok).toBe(false);
    expect((await call("POST", "/studio/api/agents/salon/publish")).status).toBe(422);
    expect(kipora.agentNames()).not.toContain("salon");

    // The id cannot change.
    expect((await call("PUT", "/studio/api/agents/salon", { spec: { ...bad, id: "other" } })).status).toBe(400);

    await call("PUT", "/studio/api/agents/salon", { spec: { ...bad, blocks: [facts] } });
    const pub = await call("POST", "/studio/api/agents/salon/publish");
    expect(pub.body).toEqual({ ok: true, version: 1 });
    expect(kipora.agentNames()).toContain("salon");
    const list = await call("GET", "/studio/api/agents");
    expect(list.body[0]).toMatchObject({ id: "salon", published: true, changed: false, version: 1 });
  });

  it("tries the draft as <id>--draft, and what it collects goes to the inbox as a test", async () => {
    const { call, kipora } = setup([
      callTool("collect_appointment", { phone: "07700900123" }),
      say("Done, your reference is REQ-0."),
      say("Done."),
    ]);
    await call("POST", "/studio/api/agents", { id: "salon" });
    const { body } = await call("GET", "/studio/api/agents/salon");
    await call("PUT", "/studio/api/agents/salon", { spec: { ...body.draft, guard: { fallback: "Call us.", rules: [] }, blocks: [collect] } });
    const r = await call("POST", "/studio/api/agents/salon/try", { message: "I want an appointment, my phone is 07700 900 123", thread: "test-thread-1" });
    expect(r.body.ok).toBe(true);
    expect(r.body.tools).toEqual([{ tool: "collect_appointment", outcome: "executed" }]);
    expect(kipora.agentNames().filter((n) => n !== "kipora-creator")).toEqual(["salon--draft"]);

    const inbox = await call("GET", "/studio/api/inbox");
    expect(inbox.body).toHaveLength(1);
    expect(inbox.body[0]).toMatchObject({ agent: "salon", kind: "request", test: true });
    expect(inbox.body[0].data.phone).toBe("07700900123");
    expect(inbox.body[0].data.reference).toMatch(/^REQ-/);

    expect((await call("POST", `/studio/api/inbox/${inbox.body[0].id}`, { status: "done" })).body).toEqual({ ok: true });
    expect((await call("GET", "/studio/api/inbox")).body).toHaveLength(0);
  });

  it("deleting an agent stops it", async () => {
    const { call, kipora } = setup();
    await call("POST", "/studio/api/agents", { id: "salon" });
    await call("POST", "/studio/api/agents/salon/publish");
    expect(kipora.agentNames()).toContain("salon");
    await call("DELETE", "/studio/api/agents/salon");
    expect(kipora.agentNames()).not.toContain("salon");
    expect((await call("GET", "/studio/api/agents/salon")).status).toBe(404);
  });

  it("starts from the clinic template", async () => {
    const { call } = setup();
    await call("POST", "/studio/api/agents", { id: "my-clinic", template: "smile-clinic" });
    const { body } = await call("GET", "/studio/api/agents/my-clinic");
    expect(body.draft.id).toBe("my-clinic");
    expect(body.draft.blocks).toHaveLength(4);
  });
});

describe("creator assistant", () => {
  const description = "Lua Hair Salon: haircut £15, colour £35. We open from 9 to 20. I want it to take appointment requests with name and phone.";
  const proposal = {
    name: "Lua Hair Salon reception",
    instructions: "You answer questions about the hair salon and take appointment requests. The team calls to confirm.",
    facts: [{ label: "Haircut", value: "£15" }, { label: "Colour", value: "£35" }, { label: "Highlights", value: "£45" }],
    requests: [{ title: "Appointment request", purpose: "book an appointment", fields: [{ label: "Name", kind: "text" }, { label: "Phone", kind: "phone" }] }],
    handoff: "complaints",
    questions: ["How much are highlights?"],
  };

  it("creates a new agent (a draft) from a description, without invented figures", async () => {
    const { call, kipora } = setup([callTool("propose_agent", proposal), say("I have prepared your assistant. How much are highlights?")]);
    const r = await call("POST", "/studio/api/assistant", { message: description, thread: "creator-thread-1" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, id: "lua-hair-salon-reception", created: true, questions: ["How much are highlights?"] });
    expect(r.body.warnings).toEqual([{ code: "invented_figure", label: "Highlights", value: "£45" }]);
    const got = await call("GET", "/studio/api/agents/lua-hair-salon-reception");
    expect(got.body.check.ok).toBe(true);
    expect(got.body.published).toBeNull();
    expect(got.body.draft.blocks[0].items.map((i: { label: string }) => i.label)).toEqual(["Haircut", "Colour"]);
    // A draft: nobody can talk to it until it is published.
    expect(kipora.agentNames()).not.toContain("lua-hair-salon-reception");
  });

  it("changes an existing draft as asked, keeping the published version and returning the previous draft", async () => {
    const { call } = setup([
      callTool("propose_agent", proposal), say("Done."),
      callTool("propose_agent", { ...proposal, facts: [...proposal.facts.slice(0, 2), { label: "Highlights", value: "£45" }] }), say("Highlights added."),
    ]);
    const first = await call("POST", "/studio/api/assistant", { message: description, thread: "creator-thread-2" });
    const id = first.body.id;
    await call("POST", `/studio/api/agents/${id}/publish`);
    const second = await call("POST", "/studio/api/assistant", { message: "Highlights cost £45", thread: "creator-thread-2", agent: id });
    expect(second.body).toMatchObject({ ok: true, id, created: false, warnings: [], changes: [{ code: "fact_added", label: "Highlights", value: "£45" }] });
    expect(second.body.previous.blocks[0].items).toHaveLength(2);
    const got = await call("GET", `/studio/api/agents/${id}`);
    expect(got.body.draft.blocks[0].items).toHaveLength(3);
    expect(got.body.published.blocks[0].items).toHaveLength(2);
  });

  it("says so when the assistant proposes nothing; unknown agents are 404", async () => {
    const { call, store } = setup([say("I do not know."), say("I do not know."), say("I do not know.")]);
    const r = await call("POST", "/studio/api/assistant", { message: "hello", thread: "creator-thread-3" });
    expect(r.status).toBe(422);
    expect(r.body.ok).toBe(false);
    expect(store.list()).toHaveLength(0);
    expect((await call("POST", "/studio/api/assistant", { message: "x", thread: "creator-thread-3", agent: "nobody" })).status).toBe(404);
    // The creator's own name cannot be taken by an agent.
    expect((await call("POST", "/studio/api/agents", { id: "kipora-creator" })).status).toBe(409);
  });
});

describe("initStudio", () => {
  it("prepares a folder once and never overwrites", () => {
    const cwd = mkdtempSync(join(tmpdir(), "kipora-init-"));
    const first = initStudio({ cwd });
    expect(first.adminKey).toMatch(/^kip_/);
    expect(first.createdEnv).toBe(true);
    expect(readFileSync(join(cwd, "kipora-data", "admin-key.txt"), "utf8").trim()).toBe(first.adminKey);
    expect(existsSync(join(cwd, "kipora-data", "studio.db"))).toBe(true);
    const second = initStudio({ cwd });
    expect(second.adminKey).toBeUndefined();
    expect(second.createdEnv).toBe(false);
  });

  it("--dev uses the test key; rotate replaces it with a real one", () => {
    const cwd = mkdtempSync(join(tmpdir(), "kipora-init-"));
    const dir = join(cwd, "kipora-data");
    expect(initStudio({ cwd, dev: true }).adminKey).toBe(DEV_ADMIN_KEY);
    expect(usesDevKey(dir)).toBe(true);
    const key = rotateAdminKey(dir);
    expect(key).toMatch(/^kip_/);
    expect(key).not.toBe(DEV_ADMIN_KEY);
    expect(usesDevKey(dir)).toBe(false);
    expect(readFileSync(join(dir, "admin-key.txt"), "utf8").trim()).toBe(key);
    const keys = JSON.parse(readFileSync(join(dir, "keys.json"), "utf8")).entries;
    expect(keys.filter((k: { name: string }) => k.name === "admin")).toHaveLength(1);
    expect(keys[0].scopes).toContain("studio");
  });

  it("the server refuses a network address while the admin key is the test key", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "kipora-init-"));
    initStudio({ cwd, dev: true });
    await expect(startStudio({ cwd, hostname: "0.0.0.0", env: {} })).rejects.toThrow(/key rotate/);
  });
});

describe("webhook signatures", () => {
  const body = JSON.stringify({ id: "evt_1", type: "ping" });
  it("verifies its own signature, and rejects changes, other secrets and old notices", () => {
    const now = 1_800_000_000;
    const sig = signWebhook("whsec_a", body, now);
    expect(sig).toMatch(/^t=1800000000,v1=[a-f0-9]{64}$/);
    expect(verifyWebhook("whsec_a", body, sig, 300, now + 10)).toBe(true);
    expect(verifyWebhook("whsec_a", body.replace("ping", "pong"), sig, 300, now)).toBe(false);
    expect(verifyWebhook("whsec_b", body, sig, 300, now)).toBe(false);
    expect(verifyWebhook("whsec_a", body, sig, 300, now + 301)).toBe(false);
    expect(verifyWebhook("whsec_a", body, undefined)).toBe(false);
    expect(verifyWebhook("whsec_a", body, "t=x,v1=zz")).toBe(false);
  });

  it("accepts https addresses, and http only to this computer", () => {
    expect(webhookUrlError("https://crm.example.com/hook")).toBeNull();
    expect(webhookUrlError("http://localhost:3000/hook")).toBeNull();
    expect(webhookUrlError("http://crm.example.com/hook")).toMatch(/https/);
    expect(webhookUrlError("https://user:pass@crm.example.com")).toMatch(/password/);
    expect(webhookUrlError("ftp://x")).not.toBeNull();
    expect(webhookUrlError("not a url")).not.toBeNull();
  });
});

describe("webhooks", () => {
  type Sent = { url: string; headers: Record<string, string>; body: string };
  function receiver(statuses: number[] = []) {
    const sent: Sent[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      sent.push({ url, headers: init.headers as Record<string, string>, body: init.body as string });
      return new Response("ok", { status: statuses.shift() ?? 200 });
    }) as unknown as typeof globalThis.fetch;
    return { sent, fetch };
  }
  const later = (min: number) => new Date(Date.now() + min * 60_000);

  it("creates a webhook: the secret is shown once, bad addresses and other keys are refused", async () => {
    const { call } = setup();
    const created = await call("POST", "/studio/api/webhooks", { url: "https://crm.example.com/k", events: ["request.created"] });
    expect(created.status).toBe(201);
    expect(created.body.secret).toMatch(/^whsec_/);
    const list = await call("GET", "/studio/api/webhooks");
    expect(list.body).toHaveLength(1);
    expect(list.body[0].secret).toBeUndefined();
    expect((await call("POST", "/studio/api/webhooks", { url: "http://crm.example.com/k", events: ["request.created"] })).status).toBe(400);
    expect((await call("POST", "/studio/api/webhooks", { url: "https://crm.example.com/k", events: [] })).status).toBe(400);
    expect((await call("POST", "/studio/api/webhooks", { url: "https://crm.example.com/k", events: ["x"] })).status).toBe(400);
    expect((await call("GET", "/studio/api/webhooks", undefined, reader.key)).status).toBe(403);
  });

  it("a collected request reaches the webhook, signed, once", async () => {
    const { call, store } = setup([callTool("collect_appointment", { phone: "07700900123" }), say("Done, REQ."), say("Done.")]);
    const hook = (await call("POST", "/studio/api/webhooks", { url: "https://crm.example.com/k", events: ["request.created"] })).body;
    await call("POST", "/studio/api/webhooks", { url: "https://other.example.com/k", events: ["handoff.created"] });
    await call("POST", "/studio/api/agents", { id: "salon" });
    const { body } = await call("GET", "/studio/api/agents/salon");
    await call("PUT", "/studio/api/agents/salon", { spec: { ...body.draft, guard: { fallback: "Call us.", rules: [] }, blocks: [collect] } });
    await call("POST", "/studio/api/agents/salon/try", { message: "Appointment, my phone is 07700 900 123", thread: "test-thread-2" });

    const r = receiver();
    const sender = new WebhookSender(store, { fetch: r.fetch });
    expect(await sender.tick()).toBe(1);
    expect(r.sent).toHaveLength(1);
    const [n] = r.sent;
    expect(n!.url).toBe("https://crm.example.com/k");
    expect(n!.headers["kipora-event"]).toBe("request.created");
    expect(verifyWebhook(hook.secret, n!.body, n!.headers["kipora-signature"])).toBe(true);
    const event = JSON.parse(n!.body);
    expect(event).toMatchObject({ type: "request.created", data: { agent: "salon", kind: "request", test: true, data: { phone: "07700900123" } } });
    expect(await sender.tick()).toBe(0); // delivered: not sent again

    const ds = (await call("GET", `/studio/api/webhooks/${hook.id}/deliveries`)).body;
    expect(ds).toEqual([expect.objectContaining({ status: "ok", attempts: 1, lastStatus: 200 })]);
    expect(ds[0].payload).toBeUndefined();
  });

  it("the same inbox item twice (a retried tool call) is one notice", () => {
    const store = new StudioStore(":memory:");
    store.addWebhook({ url: "https://crm.example.com/k", events: ["request.created"] });
    const item = { agent: "a", kind: "request" as const, title: "Cita", data: {}, test: false, threadId: null };
    expect(store.addInbox(item, "key-1")).not.toBeNull();
    expect(store.addInbox(item, "key-1")).toBeNull();
    expect(store.claimDue(later(1), 10, 1000)).toHaveLength(1);
  });

  it("retries a failing receiver, then gives up; retry puts it back", async () => {
    const store = new StudioStore(":memory:");
    const hook = store.addWebhook({ url: "https://crm.example.com/k", events: ["request.created"] });
    store.emit("request.created", { x: 1 });
    const r = receiver([500, 302, 500, 500, 500, 500, 500]);
    const sender = new WebhookSender(store, { fetch: r.fetch });
    expect(await sender.tick()).toBe(1);
    let [d] = store.deliveries(hook.id);
    expect(d).toMatchObject({ status: "pending", attempts: 1, lastStatus: 500, lastError: "The receiver answered 500" });
    expect(await sender.tick()).toBe(0); // waits 10 s before the next attempt
    expect(await sender.tick(later(1))).toBe(1);
    [d] = store.deliveries(hook.id);
    expect(d!.lastError).toBe("Redirects are not followed");
    for (const min of [10, 60, 300, 1000, 2000]) await sender.tick(later(min));
    [d] = store.deliveries(hook.id);
    expect(d).toMatchObject({ status: "failed", attempts: 7 });
    expect(await sender.tick(later(5000))).toBe(0);

    expect(store.retryDelivery(d!.id)).toBe(true);
    expect(await sender.tick(later(1))).toBe(1);
    expect(store.deliveries(hook.id)[0]).toMatchObject({ status: "ok" });
  });

  it("ping goes only to its webhook; a paused webhook gets nothing; publishing notifies who listens", async () => {
    const { call, store } = setup();
    const a = (await call("POST", "/studio/api/webhooks", { url: "https://a.example.com", events: ["request.created", "agent.published"] })).body;
    const b = (await call("POST", "/studio/api/webhooks", { url: "https://b.example.com", events: ["agent.published"] })).body;
    await call("POST", `/studio/api/webhooks/${a.id}/test`);
    expect(store.claimDue(later(1), 10, 3_600_000).map((d) => [d.webhookId, d.type])).toEqual([[a.id, "ping"]]);

    await call("POST", `/studio/api/webhooks/${b.id}/active`, { active: false });
    await call("POST", "/studio/api/agents", { id: "salon" });
    await call("POST", "/studio/api/agents/salon/publish");
    const due = store.claimDue(later(10), 10, 1000);
    expect(due.map((d) => [d.webhookId, d.type])).toEqual([[a.id, "agent.published"]]);
    expect(JSON.parse(due[0]!.payload).data).toMatchObject({ agent: "salon", version: 1 });

    expect((await call("DELETE", `/studio/api/webhooks/${b.id}`)).body).toEqual({ deleted: true });
    expect((await call("DELETE", `/studio/api/webhooks/${b.id}`)).status).toBe(404);
  });
});

describe("first-use help", () => {
  it("explains a model that is not downloaded and Ollama not running", async () => {
    const { explainModelError } = await import("../src/runtime.ts");
    expect(explainModelError(`No model could answer. Last error: ollama returned 404: {"error":{"message":"model 'qwen2.5:14b' not found"}}`))
      .toContain("Run: ollama pull qwen2.5:14b");
    expect(explainModelError("No model could answer. Last error: Could not reach ollama: fetch failed")).toContain("Ollama is not running");
    expect(explainModelError("budget exceeded")).toBe("budget exceeded");
  });

  it("finds the Ollama models that are missing, and says when Ollama does not answer", async () => {
    const { missingOllamaModels } = await import("../src/server.ts");
    const { createServer } = await import("node:http");
    const srv = createServer((_req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ models: [{ name: "qwen2.5:14b" }, { name: "all-minilm:latest" }] }));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    try {
      expect(await missingOllamaModels(["ollama/qwen2.5:14b", "ollama/all-minilm", "ollama/llama3:8b", "gemini/gemini-2.5-flash"], `http://127.0.0.1:${port}/v1`))
        .toEqual(["llama3:8b"]);
      expect(await missingOllamaModels(["gemini/gemini-2.5-flash"], `http://127.0.0.1:${port}`)).toEqual([]);
    } finally {
      srv.close();
    }
    expect(await missingOllamaModels(["ollama/qwen2.5:14b"], "http://127.0.0.1:9")).toBeNull();
  });
});
