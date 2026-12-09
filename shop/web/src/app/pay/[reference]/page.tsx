import type { Metadata } from "next";
import Link from "next/link";
import { pay } from "@/app/actions/shop";
import { SubmitButton } from "@/components/submit-button";
import { Notice } from "@/components/ui";
import { api } from "@/lib/api";
import { money } from "@/lib/format";
import type { FakePayView } from "@/lib/types";

export const metadata: Metadata = { title: "Pago" };

/**
 * FakePay: a pretend card page for development. The API sends the same signed webhook a
 * real payment provider would, so the order goes through exactly the same code.
 */
export default async function PayPage({ params, searchParams }: PageProps<"/pay/[reference]">) {
  const { reference } = await params;
  const sp = await searchParams;
  const payment = await api<FakePayView>(`/api/payments/fakepay/${encodeURIComponent(reference)}`, { auth: false });

  if (!payment.ok) {
    return <Notice kind="error">{payment.status === 404 ? "Este pago no existe." : payment.message}</Notice>;
  }
  const p = payment.data;

  return (
    <div className="mx-auto max-w-md">
      <div className="card p-6">
        <p className="text-xs font-semibold uppercase tracking-widest text-stone-400">FakePay · pago de prueba</p>
        <h1 className="mt-2 text-2xl font-bold">{money(p.amount)}</h1>
        <p className="text-sm text-stone-500">Pedido {p.orderNumber} en Tiendaza</p>

        <div className="mt-4 space-y-3">
          {sp.failed && <Notice kind="error">El pago no se completó. Puedes intentarlo otra vez.</Notice>}
          {sp.error && <Notice kind="error">No se pudo procesar el pago.</Notice>}
        </div>

        {p.status !== "Succeeded" ? (
          <form action={pay} className="mt-6 space-y-3">
            <input type="hidden" name="reference" value={p.reference} />
            <div className="rounded-lg border border-dashed border-stone-300 p-3 text-sm text-stone-500">
              Tarjeta de prueba: no se cobra nada.
            </div>
            <SubmitButton className="btn-primary w-full" name="outcome" value="succeeded" pending="Pagando…">
              Pagar {money(p.amount)}
            </SubmitButton>
            <SubmitButton className="btn-secondary w-full" name="outcome" value="failed">Simular un pago rechazado</SubmitButton>
          </form>
        ) : (
          <div className="mt-6 space-y-3">
            <Notice kind="success">Este pago ya está completado.</Notice>
            <Link href="/orders" className="btn-primary w-full">Ver mi pedido</Link>
          </div>
        )}
      </div>
      <p className="mt-4 text-center text-xs text-stone-500">
        Si no pagas en 30 minutos, el pedido se cancela y el stock vuelve a la tienda.
      </p>
    </div>
  );
}
