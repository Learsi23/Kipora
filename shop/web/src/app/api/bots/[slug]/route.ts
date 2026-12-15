import { loadBot, lookOf } from "@/lib/bots";

/** The bot's look and greeting, for widget.js. Public (any site may show the button): never the instructions. */
export async function GET(_request: Request, ctx: RouteContext<"/api/bots/[slug]">) {
  const { slug } = await ctx.params;
  const bot = await loadBot(slug);
  const headers = { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=60" };
  if (!bot || !bot.isActive) return Response.json({ error: "That assistant does not exist." }, { status: 404, headers });
  return Response.json(lookOf(bot), { headers });
}
