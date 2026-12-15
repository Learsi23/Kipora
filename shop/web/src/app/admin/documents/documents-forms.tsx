"use client";

import { useActionState } from "react";
import { trySearch, uploadDocument, type SearchState } from "@/app/actions/assistants";
import type { AdminState } from "@/app/actions/admin";
import { SubmitButton } from "@/components/submit-button";
import { Notice } from "@/components/ui";

export function UploadForm() {
  const [state, action] = useActionState<AdminState, FormData>(uploadDocument, {});
  return (
    <form action={action} className="card space-y-3 p-5">
      <label className="block text-sm">
        <span className="font-medium">Title (optional)</span>
        <input name="title" maxLength={200} className="input mt-1" placeholder="Shipping and returns" />
      </label>
      <input type="file" name="file" accept="application/pdf" required className="text-sm" />
      <p className="text-xs text-stone-500">A PDF with text (not scanned), up to 10 MB.</p>
      {state.error && <Notice kind="error">{state.error}</Notice>}
      {state.done && <Notice kind="success">{state.done}</Notice>}
      <SubmitButton pending="Reading the PDF…">Upload</SubmitButton>
    </form>
  );
}

export function SearchForm() {
  const [state, action] = useActionState<SearchState, FormData>(trySearch, {});
  return (
    <div className="space-y-3">
      <form action={action} className="flex gap-2">
        <input name="q" maxLength={300} className="input" placeholder="How much is shipping?" defaultValue={state.query} />
        <SubmitButton pending="Searching…">Probar</SubmitButton>
      </form>
      {state.error && <Notice kind="error">{state.error}</Notice>}
      {state.hits?.length === 0 && <Notice>No chunk contains those words: the bot would say it does not know.</Notice>}
      {state.hits?.map((h, i) => (
        <div key={i} className="card p-3 text-sm">
          <p className="text-xs text-stone-500">
            {h.title} · page {h.page} · relevance {h.score.toFixed(2)}
          </p>
          <p className="mt-1 whitespace-pre-wrap">{h.text}</p>
        </div>
      ))}
    </div>
  );
}
