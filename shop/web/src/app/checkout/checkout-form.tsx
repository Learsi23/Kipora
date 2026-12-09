"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect } from "react";
import { checkout, type CheckoutState } from "@/app/actions/shop";
import { useCart } from "@/components/cart";
import { SubmitButton } from "@/components/submit-button";
import { Notice } from "@/components/ui";
import { money } from "@/lib/format";

export function CheckoutForm({ idempotencyKey, email }: { idempotencyKey: string; email: string }) {
  const { lines, subtotal, clear } = useCart();
  const router = useRouter();
  const [state, action] = useActionState<CheckoutState, FormData>(checkout, {});

  useEffect(() => {
    if (state.paymentPath) {
      clear();
      router.push(state.paymentPath);
    }
  }, [state.paymentPath, clear, router]);

  if (lines.length === 0 && !state.paymentPath) {
    return (
      <div className="py-16 text-center">
        <h1 className="text-2xl font-bold">No hay nada que pagar</h1>
        <Link href="/products" className="btn-primary mt-6">Ver el catálogo</Link>
      </div>
    );
  }

  const field = (name: string) => state.fieldErrors?.[Object.keys(state.fieldErrors ?? {}).find((k) => k.toLowerCase() === name.toLowerCase()) ?? ""]?.join(" ");

  return (
    <form action={action} className="grid gap-8 lg:grid-cols-[1fr_20rem]">
      <section className="space-y-4">
        <h1 className="text-2xl font-bold">Caja</h1>
        {state.error && <Notice kind="error">{state.error}</Notice>}
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <input type="hidden" name="lines" value={JSON.stringify(lines.map((l) => ({ productId: l.productId, quantity: l.quantity })))} />

        <div className="card grid gap-4 p-5 sm:grid-cols-2">
          <Field name="email" label="Email" type="email" defaultValue={email} error={field("email")} autoComplete="email" wide />
          <Field name="name" label="Nombre y apellidos" error={field("name")} autoComplete="name" wide />
          <Field name="line1" label="Dirección" error={field("line1")} autoComplete="street-address" wide />
          <Field name="postalCode" label="Código postal" error={field("postalCode")} autoComplete="postal-code" />
          <Field name="city" label="Ciudad" error={field("city")} autoComplete="address-level2" />
        </div>
        <p className="text-sm text-stone-500">
          Con el número de pedido y este email podrás consultar tu pedido y hablar con el asistente.
        </p>
      </section>

      <aside className="card h-fit space-y-2 p-5 text-sm">
        <h2 className="mb-2 font-semibold">Tu pedido</h2>
        {lines.map((l) => (
          <div key={l.productId} className="flex justify-between gap-2">
            <span>{l.quantity} × {l.name}</span>
            <span className="shrink-0">{money(l.price * l.quantity)}</span>
          </div>
        ))}
        <div className="flex justify-between border-t border-stone-200 pt-2 font-semibold">
          <span>Subtotal</span><span>{money(subtotal)}</span>
        </div>
        <p className="text-xs text-stone-500">El envío y el total definitivo los calcula la tienda.</p>
        <SubmitButton className="btn-primary mt-2 w-full" pending="Reservando…">Confirmar y pagar</SubmitButton>
      </aside>
    </form>
  );
}

function Field(props: { name: string; label: string; type?: string; defaultValue?: string; error?: string; autoComplete?: string; wide?: boolean }) {
  return (
    <div className={props.wide ? "sm:col-span-2" : ""}>
      <label className="label" htmlFor={props.name}>{props.label}</label>
      <input
        id={props.name}
        name={props.name}
        type={props.type ?? "text"}
        defaultValue={props.defaultValue}
        autoComplete={props.autoComplete}
        required
        className="input"
        aria-invalid={props.error ? true : undefined}
      />
      {props.error && <p className="mt-1 text-xs text-red-700">{props.error}</p>}
    </div>
  );
}
