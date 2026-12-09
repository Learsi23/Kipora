"use client";

import { useFormStatus } from "react-dom";
import type { ReactNode } from "react";

/** Disabled while its form is being sent, so nobody presses twice. */
export function SubmitButton({
  children,
  pending,
  className = "btn-primary",
  name,
  value,
}: {
  children: ReactNode;
  pending?: ReactNode;
  className?: string;
  name?: string;
  value?: string;
}) {
  const status = useFormStatus();
  return (
    <button type="submit" className={className} disabled={status.pending} name={name} value={value}>
      {status.pending ? (pending ?? "Un momento…") : children}
    </button>
  );
}
