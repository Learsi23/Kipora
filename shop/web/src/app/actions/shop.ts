"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { api } from "@/lib/api";
import type { CheckoutResponse, OrderView } from "@/lib/types";

/** The last order of this browser, so the confirmation page can show it without the email in the URL. */
const LAST_ORDER_COOKIE = "tz_order";

export type CheckoutState = { error?: string; fieldErrors?: Record<string, string[]>; paymentPath?: string };

export async function checkout(_: CheckoutState, form: FormData): Promise<CheckoutState> {
  let lines: { productId: string; quantity: number }[];
  try {
    lines = (JSON.parse(String(form.get("lines") ?? "[]")) as { productId: string; quantity: number }[]).map((l) => ({
      productId: String(l.productId),
      quantity: Number(l.quantity),
    }));
  } catch {
    return { error: "El carrito no es válido." };
  }
  if (lines.length === 0) return { error: "El carrito está vacío." };

  const email = String(form.get("email") ?? "").trim();
  const result = await api<CheckoutResponse>("/api/orders/checkout", {
    method: "POST",
    // Generated when the checkout page loaded: pressing "Pagar" twice creates one order.
    idempotencyKey: String(form.get("idempotencyKey") ?? ""),
    body: {
      email,
      name: String(form.get("name") ?? "").trim(),
      line1: String(form.get("line1") ?? "").trim(),
      postalCode: String(form.get("postalCode") ?? "").trim(),
      city: String(form.get("city") ?? "").trim(),
      lines,
    },
  });

  if (!result.ok) {
    return { error: result.message, fieldErrors: result.fieldErrors };
  }

  (await cookies()).set(LAST_ORDER_COOKIE, JSON.stringify({ number: result.data.orderNumber, email }), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 24 * 3600,
  });
  return { paymentPath: `/pay/${encodeURIComponent(result.data.paymentReference)}` };
}

export async function pay(form: FormData) {
  const reference = String(form.get("reference") ?? "");
  const outcome = form.get("outcome") === "failed" ? "failed" : "succeeded";
  const result = await api<unknown>(`/api/payments/fakepay/${encodeURIComponent(reference)}/${outcome}`, { method: "POST", auth: false });
  if (!result.ok) {
    redirect(`/pay/${encodeURIComponent(reference)}?error=1`);
  }
  redirect(outcome === "succeeded" ? "/orders?paid=1" : `/pay/${encodeURIComponent(reference)}?failed=1`);
}

export type LookupState = { error?: string; order?: OrderView };

export async function lookupOrder(_: LookupState, form: FormData): Promise<LookupState> {
  const number = Number(String(form.get("number") ?? "").replace(/\D/g, ""));
  const email = String(form.get("email") ?? "").trim();
  if (!number || !email) return { error: "Escribe el número de pedido y el email de la compra." };
  return findOrder(number, email);
}

export async function lastOrder(): Promise<LookupState | null> {
  const raw = (await cookies()).get(LAST_ORDER_COOKIE)?.value;
  if (!raw) return null;
  try {
    const { number, email } = JSON.parse(raw) as { number: number; email: string };
    return findOrder(number, email);
  } catch {
    return null;
  }
}

async function findOrder(number: number, email: string): Promise<LookupState> {
  const params = new URLSearchParams({ number: String(number), email });
  const result = await api<OrderView>(`/api/orders/lookup?${params}`, { auth: false });
  return result.ok ? { order: result.data } : { error: result.status === 404 ? "No hay ningún pedido con ese número y ese email." : result.message };
}

export type ReviewState = { error?: string; done?: boolean };

export async function submitReview(_: ReviewState, form: FormData): Promise<ReviewState> {
  const rating = Number(form.get("rating"));
  if (!(rating >= 1 && rating <= 5)) return { error: "Elige de 1 a 5 estrellas." };
  const result = await api("/api/orders/reviews", {
    method: "POST",
    auth: false,
    body: {
      orderNumber: Number(form.get("orderNumber")),
      rating,
      comment: String(form.get("comment") ?? "").trim() || null,
      token: String(form.get("token") ?? ""),
    },
  });
  if (result.ok) return { done: true };
  if (result.status === 403) return { error: "El enlace no es válido para este pedido." };
  if (result.status === 409) return { error: "Este pedido ya tiene una valoración. ¡Gracias!" };
  return { error: result.message };
}
