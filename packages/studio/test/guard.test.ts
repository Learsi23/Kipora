import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardClient } from "@kipora/guard";
import { DEV_ADMIN_KEY, initStudio, startStudio } from "../src/index.ts";

type Studio = Awaited<ReturnType<typeof startStudio>>;
const running: Studio[] = [];
afterEach(async () => {
  for (const s of running.splice(0)) await new Promise((r) => s.server.close(r));
});

async function start() {
  const cwd = mkdtempSync(join(tmpdir(), "kipora-guard-studio-"));
  initStudio({ cwd, dev: true });
  const s = await startStudio({ cwd, port: 0, env: { KIPORA_MODELS: "ollama/none:1b" } });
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
});
