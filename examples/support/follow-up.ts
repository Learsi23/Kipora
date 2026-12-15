/**
 * Example workflow: following up an order after the purchase.
 *
 *  1. Looks up the order.                                     (step)
 *  2. Waits a while (days in real life).                      (durable sleep)
 *  3. The support agent writes to the customer; the email
 *     needs human approval.                                   (child agent)
 *  4. Waits for the customer's rating, at most 1 day.         (signal with a timeout)
 *  5. Saves the rating.                                       (step)
 */
import { z } from "zod";
import { workflow } from "@kipora/core";
import { orders } from "./agent.ts";

export const ratings: Array<{ orderId: string; score: number | null }> = [];

export const orderFollowUp = workflow({
  name: "order_follow_up",
  description: "Writes to the customer after the purchase and collects their rating",
  input: z.object({ orderId: z.string(), wait: z.string().default("3d") }),
  run: async (ctx, { orderId, wait }) => {
    const order = await ctx.step("look_up", () => {
      const o = orders[orderId];
      if (!o) throw new Error(`There is no order ${orderId}`);
      return { ...o, orderId };
    });

    await ctx.sleep("wait_for_delivery", wait);

    const email = await ctx.agent("write_to_customer", "support",
      `Send an email to the customer of order ${orderId} (status: ${order.status}) asking whether everything arrived well ` +
      "and asking for a rating from 1 to 5.");

    const rating = await ctx.waitForSignal<{ score: number }>("rating", { timeout: "1d" });

    await ctx.step("save_rating", () => {
      ratings.push({ orderId, score: rating?.score ?? null });
      return true;
    });

    return { orderId, emailSent: email.status === "completed", score: rating?.score ?? null };
  },
});
