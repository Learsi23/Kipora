/**
 * order-follow-up: a durable workflow, started by the shop's API when an order is delivered.
 *
 *   sleep (days in production) -> email asking for a rating -> wait for the rating (days)
 *   -> 4-5 stars: done | 1-3 stars: the care agent writes an apology, a person approves it
 *
 * It survives restarts: the function runs again from the top every time the run continues
 * (after sleeping, a signal, a restart), and every ctx.step / ctx.agent that already ran
 * returns its saved result instead of running again. No email is sent twice.
 */
import { z } from "zod";
import { workflow } from "@kipora/core";
import type { ShopApi } from "./shop-api.ts";

export function createFollowUp(api: ShopApi, timing: { delay: string; reviewWait: string }) {
  return workflow({
    name: "order-follow-up",
    input: z.object({ orderNumber: z.number().int().positive() }),
    run: async (ctx, { orderNumber }) => {
      await ctx.sleep("wait-after-delivery", timing.delay);

      const order = await ctx.step("order", () => api(`/api/admin/orders/${orderNumber}`));
      if (order.error || order.status !== "Delivered") return { orderNumber, result: "no follow-up" };

      const items = order.lines.map((l: { quantity: number; name: string }) => `${l.quantity} x ${l.name}`).join(", ");
      const letter = await ctx.agent("write", "writer",
        `The customer's order ${orderNumber} (${items}) was delivered. Ask how it went and ask them to rate the order using the link below your text.`);
      const link = await ctx.step("review-link", async () => (await api(`/api/admin/orders/${orderNumber}/review-link`)).link as string);

      await ctx.step("send", async () => {
        const sent = await api(`/api/admin/orders/${orderNumber}/emails`, {
          body: { subject: `Hur blev det med din order ${orderNumber}?`, body: `${letter.output}\n\nBetygsätt din order: ${link}` },
        });
        if (sent.error) throw new Error(sent.error);
        return true;
      }, { retries: 2 });

      // The shop's API sends this signal when the customer clicks a star.
      const review = await ctx.waitForSignal<{ rating: number; comment?: string | null }>("review", { timeout: timing.reviewWait });
      if (!review) return { orderNumber, result: "no rating" };
      if (review.rating >= 4) return { orderNumber, rating: review.rating, result: "happy customer" };

      await ctx.agent("apologise", "care",
        `Order ${orderNumber} was rated ${review.rating} of 5.` + (review.comment ? ` The customer wrote: "${review.comment}"` : ""));
      return { orderNumber, rating: review.rating, result: "apology written (sent once a person approved it)" };
    },
  });
}
