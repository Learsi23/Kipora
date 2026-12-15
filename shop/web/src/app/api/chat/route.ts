import { cookies } from "next/headers";
import { KiporaClient } from "@kipora/client";
import { config } from "@/lib/config";
import { OrderGuard } from "@/lib/order-guard";

/**
 * The customer chat. The browser posts a message here; this server calls Kipora's support
 * agent with KIPORA_SUPPORT_KEY (which only allows that one agent) and streams the answer
 * back as JSON lines. The key never leaves this server.
 */

const THREAD_COOKIE = "tz_chat";
const MAX_MESSAGE = 1000;
const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_WINDOW = 20;

// Every message costs model time: a conversation gets 20 messages per 10 minutes.
const recent = new Map<string, number[]>();

export async function POST(request: Request) {
  // Server Actions check this by themselves; a Route Handler has to do it itself.
  const origin = request.headers.get("origin");
  if (!origin || new URL(origin).host !== request.headers.get("host")) {
    return Response.json({ error: "Origin not allowed." }, { status: 403 });
  }

  if (!config.kiporaSupportKey) {
    return Response.json({ error: "The chat is not configured (KIPORA_SUPPORT_KEY is missing)." }, { status: 503 });
  }

  const body = (await request.json().catch(() => null)) as { message?: unknown } | null;
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (!message || message.length > MAX_MESSAGE) {
    return Response.json({ error: `Write a message (${MAX_MESSAGE} characters at most).` }, { status: 400 });
  }

  const jar = await cookies();
  let thread = jar.get(THREAD_COOKIE)?.value;
  if (!thread || !/^[0-9a-f-]{36}$/.test(thread)) {
    thread = crypto.randomUUID();
    jar.set(THREAD_COOKIE, thread, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 24 * 3600,
    });
  }

  const now = Date.now();
  const times = (recent.get(thread) ?? []).filter((t) => now - t < WINDOW_MS);
  if (times.length >= MAX_PER_WINDOW) {
    return Response.json({ error: "You have sent many messages in a row. Wait a few minutes." }, { status: 429 });
  }
  recent.set(thread, [...times, now]);

  const kipora = new KiporaClient({ baseUrl: config.kiporaUrl, apiKey: config.kiporaSupportKey });
  const encoder = new TextEncoder();
  const send = (controller: ReadableStreamDefaultController, data: unknown) =>
    controller.enqueue(encoder.encode(JSON.stringify(data) + "\n"));

  // Order details only reach the customer if the shop confirmed that order (see order-guard.ts).
  // Text streams live until it may be about an order; from then on it is held and checked first.
  const guard = new OrderGuard(thread);
  let shown = "";
  let holding = false;

  const stream = new ReadableStream({
    async start(controller) {
      try {
        for await (const m of kipora.stream("support", message, { threadId: `web:${thread}`, signal: request.signal })) {
          if (m.event === "text") {
            if (!holding && guard.shouldHold(shown + m.data.delta)) holding = true;
            if (!holding) {
              shown += m.data.delta;
              send(controller, { type: "text", delta: m.data.delta, step: m.data.stepKey });
            }
          } else if (m.event === "event") {
            guard.onEvent(m.data.event, m.data.data);
            if (m.data.event === "tool.called") send(controller, { type: "tool" });
          } else if (m.event === "done") {
            const output = m.data.output;
            send(controller, {
              type: "done",
              text: typeof output === "string" ? guard.check(output) : null,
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
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
  });
}
