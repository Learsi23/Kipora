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
    return <Notice kind="error">{payment.status === 404 ? "This payment does not exist." : payment.message}</Notice>;
  }
  const p = payment.data;

  return (
    <div className="mx-auto max-w-md">
      <div className="card p-6">
        <p className="text-xs font-semibold uppercase tracking-widest text-stone-400">FakePay · test payment</p>
        <h1 className="mt-2 text-2xl font-bold">{money(p.amount)}</h1>
        <p className="text-sm text-stone-500">Order {p.orderNumber} at Homely</p>

        <div className="mt-4 space-y-3">
          {sp.failed && <Notice kind="error">The payment was not completed. You can try again.</Notice>}
          {sp.error && <Notice kind="error">The payment could not be processed.</Notice>}
        </div>

        {p.status !== "Succeeded" ? (
          <form action={pay} className="mt-6 space-y-3">
            <input type="hidden" name="reference" value={p.reference} />
            <div className="rounded-lg border border-dashed border-stone-300 p-3 text-sm text-stone-500">
              Test card: nothing is charged.
            </div>
            <SubmitButton className="btn-primary w-full" name="outcome" value="succeeded" pending="Paying…">
              Pay {money(p.amount)}
            </SubmitButton>
            <SubmitButton className="btn-secondary w-full" name="outcome" value="failed">Simulate a declined payment</SubmitButton>
          </form>
        ) : (
          <div className="mt-6 space-y-3">
            <Notice kind="success">This payment is already completed.</Notice>
            <Link href="/orders" className="btn-primary w-full">See my order</Link>
          </div>
        )}
      </div>
      <p className="mt-4 text-center text-xs text-stone-500">
        If you do not pay within 30 minutes, the order is cancelled and the stock goes back to the shop.
      </p>
    </div>
  );
}
