import { SLUG } from "@/lib/bots";
import { config } from "@/lib/config";

/** The bot's logo, passed through from the shop API (PNG, JPEG or WebP: the API refuses SVG, which can carry script). */
export async function GET(_request: Request, ctx: RouteContext<"/api/bots/[slug]/logo">) {
  const { slug } = await ctx.params;
  if (!SLUG.test(slug)) return new Response(null, { status: 404 });
  const res = await fetch(`${config.apiUrl}/api/bots/${slug}/logo`, { headers: { "X-Tenant": config.tenant }, cache: "no-store" });
  const type = res.headers.get("content-type") ?? "";
  if (!res.ok || !/^image\/(png|jpeg|webp)$/.test(type)) return new Response(null, { status: 404 });
  return new Response(res.body, {
    headers: {
      "Content-Type": type,
      "Cache-Control": "public, max-age=300",
      "Access-Control-Allow-Origin": "*",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
