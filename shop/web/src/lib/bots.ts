import "server-only";
import { config } from "./config";

/** A bot as this server sees it (with its instructions and its agent). The browser only ever gets BotLook. */
export interface Bot {
  id: string;
  slug: string;
  name: string;
  shape: "Bubble" | "Robot" | "Logo";
  color: string;
  position: "right" | "left";
  greeting: string;
  instructions: string;
  canSearchProducts: boolean;
  canLookUpOrders: boolean;
  useKnowledge: boolean;
  canHandOff: boolean;
  allowedOrigins: string;
  isActive: boolean;
  hasLogo: boolean;
  agent: string;
}

export type BotLook = Pick<Bot, "slug" | "name" | "shape" | "color" | "position" | "greeting" | "hasLogo">;

export const SLUG = /^[a-z0-9][a-z0-9-]{1,59}$/;

// A bot is read on every message: keep it 30 seconds, so a change in the panel shows up quickly.
const cache = new Map<string, { bot: Bot | null; at: number }>();
const TTL_MS = 30_000;

/** The bot with its instructions, read with SHOP_WEB_KEY. Null if it does not exist or is switched off. */
export async function loadBot(slug: string): Promise<Bot | null> {
  if (!SLUG.test(slug) || !config.shopWebKey) return null;
  const hit = cache.get(slug);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.bot;

  let bot: Bot | null = null;
  try {
    const res = await fetch(`${config.apiUrl}/api/assistants/bots/${slug}`, {
      headers: { "X-Tenant": config.tenant, "X-Api-Key": config.shopWebKey, Accept: "application/json" },
      cache: "no-store",
    });
    if (res.ok) bot = (await res.json()) as Bot;
  } catch {
    return null; // the shop is down: do not cache that
  }
  if (cache.size > 500) cache.clear();
  cache.set(slug, { bot, at: Date.now() });
  return bot;
}

export function lookOf(bot: Bot): BotLook {
  const { slug, name, shape, color, position, greeting, hasLogo } = bot;
  return { slug, name, shape, color, position, greeting, hasLogo };
}

/** The sites allowed to embed this bot, as origins ("https://myshop.com"). */
export function allowedOrigins(bot: Bot): string[] {
  return bot.allowedOrigins.split(/[\s,]+/).filter(Boolean).map((o) => o.replace(/\/+$/, "").toLowerCase());
}

/**
 * Who may talk to the bot: this website itself, or a site the owner listed. The browser sends Origin
 * and a page cannot fake it; a script outside a browser can, which is why there is also a rate limit.
 */
export function originAllowed(bot: Bot, request: Request): string | null {
  const origin = request.headers.get("origin");
  if (!origin) return null;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  if (url.host === request.headers.get("host")) return origin;
  return allowedOrigins(bot).includes(origin.toLowerCase()) ? origin : null;
}

export function corsHeaders(origin: string | null): Record<string, string> {
  return origin
    ? {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "600",
        Vary: "Origin",
      }
    : { Vary: "Origin" };
}

/** What the agent is told about this bot. The owner's text is trusted: only staff can write it, in the panel. */
export function contextFor(bot: Bot): string {
  const lines = [`You are "${bot.name}", the chat assistant of this shop on its website.`];
  if (bot.instructions.trim()) lines.push(`The owner's instructions: ${bot.instructions.trim()}`);
  return lines.join("\n");
}
