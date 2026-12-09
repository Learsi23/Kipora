import type { Metadata } from "next";
import { lastOrder } from "@/app/actions/shop";
import { Notice, OrderDetails } from "@/components/ui";
import { LookupForm } from "./lookup-form";

export const metadata: Metadata = { title: "Mi pedido" };

export default async function OrdersPage({ searchParams }: PageProps<"/orders">) {
  const { paid } = await searchParams;
  const last = await lastOrder();

  return (
    <div className="mx-auto max-w-2xl space-y-8">
      {paid && last?.order && (
        <Notice kind="success">¡Gracias! Hemos recibido el pago del pedido {last.order.number}. Te avisaremos cuando salga.</Notice>
      )}
      {last?.order && (
        <section>
          <h1 className="mb-4 text-2xl font-bold">Tu último pedido</h1>
          <OrderDetails order={last.order} />
        </section>
      )}
      <section>
        <h2 className="mb-2 text-xl font-semibold">Consultar un pedido</h2>
        <p className="mb-4 text-sm text-stone-500">Escribe el número de pedido y el email que usaste al comprar.</p>
        <LookupForm />
      </section>
    </div>
  );
}
