import type { Metadata } from "next";
import { getSessionUser } from "@/lib/session";
import { newKey } from "@/lib/format";
import { CheckoutForm } from "./checkout-form";

export const metadata: Metadata = { title: "Caja" };

export default async function CheckoutPage() {
  const user = await getSessionUser();
  const isCustomer = user?.roles.includes("Customer") ?? false;
  // One key per visit to this page: a double click or a retry after a lost connection
  // sends the same key, and the API returns the same order instead of creating two.
  return <CheckoutForm idempotencyKey={newKey()} email={isCustomer ? user!.email : ""} />;
}
