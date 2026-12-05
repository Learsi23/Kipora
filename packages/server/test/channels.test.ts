import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Kipora, agent, tool } from "@kipora/core";
import { callTool, mockProvider, router, say, type ModelRequest } from "@kipora/models";
import { createApi, emailChannel, generateApiKey, slackChannel, splitText, telegramChannel, whatsappChannel, type OutboundEmail } from "../src/index.ts";

const admin = generateApiKey("admin");
type Sent = { url: string; headers: Record<string, string>; body: any };

function fakeFetch(reply: unknown = { ok: true }) {
  const sent: Sent[] = [];
  const f = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { f, sent };
}

async function until(check: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

function bot(script: Parameters<typeof mockProvider>[0]["script"], tools: any[] = []) {
  const llm = mockProvider({ id: "m", script });
  const kipora = new Kipora({ providers: [llm], agents: [agent({ name: "soporte", instructions: "", untrustedInput: true, tools, model: router({ tiers: ["m/x"] }) })] });
  return { kipora, llm };
}

const tgUpdate = (id: number, text?: string, chat = 555) =>
  JSON.stringify({ update_id: id, message: { message_id: id, chat: { id: chat }, from: { id: 42 }, ...(text !== undefined ? { text } : { photo: [{}] }) } });

describe("Telegram", () => {
  it("checks the secret, answers in the chat, remembers the conversation, ignores retries", async () => {
    const seen: ModelRequest[] = [];
    const { kipora } = bot([say("¡Hola! ¿En qué te ayudo?"), (req) => { seen.push({ ...req, messages: structuredClone(req.messages) }); return say("Tu pedido llega mañana."); }]);
    const { f, sent } = fakeFetch();
    const app = createApi({ kipora, keys: [admin.entry], channels: [telegramChannel({ agent: "soporte", token: "123:ABC", secret: "s3cr3t-token", fetch: f })] });
    const post = (body: string, secret = "s3cr3t-token") =>
      app.request("/channels/telegram", { method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret }, body });

    expect((await post(tgUpdate(1, "hola"), "wrong")).status).toBe(401);
    expect((await post(tgUpdate(1, "hola"))).status).toBe(200);
    await until(() => sent.length === 1);
    expect(sent[0]).toMatchObject({ url: "https://api.telegram.org/bot123:ABC/sendMessage", body: { chat_id: "555", text: "¡Hola! ¿En qué te ayudo?" } });

    expect((await post(tgUpdate(1, "hola"))).status).toBe(200); // Telegram retrying the same update
    await post(tgUpdate(2, "¿y mi pedido?"));
    await until(() => sent.length === 2);
    expect(sent[1]!.body.text).toBe("Tu pedido llega mañana.");
    // Same chat = same thread: the second turn sees the first one.
    // (the user's turns arrive marked as untrusted data: untrustedInput)
    const turns = seen[0]!.messages.map((m) => String(m.content));
    expect(turns).toHaveLength(3);
    ["hola", "¡Hola! ¿En qué te ayudo?", "¿y mi pedido?"].forEach((t, i) => expect(turns[i]).toContain(t));
    const runs = await kipora.store.listRuns!({});
    expect(runs).toHaveLength(2);
    expect(runs[0]!.resourceId).toBe("telegram:42");

    await post(tgUpdate(3)); // a photo
    await until(() => sent.length === 3);
    expect(sent[2]!.body.text).toMatch(/solo puedo leer mensajes de texto/);
  });

  it("an answer that needs approval: 'waiting' now, the real answer after a human approves", async () => {
    const cancelar = tool({ name: "cancelar_pedido", description: "x", input: z.object({ id: z.string() }), effect: "unsafe", policy: { approval: true }, run: async () => "cancelado" });
    const { kipora } = bot([callTool("cancelar_pedido", { id: "7" }), say("Pedido 7 cancelado.")], [cancelar]);
    const { f, sent } = fakeFetch();
    const app = createApi({ kipora, keys: [admin.entry], channels: [telegramChannel({ agent: "soporte", token: "t", secret: "s3cr3t-token", fetch: f })] });
    await app.request("/channels/telegram", { method: "POST", headers: { "x-telegram-bot-api-secret-token": "s3cr3t-token" }, body: tgUpdate(9, "cancela el pedido 7") });
    await until(() => sent.length === 1);
    expect(sent[0]!.body.text).toMatch(/confirmarlo con una persona/);
    const [pending] = await kipora.pendingApprovals();
    await kipora.decide(pending!.runId, pending!.stepKey, { approved: true, by: "ana" });
    await until(() => sent.length === 2);
    expect(sent[1]!.body).toEqual({ chat_id: "555", text: "Pedido 7 cancelado." });
  });

  it("limits messages per sender and can answer only some senders", async () => {
    const { kipora, llm } = bot([say("uno"), say("dos")]);
    const { f, sent } = fakeFetch();
    const app = createApi({
      kipora, keys: [admin.entry],
      channels: [telegramChannel({ agent: "soporte", token: "t", secret: "s3cr3t-token", fetch: f, limits: ["1/minute"], allow: (from) => from === "42" })],
    });
    const post = (b: string) => app.request("/channels/telegram", { method: "POST", headers: { "x-telegram-bot-api-secret-token": "s3cr3t-token" }, body: b });
    await post(tgUpdate(1, "a"));
    await post(tgUpdate(2, "b"));
    await until(() => sent.length === 2);
    expect(sent.map((s) => s.body.text).sort()).toEqual(["Has enviado muchos mensajes seguidos. Espera un poco, por favor.", "uno"]);
    await post(JSON.stringify({ update_id: 3, message: { message_id: 3, chat: { id: 1 }, from: { id: 99 }, text: "hola" } }));
    await new Promise((r) => setTimeout(r, 50));
    expect(llm.calls).toHaveLength(1); // the stranger got nothing
  });
});

