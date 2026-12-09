"use client";

import { useActionState, type ReactNode } from "react";
import type { FormState } from "@/app/actions/auth";
import { SubmitButton } from "./submit-button";
import { Notice } from "./ui";

/** A small form card for the account pages: shows the action's error or success message. */
export function AuthForm({
  action,
  submit,
  children,
  footer,
  hideWhenDone = true,
}: {
  action: (state: FormState, form: FormData) => Promise<FormState>;
  submit: string;
  children: ReactNode;
  footer?: ReactNode;
  hideWhenDone?: boolean;
}) {
  const [state, formAction] = useActionState(action, {});
  return (
    <div className="space-y-4">
      {state.error && <Notice kind="error">{state.error}</Notice>}
      {state.done && <Notice kind="success">{state.done}</Notice>}
      {!(state.done && hideWhenDone) && (
        <form action={formAction} className="card space-y-4 p-5">
          {children}
          <SubmitButton className="btn-primary w-full">{submit}</SubmitButton>
        </form>
      )}
      {footer}
    </div>
  );
}

export function Input(props: { name: string; label: string; type?: string; autoComplete?: string; minLength?: number; defaultValue?: string }) {
  return (
    <div>
      <label className="label" htmlFor={props.name}>{props.label}</label>
      <input
        id={props.name}
        name={props.name}
        type={props.type ?? "text"}
        autoComplete={props.autoComplete}
        minLength={props.minLength}
        defaultValue={props.defaultValue}
        required
        className="input"
      />
    </div>
  );
}
