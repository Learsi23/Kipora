import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { createHmac } from "node:crypto";
import { Kipora, agent } from "@kipora/core";
import { mockProvider, router, say } from "@kipora/models";
import { generateApiKey, startServer } from "@kipora/server";
import { KiporaApiError, KiporaWidgetChat, readWebhook, verifyWebhook } from "../src/index.ts";

const kipora = new Kipora({
  providers: [mockProvider({ id: "m", script: [say("Hi, this is the clinic."), say("Still here."), say("New conversation.")] })],
  agents: [agent({ name: "clinica", instructions: "", model: router({ tiers: ["m/x"] }) })],
});
const widget = generateApiKey("web", ["widget"], { agents: ["clinica"], origins: ["http://localhost:4200"] });
let server: Awaited<ReturnType<typeof startServer>>;
let base = "";

beforeAll(async () => {
  server = await startServer({ kipora, keys: [widget.entry], port: 0, scheduler: false, onError: () => {} });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

// Node's fetch does not send Origin by itself (a browser does): add it as the page at localhost:4200 would.
const fromSite = (origin: string): typeof fetch => (url, init) =>
  fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string>), origin } });

describe("KiporaWidgetChat", () => {
  it("chats with the widget key, streams the text and keeps the conversation", async () => {
    const chat = new KiporaWidgetChat({ baseUrl: base, widgetKey: widget.key, fetch: fromSite("http://localhost:4200") });
    let streamed = "";
    const first = await chat.send("Hola", { onText: (d) => (streamed += d) });
    expect(first).toEqual({ status: "completed", text: "Hi, this is the clinic." });
    expect(streamed).toBe("Hi, this is the clinic.");
    const thread = chat.thread;
    expect(thread).toMatch(/^[0-9a-f-]{36}\./);

    await chat.send("Still there?");
    expect(chat.thread).toBe(thread);
    const runs = await kipora.store.listRuns!({ threadId: `w_${thread!.split(".")[0]}` });
    expect(runs).toHaveLength(2);

    chat.reset();
    await chat.send("Otra cosa");
    expect(chat.thread).not.toBe(thread);
  });

  it("is refused from another web site", async () => {
    const chat = new KiporaWidgetChat({ baseUrl: base, widgetKey: widget.key, fetch: fromSite("https://evil.example") });
    await expect(chat.send("Hola")).rejects.toMatchObject({ status: 403 });
    await expect(chat.send("Hola")).rejects.toBeInstanceOf(KiporaApiError);
  });
});

describe("verifyWebhook (Web Crypto)", () => {
  const secret = "whsec_test";
  const body = JSON.stringify({ id: "evt_1", type: "request.created", createdAt: "2026-12-09T00:00:00Z", data: { name: "Ana" } });
  const sign = (t: number, b = body, s = secret) => `t=${t},v1=${createHmac("sha256", s).update(`${t}.${b}`).digest("hex")}`;
  const now = Math.floor(Date.now() / 1000);

  it("accepts Kipora's signature and rejects changed, old, foreign or broken ones", async () => {
    expect(await verifyWebhook(secret, body, sign(now))).toBe(true);
    expect(await verifyWebhook(secret, body + " ", sign(now))).toBe(false);
    expect(await verifyWebhook(secret, body, sign(now - 400))).toBe(false);
    expect(await verifyWebhook(secret, body, sign(now, body, "whsec_other"))).toBe(false);
    expect(await verifyWebhook(secret, body, "t=1,v1=abc")).toBe(false);
    expect(await verifyWebhook(secret, body, null)).toBe(false);
  });

  it("readWebhook verifies and parses", async () => {
    const event = await readWebhook<{ name: string }>(secret, body, sign(now));
    expect(event?.type).toBe("request.created");
    expect(event?.data.name).toBe("Ana");
    expect(await readWebhook(secret, body, sign(now, body, "x"))).toBeNull();
  });
});
