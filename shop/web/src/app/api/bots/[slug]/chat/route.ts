import { KiporaClient } from "@kipora/client";
import { contextFor, corsHeaders, loadBot, originAllowed } from "@/lib/bots";
import { config } from "@/lib/config";
import { plain } from "@/lib/format";
import { OrderGuard } from "@/lib/order-guard";

/**
 * The chat of a bot made in Panel → Bots. widget.js posts here from this website or from a site
 * the owner allowed. This server loads the bot (look, instructions and which agent it uses),
 * calls Kipora with KIPORA_SUPPORT_KEY and streams back JSON lines. Neither key leaves this server.
 *
 * Unlike /api/chat, the text is not shown while it is written: Kipora checks the whole answer
 * first (prices and promises, see answerGuard in agents/bots.ts) and may replace it, so the
 * visitor only sees "typing…" and then the final, checked answer.
 */

const MAX_MESSAGE = 1000;
const WINDOW_MS = 10 * 60 * 1000;
const PER_THREAD = 20; // messages per conversation every 10 minutes
const PER_ADDRESS = 60; // and per visitor address, so new conversations do not get around it
const THREAD = /^[0-9a-f-]{36}$/;

const recent = new Map<string, number[]>();
function tooMany(key: string, max: number): boolean {
  const now = Date.now();
  const times = (recent.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (times.length >= max) return true;
  if (recent.size > 20_000) recent.clear();
  recent.set(key, [...times, now]);
  return false;
}

export async function OPTIONS(request: Request, ctx: RouteContext<"/api/bots/[slug]/chat">) {
  const { slug } = await ctx.params;
  const bot = await loadBot(slug);
  const origin = bot ? originAllowed(bot, request) : null;
  return new Response(null, { status: origin ? 204 : 403, headers: corsHeaders(origin) });
}

export async function POST(request: Request, ctx: RouteContext<"/api/bots/[slug]/chat">) {
  const { slug } = await ctx.params;
  const bot = await loadBot(slug);
  if (!bot || !bot.isActive) return Response.json({ error: "That assistant does not exist." }, { status: 404 });

  const origin = originAllowed(bot, request);
  const cors = corsHeaders(origin);
  if (!origin) return Response.json({ error: "This site cannot use this assistant." }, { status: 403, headers: cors });
  if (!config.kiporaSupportKey) {
    return Response.json({ error: "The chat is not configured (KIPORA_SUPPORT_KEY is missing)." }, { status: 503, headers: cors });
  }

  const body = (await request.json().catch(() => null)) as { message?: unknown; thread?: unknown } | null;
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  const thread = typeof body?.thread === "string" && THREAD.test(body.thread) ? body.thread : null;
  if (!message || message.length > MAX_MESSAGE || !thread) {
    return Response.json({ error: `Write a message (${MAX_MESSAGE} characters at most).` }, { status: 400, headers: cors });
  }

  const address = request.headers.get("x-forwarded-for")?.split(",").pop()?.trim() ?? "local";
  if (tooMany(`t:${thread}`, PER_THREAD) || tooMany(`a:${address}`, PER_ADDRESS)) {
    return Response.json({ error: "You have sent many messages in a row. Wait a few minutes." }, { status: 429, headers: cors });
  }

  // The model has no clock: it gets the shop's date and time with every message.
  const now = new Date().toLocaleString("sv-SE", { timeZone: "Europe/Stockholm" });
  const input = `[Now: ${now} (Europe/Stockholm).]\n${message}`;
  const threadId = `bot:${bot.slug}:${thread}`;

  const kipora = new KiporaClient({ baseUrl: config.kiporaUrl, apiKey: config.kiporaSupportKey });
  const guard = new OrderGuard(threadId);
  const encoder = new TextEncoder();
  const send = (c: ReadableStreamDefaultController, data: unknown) => c.enqueue(encoder.encode(JSON.stringify(data) + "\n"));

  const stream = new ReadableStream({
    async start(controller) {
      try {
        for await (const m of kipora.stream(bot.agent, input, { threadId, context: contextFor(bot), signal: request.signal })) {
          if (m.event === "event") {
            guard.onEvent(m.data.event, m.data.data);
            if (m.data.event === "tool.called") send(controller, { type: "tool" });
          } else if (m.event === "done") {
            const output = m.data.output;
            send(controller, {
              type: "done",
              text: typeof output === "string" ? plain(guard.check(output)) : null,
              failed: m.data.status === "failed",
            });
          } else if (m.event === "error") {
            send(controller, { type: "error" });
          }
        }
      } catch {
        send(controller, { type: "error" });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { ...cors, "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
  });
}
