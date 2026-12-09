"use client";

import { useActionState, useState } from "react";
import { submitReview, type ReviewState } from "@/app/actions/shop";
import { SubmitButton } from "@/components/submit-button";
import { Notice } from "@/components/ui";

export function ReviewForm({ orderNumber, token }: { orderNumber: string; token: string }) {
  const [state, action] = useActionState<ReviewState, FormData>(submitReview, {});
  const [rating, setRating] = useState(0);

  if (!token) return <div className="mt-6"><Notice kind="error">Falta el código del enlace. Ábrelo desde el correo.</Notice></div>;
  if (state.done) return <div className="mt-6"><Notice kind="success">¡Gracias por tu valoración!</Notice></div>;

  return (
    <form action={action} className="card mt-6 space-y-4 p-5">
      {state.error && <Notice kind="error">{state.error}</Notice>}
      <input type="hidden" name="orderNumber" value={orderNumber} />
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="rating" value={rating} />
      <fieldset>
        <legend className="label">Puntuación</legend>
        <div className="flex gap-1">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              type="button"
              key={n}
              onClick={() => setRating(n)}
              aria-label={`${n} estrellas`}
              aria-pressed={rating === n}
              className={`text-3xl ${n <= rating ? "text-amber-500" : "text-stone-300"} hover:text-amber-400`}
            >
              ★
            </button>
          ))}
        </div>
      </fieldset>
      <div>
        <label className="label" htmlFor="comment">Comentario (opcional)</label>
        <textarea id="comment" name="comment" rows={4} maxLength={2000} className="input" />
      </div>
      <SubmitButton pending="Enviando…">Enviar valoración</SubmitButton>
    </form>
  );
}
