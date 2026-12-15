import type { Metadata } from "next";
import { lastOrder } from "@/app/actions/shop";
import { Notice, OrderDetails } from "@/components/ui";
import { LookupForm } from "./lookup-form";

export const metadata: Metadata = { title: "My order" };

export default async function OrdersPage({ searchParams }: PageProps<"/orders">) {
  const { paid } = await searchParams;
  const last = await lastOrder();

  return (
    <div className="mx-auto max-w-2xl space-y-8">
      {paid && last?.order && (
        <Notice kind="success">Thank you! We have received the payment for order {last.order.number}. We will let you know when it ships.</Notice>
      )}
      {last?.order && (
        <section>
          <h1 className="mb-4 text-2xl font-bold">Your last order</h1>
          <OrderDetails order={last.order} />
        </section>
      )}
      <section>
        <h2 className="mb-2 text-xl font-semibold">Look up an order</h2>
        <p className="mb-4 text-sm text-stone-500">Write the order number and the email you used to buy.</p>
        <LookupForm />
      </section>
    </div>
  );
}