describe("WhatsApp", () => {
  const opts = { agent: "soporte", accessToken: "EAAG-test", appSecret: "app-secret", verifyToken: "verify-me", phoneNumberId: "1099" };
  it("subscription handshake, signature, answer through the Graph API", async () => {
    const { kipora } = bot([say("Hola desde WhatsApp")]);
    const { f, sent } = fakeFetch({ messages: [{ id: "wamid.out" }] });
    const app = createApi({ kipora, keys: [admin.entry], channels: [whatsappChannel({ ...opts, fetch: f })] });

    const hs = await app.request("/channels/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345");
    expect(await hs.text()).toBe("12345");
    expect((await app.request("/channels/whatsapp?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1")).status).toBe(403);

    const body = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: "1099" }, messages: [{ id: "wamid.1", from: "34600111222", type: "text", text: { body: "hola" } }] } }] }] });
    const sig = `sha256=${createHmac("sha256", "app-secret").update(body).digest("hex")}`;
    expect((await app.request("/channels/whatsapp", { method: "POST", headers: { "x-hub-signature-256": "sha256=00" }, body })).status).toBe(401);
    expect((await app.request("/channels/whatsapp", { method: "POST", headers: { "x-hub-signature-256": sig }, body })).status).toBe(200);
    await until(() => sent.length === 1);
    expect(sent[0]).toMatchObject({
      url: "https://graph.facebook.com/v21.0/1099/messages",
      headers: { authorization: "Bearer EAAG-test" },
      body: { messaging_product: "whatsapp", to: "34600111222", type: "text", text: { body: "Hola desde WhatsApp" } },
    });
  });
});

