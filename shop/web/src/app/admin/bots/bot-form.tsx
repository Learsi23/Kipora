"use client";

import { useActionState } from "react";
import { saveBot, uploadLogo } from "@/app/actions/assistants";
import type { AdminState } from "@/app/actions/admin";
import { SubmitButton } from "@/components/submit-button";
import { Notice } from "@/components/ui";

export interface BotFields {
  id?: string;
  slug: string;
  name: string;
  shape: "Bubble" | "Robot" | "Logo";
  color: string;
  position: "right" | "left";
  greeting: string;
  instructions: string;
  canSearchProducts: boolean;
  canLookUpOrders: boolean;
  useKnowledge: boolean;
  canHandOff: boolean;
  allowedOrigins: string;
  isActive: boolean;
}

export const NEW_BOT: BotFields = {
  slug: "",
  name: "",
  shape: "Bubble",
  color: "#7c3aed",
  position: "right",
  greeting: "¡Hola! ¿En qué te ayudo?",
  instructions: "",
  canSearchProducts: true,
  canLookUpOrders: false,
  useKnowledge: true,
  canHandOff: true,
  allowedOrigins: "",
  isActive: true,
};

const ABILITIES: Array<[keyof BotFields, string, string]> = [
  ["canSearchProducts", "Buscar productos", "Precios y stock reales del catálogo."],
  ["canLookUpOrders", "Consultar pedidos", "Con número y email: nunca da datos sin los dos."],
  ["useKnowledge", "Responder con tus documentos", "Los PDF de Panel → Documentos (envíos, devoluciones…)."],
  ["canHandOff", "Pasar a una persona", "Deja la conversación en la Bandeja IA para que alguien conteste por email."],
];

export function BotForm({ bot }: { bot: BotFields }) {
  const [state, action] = useActionState<AdminState, FormData>(saveBot, {});
  return (
    <form action={action} className="card space-y-4 p-5">
      {bot.id && <input type="hidden" name="id" value={bot.id} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm">
          <span className="font-medium">Nombre</span>
          <input name="name" defaultValue={bot.name} required maxLength={80} className="input mt-1" placeholder="Asistente de Tiendaza" />
        </label>
        <label className="block text-sm">
          <span className="font-medium">Identificador (en el código de la web)</span>
          <input name="slug" defaultValue={bot.slug} required pattern="[a-z0-9][a-z0-9\-]{1,39}" className="input mt-1 font-mono" placeholder="tienda" />
        </label>
      </div>

      <fieldset className="grid gap-4 sm:grid-cols-3">
        <label className="block text-sm">
          <span className="font-medium">Aspecto</span>
          <select name="shape" defaultValue={bot.shape} className="input mt-1">
            <option value="Bubble">Burbuja</option>
            <option value="Robot">Robot</option>
            <option value="Logo">Tu logo</option>
          </select>
        </label>
        <label className="block text-sm">
          <span className="font-medium">Color</span>
          <input type="color" name="color" defaultValue={bot.color} className="mt-1 h-10 w-full rounded-md border border-stone-300" />
        </label>
        <label className="block text-sm">
          <span className="font-medium">Posición</span>
          <select name="position" defaultValue={bot.position} className="input mt-1">
            <option value="right">Abajo a la derecha</option>
            <option value="left">Abajo a la izquierda</option>
          </select>
        </label>
      </fieldset>

      <label className="block text-sm">
        <span className="font-medium">Saludo</span>
        <input name="greeting" defaultValue={bot.greeting} maxLength={300} className="input mt-1" />
      </label>

      <label className="block text-sm">
        <span className="font-medium">Instrucciones (cómo habla y qué debe saber)</span>
        <textarea
          name="instructions"
          defaultValue={bot.instructions}
          maxLength={4000}
          rows={5}
          className="input mt-1"
          placeholder="Habla de tú, con un tono cercano. Si preguntan por envíos internacionales, di que solo enviamos a Suecia."
        />
        <span className="text-xs text-stone-500">Solo el equipo las ve. Nunca llegan al navegador del visitante.</span>
      </label>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Qué puede hacer</legend>
        {ABILITIES.map(([name, label, help]) => (
          <label key={name} className="flex items-start gap-2 text-sm">
            <input type="checkbox" name={name} defaultChecked={Boolean(bot[name])} className="mt-1" />
            <span>
              {label} <span className="text-stone-500">— {help}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <label className="block text-sm">
        <span className="font-medium">Otras webs donde se puede poner (una por línea)</span>
        <textarea
          name="allowedOrigins"
          defaultValue={bot.allowedOrigins}
          maxLength={1000}
          rows={2}
          className="input mt-1 font-mono"
          placeholder="https://mi-blog.com"
        />
        <span className="text-xs text-stone-500">Esta tienda siempre puede. Cualquier otra web tiene que estar en la lista.</span>
      </label>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="isActive" defaultChecked={bot.isActive} /> Activo
      </label>

      {state.error && <Notice kind="error">{state.error}</Notice>}
      {state.done && <Notice kind="success">{state.done}</Notice>}
      <SubmitButton>{bot.id ? "Guardar cambios" : "Crear bot"}</SubmitButton>
    </form>
  );
}

export function LogoForm({ id }: { id: string }) {
  const [state, action] = useActionState<AdminState, FormData>(uploadLogo, {});
  return (
    <form action={action} className="card space-y-3 p-5">
      <input type="hidden" name="id" value={id} />
      <p className="text-sm font-medium">Logo (para el aspecto “Tu logo”)</p>
      <input type="file" name="file" accept="image/png,image/jpeg,image/webp" className="text-sm" />
      <p className="text-xs text-stone-500">PNG, JPEG o WebP, hasta 200 KB. Cuadrado queda mejor.</p>
      {state.error && <Notice kind="error">{state.error}</Notice>}
      {state.done && <Notice kind="success">{state.done}</Notice>}
      <SubmitButton pending="Subiendo…">Subir logo</SubmitButton>
    </form>
  );
}
