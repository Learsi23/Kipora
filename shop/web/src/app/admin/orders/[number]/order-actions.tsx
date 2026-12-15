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
        <Box title="Ship" action={shipOrder} number={number}>
          <label className="label" htmlFor="trackingNumber">Tracking number</label>
          <input id="trackingNumber" name="trackingNumber" required placeholder="PN123456789SE" className="input" />
          <SubmitButton className="btn-primary mt-3 w-full">Mark as shipped</SubmitButton>
        </Box>
      )}

      {status === "Shipped" && (
        <Box title="Deliver" action={deliverOrder} number={number}>
          <p className="text-sm text-stone-600">Marking it as delivered starts the automatic follow-up: an email and the request for a rating.</p>
          <SubmitButton className="btn-primary mt-3 w-full">Mark as delivered</SubmitButton>
        </Box>
      )}

      {refundable > 0 && (
        <Box title="Refund money" action={refundOrder} number={number}>
          <input type="hidden" name="idempotencyKey" value={refundKey} />
          <label className="label" htmlFor="amount">Amount (empty = everything, {money(refundable)})</label>
          <input id="amount" name="amount" inputMode="decimal" className="input" placeholder={String(refundable)} />
          <label className="label mt-3" htmlFor="reason">Reason</label>
          <input id="reason" name="reason" required className="input" placeholder="Arrived broken" />
          <SubmitButton className="btn-primary mt-3 w-full">Refund</SubmitButton>
        </Box>
      )}

      {(status === "Pending" || status === "Paid") && (
        <Box title="Cancel" action={cancelOrder} number={number}>
          <p className="text-sm text-stone-600">The stock goes back to the shop and, if it was paid, everything paid is refunded.</p>
          <SubmitButton className="btn-danger mt-3 w-full">Cancel order</SubmitButton>
        </Box>
      )}

      <Box title="Write to the customer" action={emailCustomer} number={number}>
        <label className="label" htmlFor="subject">Subject</label>
        <input id="subject" name="subject" required maxLength={200} className="input" />
        <label className="label mt-3" htmlFor="body">Message</label>
        <textarea id="body" name="body" required rows={4} maxLength={5000} className="input" />
        <SubmitButton className="btn-secondary mt-3 w-full">Send email</SubmitButton>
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
