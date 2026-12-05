/**
 * Channels: talk to an agent from Telegram, WhatsApp, Slack or email. Each platform calls a webhook of the API
 * (POST /channels/<id>); Kipora checks the platform's signature, answers 200 at once, runs the agent and sends the
 * answer back with the platform's API.
 *
 *  - Conversation: every chat (Telegram chat, WhatsApp number, Slack thread, email address) is a threadId
 *    "channel:<id>:<chat>", so the agent remembers the previous turns.
 *  - Person: resourceId "<id>:<sender>" (memories per person, and eraseSubject() for the GDPR).
 *  - Messages from these platforms come from people you don't control: give the agent `untrustedInput: true`.
 *  - An answer that needs a human approval is sent when someone approves it (from the panel or the API).
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export interface InboundMessage {
  /** The platform's message id (to ignore the retries of the same message). */
  id: string;
  /** Who wrote it (Telegram user, phone number, Slack user, email address). */
  from: string;
  /** Where to answer (Telegram chat, phone number, Slack channel/thread, email address). */
  conversation: string;
  text: string;
}

export interface ChannelReceive {
  /** What to answer the platform's HTTP request (normally 200 at once). */
  response: Response;
  messages: InboundMessage[];
  /** Messages that are not text (a photo, a voice note): they get a polite "text only". */
  unsupported?: Array<{ id: string; conversation: string }>;
}

export interface ChannelTexts {
  /** The answer needs a person to approve an action. */
  waiting?: string;
  /** Something failed. */
  failed?: string;
  /** Too many messages from this sender. */
  limited?: string;
  /** A photo, audio... */
  notText?: string;
}

export interface Channel {
  /** Part of the URL: POST /channels/<id>. Letters, digits, - and _. */
  id: string;
  /** The agent (or workflow returning text) that answers. */
  agent: string;
  /** Tenant of every run of this channel (multi-tenant). */
  tenant?: string;
  /** Messages per sender. Default ["20/minute", "300/day"]. */
  limits?: string[];
  /** Only these senders are answered (a team's bot). Default: everybody. */
  allow?: (from: string) => boolean;
  texts?: ChannelTexts;
  /** GET on the webhook URL: subscription handshake (WhatsApp). */
  verify?(url: URL): Response | undefined;
  /** Checks the signature and reads the messages. Throw ChannelAuthError if the request is not genuine. */
  receive(raw: string, headers: Headers): Promise<ChannelReceive> | ChannelReceive;
  /** Sends a text to a conversation. */
  send(conversation: string, text: string): Promise<void>;
}

export class ChannelAuthError extends Error {}

export const DEFAULT_TEXTS: Required<ChannelTexts> = {
  waiting: "Tengo que confirmarlo con una persona del equipo. Te escribo en cuanto me respondan.",
  failed: "Lo siento, ahora no puedo responder. Inténtalo de nuevo en un rato.",
  limited: "Has enviado muchos mensajes seguidos. Espera un poco, por favor.",
  notText: "Por ahora solo puedo leer mensajes de texto.",
};

type Fetch = typeof fetch;

const ok = () => new Response("ok", { status: 200 });
const equal = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
const hmac = (secret: string, data: string) => createHmac("sha256", secret).update(data).digest("hex");

