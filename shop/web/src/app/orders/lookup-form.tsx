"use client";

import { useActionState } from "react";
import { lookupOrder, type LookupState } from "@/app/actions/shop";
import { SubmitButton } from "@/components/submit-button";
import { Notice, OrderDetails } from "@/components/ui";

export function LookupForm() {
  const [state, action] = useActionState<LookupState, FormData>(lookupOrder, {});
  return (
    <div className="space-y-4">
      <form action={action} className="card flex flex-wrap items-end gap-3 p-4">
        <div className="w-36">
          <label className="label" htmlFor="number">Nº de pedido</label>
          <input id="number" name="number" inputMode="numeric" required className="input" />
        </div>
        <div className="min-w-48 flex-1">
          <label className="label" htmlFor="lookup-email">Email</label>
          <input id="lookup-email" name="email" type="email" required className="input" />
        </div>
        <SubmitButton pending="Buscando…">Buscar</SubmitButton>
      </form>
      {state.error && <Notice kind="error">{state.error}</Notice>}
      {state.order && <OrderDetails order={state.order} />}
    </div>
  );
}
