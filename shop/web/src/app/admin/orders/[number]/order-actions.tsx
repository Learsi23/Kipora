"use client";

import { useActionState, type ReactNode } from "react";
import {
  cancelOrder,
  deliverOrder,
  emailCustomer,
  refundOrder,
  shipOrder,
  type AdminState,
} from "@/app/actions/admin";
import { SubmitButton } from "@/components/submit-button";
import { Notice } from "@/components/ui";
import { money } from "@/lib/format";
import type { OrderStatus } from "@/lib/types";

interface Props {
  number: number;
  status: OrderStatus;
  refundable: number;
  refundKey: string;
}

/** Only the actions the order's state allows; the API enforces the same rules again. */
export function OrderActions({ number, status, refundable, refundKey }: Props) {
  return (
    <aside className="space-y-4">
      {status === "Paid" && (
        <Box title="Enviar" action={shipOrder} number={number}>
          <label className="label" htmlFor="trackingNumber">Número de seguimiento</label>
          <input id="trackingNumber" name="trackingNumber" required placeholder="PN123456789SE" className="input" />
          <SubmitButton className="btn-primary mt-3 w-full">Marcar como enviado</SubmitButton>
        </Box>
      )}

      {status === "Shipped" && (
        <Box title="Entregar" action={deliverOrder} number={number}>
          <p className="text-sm text-stone-600">Al marcarlo como entregado empieza el seguimiento automático: un correo y la petición de valoración.</p>
          <SubmitButton className="btn-primary mt-3 w-full">Marcar como entregado</SubmitButton>
        </Box>
      )}

      {refundable > 0 && (
        <Box title="Devolver dinero" action={refundOrder} number={number}>
          <input type="hidden" name="idempotencyKey" value={refundKey} />
          <label className="label" htmlFor="amount">Importe (vacío = todo, {money(refundable)})</label>
          <input id="amount" name="amount" inputMode="decimal" className="input" placeholder={String(refundable)} />
          <label className="label mt-3" htmlFor="reason">Motivo</label>
          <input id="reason" name="reason" required className="input" placeholder="Llegó roto" />
          <SubmitButton className="btn-primary mt-3 w-full">Devolver</SubmitButton>
        </Box>
      )}

      {(status === "Pending" || status === "Paid") && (
        <Box title="Cancelar" action={cancelOrder} number={number}>
          <p className="text-sm text-stone-600">El stock vuelve a la tienda y, si estaba pagado, se devuelve todo lo pagado.</p>
          <SubmitButton className="btn-danger mt-3 w-full">Cancelar pedido</SubmitButton>
        </Box>
      )}

      <Box title="Escribir al cliente" action={emailCustomer} number={number}>
        <label className="label" htmlFor="subject">Asunto</label>
        <input id="subject" name="subject" required maxLength={200} className="input" />
        <label className="label mt-3" htmlFor="body">Mensaje</label>
        <textarea id="body" name="body" required rows={4} maxLength={5000} className="input" />
        <SubmitButton className="btn-secondary mt-3 w-full">Enviar correo</SubmitButton>
      </Box>
    </aside>
  );
}

function Box({
  title,
  action,
  number,
  children,
}: {
  title: string;
  action: (state: AdminState, form: FormData) => Promise<AdminState>;
  number: number;
  children: ReactNode;
}) {
  const [state, formAction] = useActionState(action, {});
  return (
    <form action={formAction} className="card space-y-1 p-4">
      <h2 className="mb-2 font-semibold">{title}</h2>
      <input type="hidden" name="number" value={number} />
      {children}
      {state.error && <div className="pt-2"><Notice kind="error">{state.error}</Notice></div>}
      {state.done && <div className="pt-2"><Notice kind="success">{state.done}</Notice></div>}
    </form>
  );
}