/** Splits a long answer into pieces the platform accepts, at line or word breaks. */
export function splitText(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = rest.lastIndexOf(" ", max);
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

async function call(f: Fetch, platform: string, url: string, init: RequestInit): Promise<unknown> {
  const res = await f(url, { ...init, signal: AbortSignal.timeout(15_000) });
  const body = await res.json().catch(() => ({}));
  // Slack answers 200 with { ok: false } on errors.
  if (!res.ok || (body as { ok?: boolean }).ok === false) {
    const why = (body as { description?: string; error?: string | { message?: string } }).description
      ?? (typeof (body as { error?: unknown }).error === "string" ? (body as { error: string }).error : (body as { error?: { message?: string } }).error?.message);
    throw new Error(`${platform}: HTTP ${res.status}${why ? ` (${why})` : ""}`);
  }
  return body;
}

interface Common {
  /** URL id. Defaults: "telegram", "whatsapp", "slack", "email". */
  id?: string;
  agent: string;
  tenant?: string;
  limits?: string[];
  allow?: (from: string) => boolean;
  texts?: ChannelTexts;
  /** For tests. */
  fetch?: Fetch;
}

// ---------------------------------------------------------------- Telegram

/**
 * Telegram bot. Create it with @BotFather (gives the token) and register the webhook once:
 *   https://api.telegram.org/bot<token>/setWebhook?url=https://your.domain/channels/telegram&secret_token=<secret>
 * Telegram then sends that secret in every call (X-Telegram-Bot-Api-Secret-Token).
 */
export function telegramChannel(opts: Common & { token: string; secret: string; apiBase?: string }): Channel {
  if (!opts.token || !opts.secret) throw new Error("telegramChannel: token and secret are required");
  const f = opts.fetch ?? fetch;
  const api = `${opts.apiBase ?? "https://api.telegram.org"}/bot${opts.token}`;
  return {
    id: opts.id ?? "telegram", agent: opts.agent, tenant: opts.tenant, limits: opts.limits, allow: opts.allow, texts: opts.texts,
    receive(raw, headers) {
      if (!equal(headers.get("x-telegram-bot-api-secret-token") ?? "", opts.secret)) throw new ChannelAuthError("bad secret token");
      const u = JSON.parse(raw) as { update_id: number; message?: { message_id: number; chat: { id: number }; from?: { id: number; is_bot?: boolean }; text?: string } };
      const m = u.message;
      if (!m || m.from?.is_bot) return { response: ok(), messages: [] };
      const conversation = String(m.chat.id);
      if (typeof m.text !== "string") return { response: ok(), messages: [], unsupported: [{ id: String(u.update_id), conversation }] };
      return { response: ok(), messages: [{ id: String(u.update_id), from: String(m.from?.id ?? m.chat.id), conversation, text: m.text }] };
    },
    async send(conversation, text) {
      for (const piece of splitText(text, 4000)) {
        await call(f, "Telegram", `${api}/sendMessage`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: conversation, text: piece }),
        });
      }
    },
  };
}

// ---------------------------------------------------------------- WhatsApp (Meta Cloud API)

/**
 * WhatsApp Business (Meta Cloud API). In the Meta app: Webhook URL https://your.domain/channels/whatsapp,
 * "verify token" = verifyToken, subscribe to "messages". appSecret (App settings > Basic) checks the
 * X-Hub-Signature-256 of every call; accessToken and phoneNumberId send the answers.
 */
