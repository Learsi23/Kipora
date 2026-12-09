import type { OrderStatus } from "./types";

const kr = new Intl.NumberFormat("es-ES", { style: "currency", currency: "SEK", maximumFractionDigits: 2 });
const dateTime = new Intl.DateTimeFormat("es-ES", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Stockholm" });

export const money = (amount: number) => kr.format(amount);
export const when = (iso: string | null | undefined) => (iso ? dateTime.format(new Date(iso)) : "—");

export const statusLabel: Record<OrderStatus, string> = {
  Pending: "Pendiente de pago",
  Paid: "Pagado",
  Shipped: "Enviado",
  Delivered: "Entregado",
  Cancelled: "Cancelado",
};

export const statusColor: Record<OrderStatus, string> = {
  Pending: "bg-amber-100 text-amber-900",
  Paid: "bg-sky-100 text-sky-900",
  Shipped: "bg-indigo-100 text-indigo-900",
  Delivered: "bg-emerald-100 text-emerald-900",
  Cancelled: "bg-stone-200 text-stone-700",
};

/** An Idempotency-Key the API accepts: 16-64 letters, digits, '-' or '_'. */
export const newKey = () => crypto.randomUUID().replaceAll("-", "");

/** The chats show plain text: small models still slip in Markdown now and then, so strip it. */
export function plain(text: string): string {
  return text
    .replace(/\*\*|__/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[*•]\s+/gm, "- ");
}