describe("Slack", () => {
  const sign = (body: string, ts = String(Math.floor(Date.now() / 1000))) => ({
    "x-slack-request-timestamp": ts,
    "x-slack-signature": `v0=${createHmac("sha256", "slack-signing").update(`v0:${ts}:${body}`).digest("hex")}`,
  });
  it("URL verification, signed and fresh requests only, answers in the thread of the mention", async () => {
    const seen: ModelRequest[] = [];
    const { kipora } = bot([(req) => { seen.push({ ...req, messages: structuredClone(req.messages) }); return say("Las vacaciones se piden en RRHH."); }]);
    const { f, sent } = fakeFetch({ ok: true });
    const app = createApi({ kipora, keys: [admin.entry], channels: [slackChannel({ agent: "soporte", botToken: "xoxb-test", signingSecret: "slack-signing", fetch: f })] });

    const challenge = JSON.stringify({ type: "url_verification", challenge: "abc" });
    expect(await (await app.request("/channels/slack", { method: "POST", headers: sign(challenge), body: challenge })).json()).toEqual({ challenge: "abc" });

    const mention = JSON.stringify({ type: "event_callback", event_id: "Ev1", event: { type: "app_mention", user: "U1", text: "<@UBOT> ¿cómo pido vacaciones?", channel: "C9", ts: "1712.0001" } });
    expect((await app.request("/channels/slack", { method: "POST", headers: sign(mention, "1000"), body: mention })).status).toBe(401); // old
    expect((await app.request("/channels/slack", { method: "POST", headers: { ...sign(mention), "x-slack-signature": "v0=bad" }, body: mention })).status).toBe(401);
    await app.request("/channels/slack", { method: "POST", headers: sign(mention), body: mention });
    await until(() => sent.length === 1);
    expect(seen[0]!.messages.at(-1)!.content).toContain("¿cómo pido vacaciones?");
    expect(String(seen[0]!.messages.at(-1)!.content)).not.toContain("<@UBOT>");
    expect(sent[0]).toMatchObject({ url: "https://slack.com/api/chat.postMessage", headers: { authorization: "Bearer xoxb-test" }, body: { channel: "C9", thread_ts: "1712.0001", text: "Las vacaciones se piden en RRHH." } });

    const fromBot = JSON.stringify({ type: "event_callback", event_id: "Ev2", event: { type: "message", channel_type: "im", bot_id: "B1", user: "U2", text: "eco", channel: "D1", ts: "1" } });
    await app.request("/channels/slack", { method: "POST", headers: sign(fromBot), body: fromBot });
    await new Promise((r) => setTimeout(r, 30));
    expect(seen).toHaveLength(1); // never answers bots (or itself)
  });
});

describe("Email", () => {
  it("inbound webhook with a secret (Postmark format), answer through your send function, in the same thread", async () => {
    const seen: ModelRequest[] = [];
    const { kipora } = bot([(req) => { seen.push({ ...req, messages: structuredClone(req.messages) }); return say("Le enviamos la factura hoy."); }]);
    const out: OutboundEmail[] = [];
    const app = createApi({
      kipora, keys: [admin.entry],
      channels: [emailChannel({ agent: "soporte", secret: "a-long-shared-secret", send: async (m) => { out.push(m); } })],
    });
    const body = JSON.stringify({ From: "Ana Pérez <Ana@Example.com>", Subject: "Factura de marzo", TextBody: "¿Me reenvían la factura?", MessageID: "<m1@example.com>" });
    expect((await app.request("/channels/email", { method: "POST", headers: { authorization: "Bearer nope" }, body })).status).toBe(401);
    await app.request("/channels/email", { method: "POST", headers: { authorization: "Bearer a-long-shared-secret" }, body });
    await until(() => out.length === 1);
    expect(seen[0]!.messages.at(-1)!.content).toContain("Asunto: Factura de marzo");
    expect(out[0]).toEqual({ to: "ana@example.com", subject: "Re: Factura de marzo", text: "Le enviamos la factura hoy.", inReplyTo: "<m1@example.com>" });
    const [run] = await kipora.store.listRuns!({});
    expect(run!.resourceId).toBe("email:ana@example.com");
  });
});

describe("channel setup", () => {
  it("rejects unknown agents and duplicate ids; splits long answers at line breaks", () => {
    const { kipora } = bot([]);
    const tg = (agentName: string) => telegramChannel({ agent: agentName, token: "t", secret: "s" });
    expect(() => createApi({ kipora, keys: [admin.entry], channels: [tg("nadie")] })).toThrow(/does not exist/);
    expect(() => createApi({ kipora, keys: [admin.entry], channels: [tg("soporte"), tg("soporte")] })).toThrow(/Two channels/);
    const parts = splitText(`${"a".repeat(30)}\n${"b".repeat(30)}`, 40);
    expect(parts).toEqual(["a".repeat(30), "b".repeat(30)]);
    expect(splitText("x".repeat(100), 40).map((p) => p.length)).toEqual([40, 40, 20]);
  });
});