export function whatsappChannel(opts: Common & { accessToken: string; appSecret: string; verifyToken: string; phoneNumberId: string; apiVersion?: string; apiBase?: string }): Channel {
  if (!opts.accessToken || !opts.appSecret || !opts.verifyToken || !opts.phoneNumberId) {
    throw new Error("whatsappChannel: accessToken, appSecret, verifyToken and phoneNumberId are required");
  }
  const f = opts.fetch ?? fetch;
  const url = `${opts.apiBase ?? "https://graph.facebook.com"}/${opts.apiVersion ?? "v21.0"}/${opts.phoneNumberId}/messages`;
  return {
    id: opts.id ?? "whatsapp", agent: opts.agent, tenant: opts.tenant, limits: opts.limits, allow: opts.allow, texts: opts.texts,
    verify(u) {
      if (u.searchParams.get("hub.mode") !== "subscribe") return undefined;
      if (!equal(u.searchParams.get("hub.verify_token") ?? "", opts.verifyToken)) return new Response("forbidden", { status: 403 });
      return new Response(u.searchParams.get("hub.challenge") ?? "", { status: 200 });
    },
    receive(raw, headers) {
      const sig = headers.get("x-hub-signature-256") ?? "";
      if (!equal(sig, `sha256=${hmac(opts.appSecret, raw)}`)) throw new ChannelAuthError("bad signature");
      const body = JSON.parse(raw) as { entry?: Array<{ changes?: Array<{ value?: { metadata?: { phone_number_id?: string }; messages?: Array<{ id: string; from: string; type: string; text?: { body: string } }> } }> }> };
      const messages: InboundMessage[] = [];
      const unsupported: Array<{ id: string; conversation: string }> = [];
      for (const e of body.entry ?? []) for (const ch of e.changes ?? []) {
        // A webhook shared by several numbers: only this one's messages.
        if (ch.value?.metadata?.phone_number_id && ch.value.metadata.phone_number_id !== opts.phoneNumberId) continue;
        for (const m of ch.value?.messages ?? []) {
          if (m.type === "text" && m.text) messages.push({ id: m.id, from: m.from, conversation: m.from, text: m.text.body });
          else unsupported.push({ id: m.id, conversation: m.from });
        }
      }
      return { response: ok(), messages, unsupported };
    },
    async send(conversation, text) {
      for (const piece of splitText(text, 4000)) {
        await call(f, "WhatsApp", url, {
          method: "POST",
          headers: { authorization: `Bearer ${opts.accessToken}`, "content-type": "application/json" },
          body: JSON.stringify({ messaging_product: "whatsapp", to: conversation, type: "text", text: { body: piece } }),
        });
      }
    },
  };
}

// ---------------------------------------------------------------- Slack

/**
 * Slack app (Events API). Event Subscriptions: Request URL https://your.domain/channels/slack, bot events
 * "app_mention" and "message.im". signingSecret (Basic Information) checks every call; botToken (xoxb-...,
 * scopes app_mentions:read, im:history, chat:write) sends the answers, in the thread of the message.
 */
export function slackChannel(opts: Common & { botToken: string; signingSecret: string; apiBase?: string }): Channel {
  if (!opts.botToken || !opts.signingSecret) throw new Error("slackChannel: botToken and signingSecret are required");
  const f = opts.fetch ?? fetch;
  const api = opts.apiBase ?? "https://slack.com/api";
  return {
    id: opts.id ?? "slack", agent: opts.agent, tenant: opts.tenant, limits: opts.limits, allow: opts.allow, texts: opts.texts,
    receive(raw, headers) {
      const ts = headers.get("x-slack-request-timestamp") ?? "";
      // Older than 5 minutes: maybe a replayed request.
      if (!/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) throw new ChannelAuthError("stale request");
      if (!equal(headers.get("x-slack-signature") ?? "", `v0=${hmac(opts.signingSecret, `v0:${ts}:${raw}`)}`)) throw new ChannelAuthError("bad signature");
      const body = JSON.parse(raw) as {
        type: string; challenge?: string; event_id?: string;
        event?: { type: string; subtype?: string; bot_id?: string; user?: string; text?: string; channel?: string; ts?: string; thread_ts?: string; channel_type?: string };
      };
      if (body.type === "url_verification") return { response: Response.json({ challenge: body.challenge }), messages: [] };
      // Retries of an event we already acknowledged.
      if (headers.get("x-slack-retry-num")) return { response: ok(), messages: [] };
      const e = body.event;
      if (body.type !== "event_callback" || !e || e.bot_id || e.subtype || !e.user || !e.channel || !e.ts) return { response: ok(), messages: [] };
      // In channels only mentions; in direct messages, everything.
      if (e.type !== "app_mention" && !(e.type === "message" && e.channel_type === "im")) return { response: ok(), messages: [] };
      const text = (e.text ?? "").replace(/<@[A-Z0-9]+>/g, "").trim();
      if (!text) return { response: ok(), messages: [] };
      return { response: ok(), messages: [{ id: body.event_id ?? e.ts, from: e.user, conversation: `${e.channel}:${e.thread_ts ?? e.ts}`, text }] };
    },
    async send(conversation, text) {
      const [channel, thread] = conversation.split(":");
      for (const piece of splitText(text, 3900)) {
        await call(f, "Slack", `${api}/chat.postMessage`, {
          method: "POST",
          headers: { authorization: `Bearer ${opts.botToken}`, "content-type": "application/json; charset=utf-8" },
          body: JSON.stringify({ channel, thread_ts: thread, text: piece }),
        });
      }
    },
  };
}

