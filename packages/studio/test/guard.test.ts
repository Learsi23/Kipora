import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardClient } from "@kipora/guard";
import { DEV_ADMIN_KEY, initStudio, startStudio } from "../src/index.ts";

type Studio = Awaited<ReturnType<typeof startStudio>>;
const running: Studio[] = [];
afterEach(async () => {
  for (const s of running.splice(0)) await new Promise((r) => s.server.close(r));
});

async function start(o: { guardModels?: Parameters<typeof startStudio>[0] extends infer T ? T extends { guardModels?: infer G } ? G : never : never } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "kipora-guard-studio-"));
  initStudio({ cwd, dev: true });
  const s = await startStudio({ cwd, port: 0, env: { KIPORA_MODELS: "ollama/none:1b" }, ...(o.guardModels ? { guardModels: o.guardModels } : {}) });
  running.push(s);
  const url = `http://127.0.0.1:${s.port}`;
  const call = async (method: string, path: string, body?: unknown, key = DEV_ADMIN_KEY) => {
    const res = await fetch(url + path, {
      method, headers: { authorization: `Bearer ${key}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  return { s, url, call };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("Kipora Guard in Studio", () => {
  it("takes signed events from another system, opens incidents, blocks only with permission, and records it all in the ledger", async () => {
    const { s, url, call } = await start();
    const src = await call("POST", "/studio/api/security/sources", { name: "shop", heartbeatMin: null });
    expect(src.status).toBe(201);
    const client = guardClient({ url, source: src.body.id, secret: src.body.secret });

    // An attack in the shop's forms: Guard sees it, nothing is blocked (no permission yet).
    await client.send([
      { type: "input.suspicious", ip: "198.51.100.1", field: "name", sample: "' OR 1=1 --" },
      { type: "input.suspicious", ip: "198.51.100.1", field: "q", sample: "<script>alert(1)</script>" },
      { type: "input.suspicious", ip: "198.51.100.1", field: "file", sample: "../../etc/passwd" },
    ]);
    let sec = await call("GET", "/studio/api/security");
    expect(sec.body.incidents.map((i: any) => i.rule)).toContain("attack-input");
    expect(sec.body.blocks).toHaveLength(0);
    expect(await client.check({ ip: "198.51.100.1" })).toEqual({ blocked: false });

    // The admin allows IP blocks of up to 30 minutes; a password-guessing attack is blocked at once.
    const perms = sec.body.permissions;
    expect((await call("PUT", "/studio/api/security/permissions", { ...perms, block: { ...perms.block, ip: { enabled: true, maxMinutes: 30 } } })).status).toBe(200);
    await client.send(Array.from({ length: 20 }, (_, i) => ({ type: "login.failed", ip: "203.0.113.7", user: `u${i}@shop.test` })));
    const check = await client.check({ ip: "203.0.113.7" });
    expect(check).toMatchObject({ blocked: true, kind: "ip" });
    sec = await call("GET", "/studio/api/security");
    const block = sec.body.blocks.find((b: any) => b.value === "203.0.113.7");
    expect(block.by).toBe("guard");

    // The admin looks at it, keeps the block for good, and marks the incident as seen.
    const inc = sec.body.incidents.find((i: any) => i.rule === "password-guessing-ip");
    const detail = await call("GET", `/studio/api/security/incidents/${inc.id}`);
    expect(detail.body.events.length).toBeGreaterThanOrEqual(20);
    expect(detail.body.blocks).toHaveLength(1);
    expect((await call("POST", `/studio/api/security/blocks/${block.id}`, { minutes: null })).status).toBe(200);
    expect((await call("POST", `/studio/api/security/incidents/${inc.id}`, { status: "acknowledged" })).status).toBe(200);
    expect((await client.blocks()).blocks).toEqual([{ kind: "ip", value: "203.0.113.7", until: null }]);

    // A forged call is refused and noticed.
    const forged = guardClient({ url, source: src.body.id, secret: "kgs_wrong" });
    await expect(forged.send([{ type: "heartbeat" }])).rejects.toThrow(/401/);

    // Everything Guard and the admin did is in Kipora's signed ledger, as audit runs "_guard".
    await s.guard!.guard.flushAudit();
    const runs = await s.kipora.store.listRuns!({ agent: "_guard", limit: 100 });
    const facts = (await Promise.all(runs.map((r) => s.kipora.events(r.id)))).flat().filter((e) => e.type === "audit.recorded").map((e) => e.payload.fact);
    expect(facts).toEqual(expect.arrayContaining(["source.added", "incident.opened", "permissions.changed", "block.created", "block.changed", "incident.decided"]));
  });

  it("watches and protects Kipora itself: wrong admin keys are an incident, a blocked address gets 403", async () => {
    const { s, url, call } = await start();
    for (let i = 0; i < 31; i++) await call("GET", "/studio/api/agents", undefined, "kip_wrong_key");
    await sleep(1300); // Kipora's own events are sent to Guard every second
    const sec = await call("GET", "/studio/api/security");
    const inc = sec.body.incidents.find((i: any) => i.rule === "unauthorized-burst");
    expect(inc).toMatchObject({ subjectKind: "ip", subjectValue: "127.0.0.1" });
    // 127.0.0.1 is in the allowlist: never blocked on its own, even with permission.
    expect(sec.body.blocks).toHaveLength(0);

    // The admin can still block it by hand; then Kipora refuses it (except /health), and the console can lift it.
    s.guard!.guard.block({ kind: "ip", value: "127.0.0.1", minutes: 5, reason: "test", by: "admin" });
    expect((await fetch(`${url}/studio`)).status).toBe(403);
    expect((await fetch(`${url}/health`)).status).toBe(200);
    const b = s.guard!.guard.isBlocked({ ip: "127.0.0.1" })!;
    s.guard!.guard.lift(b.id, "admin:console");
    expect((await fetch(`${url}/studio`)).status).toBe(200);
  });

  it("notices scanners probing Kipora for secret files", async () => {
    const { call, url } = await start();
    for (const p of ["/.env", "/.git/config", "/wp-login.php", "/phpmyadmin/", "/.aws/credentials"]) await fetch(url + p);
    await sleep(1300);
    const sec = await call("GET", "/studio/api/security");
    expect(sec.body.incidents.map((i: any) => i.rule)).toContain("probing");
  });

  it("gives the pop-up its design and the open incidents, and checks a new design", async () => {
    const { call, url } = await start();
    const a = await call("GET", "/studio/api/security/alerts");
    expect(a.body.style).toMatchObject({ icon: "robot", minSeverity: "high", position: "center" });
    expect(a.body.incidents).toEqual([]);

    const style = { ...a.body.style, icon: "symbol", symbol: "🛡️", color: "#1d6b4f", title: "Vakten", button: "Visa", later: "Senare", position: "corner" };
    expect((await call("PUT", "/studio/api/security/alert-style", style)).body).toMatchObject({ icon: "symbol", symbol: "🛡️", title: "Vakten" });
    expect((await call("PUT", "/studio/api/security/alert-style", { ...style, color: "red" })).status).toBe(400);
    expect((await call("PUT", "/studio/api/security/alert-style", { ...style, icon: "image", image: null })).status).toBe(400);
    expect((await call("PUT", "/studio/api/security/alert-style", { ...style, icon: "image", image: "javascript:alert(1)" })).status).toBe(400);
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    expect((await call("PUT", "/studio/api/security/alert-style", { ...style, icon: "image", image: png })).status).toBe(200);

    for (const p of ["/.env", "/.git/config", "/wp-login.php", "/phpmyadmin/", "/.aws/credentials"]) await fetch(url + p);
    await sleep(1300);
    const after = await call("GET", "/studio/api/security/alerts");
    expect(after.body.style.image).toBe(png);
    expect(after.body.incidents[0]).toMatchObject({ title: "Looking for secret files and admin panels", severity: "high" });
    expect(after.body.incidents[0].notifiedAt).toBeTruthy();
  });

  it("G3: the AI explains serious incidents by itself, writes the digest and reviews a folder read-only", async () => {
    const prompts: string[] = [];
    const model = { name: "fake/explainer", local: true, generate: async (o: { prompt: string }) => { prompts.push(o.prompt); return "Someone is looking for secret files. Block the address for a day."; } };
    const reviewModel = { name: "fake/coder", local: true, generate: async (o: { system: string }) => o.system.includes("strict second") ? '{"verdict":"real","reason":"no role check"}'
      : '[{"line":1,"category":"authorization","severity":"medium","evidence":"app.get(\\"/admin\\", (req, res)","attacker":"Any visitor opens /admin.","title":"Admin route without a role check","why":"Anyone signed in can call it.","fix":"Require the Admin role."}]' };
    const { s, url, call } = await start({ guardModels: { model, reviewModel } });

    const ai = await call("GET", "/studio/api/security/ai");
    expect(ai.body).toMatchObject({ model: "fake/explainer", reviewModel: "fake/coder", settings: { autoExplain: true, language: "en", digestHour: 8 } });

    for (const p of ["/.env", "/.git/config", "/wp-login.php", "/phpmyadmin/", "/.aws/credentials"]) await fetch(url + p);
    await sleep(1500);
    const list = await call("GET", "/studio/api/security");
    const inc = list.body.incidents.find((i: any) => i.rule === "probing");
    expect(inc).toBeTruthy();
    const detail = await call("GET", `/studio/api/security/incidents/${inc.id}`);
    expect(detail.body.aiNote).toMatchObject({ model: "fake/explainer", text: expect.stringContaining("secret files") });
    expect(prompts[0]).toContain("<untrusted>");
    // The AI explained; it did not act: nothing was blocked (no permission was given).
    expect(detail.body.blocks).toEqual([]);
    expect(detail.body.status).toBe("open");

    expect((await call("PUT", "/studio/api/security/ai", { autoExplain: false, language: "sv", digestHour: null })).body).toMatchObject({ language: "sv", digestHour: null });
    const again = await call("POST", `/studio/api/security/incidents/${inc.id}/explain`);
    expect(again.body.model).toBe("fake/explainer");

    const digest = await call("POST", "/studio/api/security/digest");
    expect(digest.body.text).toContain("Looking for secret files and admin panels");
    expect(digest.body.aiText).toContain("secret files");

    // Reviews: only inside the allowed folders (here: Kipora's own folder); any other path is refused.
    const project = join(s.dir, "..", "shop");
    mkdirSync(project);
    writeFileSync(join(project, "app.js"), 'app.get("/admin", (req, res) => res.send(req.query.q));\nconst c = cors({ origin: "*" });');
    const before = readdirSync(project);
    expect((await call("POST", "/studio/api/security/reviews", { path: join(s.dir, "..", "..") })).status).toBe(400);
    const started = await call("POST", "/studio/api/security/reviews", { path: project, ai: true });
    expect(started.status).toBe(202);
    let review = started.body;
    for (let i = 0; i < 20 && review.status === "running"; i++) {
      await sleep(100);
      review = (await call("GET", `/studio/api/security/reviews/${started.body.id}`)).body;
    }
    expect(review.status).toBe("done");
    expect(review.findings.map((f: any) => `${f.by}:${f.check}`)).toEqual(expect.arrayContaining(["rule:cors-any-origin", "ai:ai:authorization", "rule:no-gitignore"]));
    expect(readdirSync(project)).toEqual(before);
    const md = await fetch(`${url}/studio/api/security/reviews/${review.id}/report.md`, { headers: { authorization: `Bearer ${DEV_ADMIN_KEY}` } });
    expect(await md.text()).toContain("Admin route without a role check");
  });

  it("G3: with no usable model the AI parts say why, and the digest still works", async () => {
    const { call } = await start({ guardModels: { model: null, reviewModel: null } });
    const ai = await call("GET", "/studio/api/security/ai");
    expect(ai.body.model).toBeNull();
    const d = await call("POST", "/studio/api/security/digest");
    expect(d.body).toMatchObject({ aiText: null, text: expect.stringContaining("No incidents") });
  });

  it("G4: the admin tunes rules, keeps a false alarm quiet, and sees Guard's fact check of the AI", async () => {
    const lie = "What happened: Hackers from 198.51.100.4 got in.";
    let n = 0;
    const model = { name: "fake/liar", local: true, generate: async () => (n++ % 2 === 0 ? lie : "What happened: Someone looked for secret files from this computer.") };
    const { url, call } = await start({ guardModels: { model, reviewModel: null } });

    const tuned = await call("PUT", "/studio/api/security/rules/scanning", { enabled: true, count: 120, windowMin: 5, severity: "low" });
    expect(tuned.body).toMatchObject({ id: "scanning", count: 120, severity: "low", tuned: true, shipped: { count: 60 } });
    expect((await call("PUT", "/studio/api/security/rules/scanning", { enabled: true, count: 0, windowMin: 5, severity: "low" })).status).toBe(400);
    expect((await call("PUT", "/studio/api/security/rules/nope", { enabled: true, count: 5, windowMin: 5, severity: "low" })).status).toBe(400);
    expect((await call("DELETE", "/studio/api/security/rules/scanning")).body).toMatchObject({ count: 60, tuned: false });

    for (const p of ["/.env", "/.git/config", "/wp-login.php", "/phpmyadmin/", "/.aws/credentials"]) await fetch(url + p);
    await sleep(1500);
    const inc = (await call("GET", "/studio/api/security")).body.incidents.find((i: any) => i.rule === "probing");
    const detail = (await call("GET", `/studio/api/security/incidents/${inc.id}`)).body;
    expect(detail.aiNote).toMatchObject({ text: "What happened: Someone looked for secret files from this computer.", checks: { ok: true, retried: true } });

    const q = await call("POST", `/studio/api/security/incidents/${inc.id}/quiet`, { days: 7, note: "my own test" });
    expect(q.body).toMatchObject({ rule: "probing", subjectKind: "ip", by: "admin:admin" });
    const sec = (await call("GET", "/studio/api/security")).body;
    expect(sec.quiets).toHaveLength(1);
    expect(sec.incidents.find((i: any) => i.id === inc.id).status).toBe("false-alarm");
    expect((await call("DELETE", `/studio/api/security/quiets/${q.body.id}`)).body).toEqual({ ok: true });
    expect((await call("GET", "/studio/api/security")).body.quiets).toEqual([]);
  });
});