// ---------------------------------------------------------------- Email

export interface InboundEmail {
  id: string;
  from: string;
  subject: string;
  text: string;
}

export interface OutboundEmail {
  to: string;
  subject: string;
  text: string;
  /** Message-ID of the email being answered (In-Reply-To / References), so mail apps keep the thread. */
  inReplyTo?: string;
}

/**
 * Email. Your email provider (Postmark, SendGrid Inbound Parse, Mailgun routes, Cloudflare Email Workers...) POSTs each
 * received email as JSON to https://your.domain/channels/email with the header "Authorization: Bearer <secret>".
 * The default reader understands Postmark ({ From, Subject, TextBody, MessageID }) and a plain { from, subject, text, id };
 * give `parse` for other formats. Answers go out through your `send` function (your SMTP, Resend, SES...).
 */
export function emailChannel(opts: Common & {
  secret: string;
  send: (mail: OutboundEmail) => Promise<void>;
  parse?: (body: unknown) => InboundEmail | undefined;
}): Channel {
  if (!opts.secret || opts.secret.length < 16) throw new Error("emailChannel: secret is required (16+ characters)");
  // Last subject and Message-ID per address, to answer in the same thread (memory of this process).
  const last = new Map<string, { subject: string; id: string }>();
  const parse = opts.parse ?? ((b: unknown): InboundEmail | undefined => {
    const x = b as Record<string, unknown>;
    const from = String(x.FromFull && typeof x.FromFull === "object" ? (x.FromFull as { Email?: string }).Email : x.From ?? x.from ?? "");
    const text = String(x.StrippedTextReply || x.TextBody || x.text || "");
    const id = String(x.MessageID ?? x.id ?? x.messageId ?? "");
    return from && text && id ? { id, from, subject: String(x.Subject ?? x.subject ?? ""), text } : undefined;
  });
  return {
    id: opts.id ?? "email", agent: opts.agent, tenant: opts.tenant, limits: opts.limits, allow: opts.allow, texts: opts.texts,
    receive(raw, headers) {
      const m = /^Bearer\s+(\S+)$/i.exec(headers.get("authorization") ?? "");
      if (!m || !equal(m[1]!, opts.secret)) throw new ChannelAuthError("bad secret");
      const mail = parse(JSON.parse(raw));
      if (!mail) return { response: ok(), messages: [] };
      // "Ana <ana@x.com>" -> "ana@x.com"
      const from = (/<([^>]+)>/.exec(mail.from)?.[1] ?? mail.from).trim().toLowerCase();
      if (last.size > 10_000) last.delete(last.keys().next().value!);
      last.set(from, { subject: mail.subject, id: mail.id });
      const text = mail.subject ? `Asunto: ${mail.subject}\n\n${mail.text}` : mail.text;
      return { response: ok(), messages: [{ id: mail.id, from, conversation: from, text }] };
    },
    async send(conversation, text) {
      const prev = last.get(conversation);
      const subject = prev?.subject ? (/^re:/i.test(prev.subject) ? prev.subject : `Re: ${prev.subject}`) : "Respuesta a tu mensaje";
      await opts.send({ to: conversation, subject, text, ...(prev?.id ? { inReplyTo: prev.id } : {}) });
    },
  };
}
