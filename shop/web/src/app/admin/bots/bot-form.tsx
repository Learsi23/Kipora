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
  greeting: "Hi! How can I help?",
  instructions: "",
  canSearchProducts: true,
  canLookUpOrders: false,
  useKnowledge: true,
  canHandOff: true,
  allowedOrigins: "",
  isActive: true,
};

const ABILITIES: Array<[keyof BotFields, string, string]> = [
  ["canSearchProducts", "Search products", "Real prices and stock from the catalogue."],
  ["canLookUpOrders", "Look up orders", "With number and email: never gives data without both."],
  ["useKnowledge", "Answer from your documents", "The PDFs in Panel → Documents (shipping, returns…)."],
  ["canHandOff", "Hand over to a person", "Leaves the conversation in the AI inbox so someone answers by email."],
];

export function BotForm({ bot }: { bot: BotFields }) {
  const [state, action] = useActionState<AdminState, FormData>(saveBot, {});
  return (
    <form action={action} className="card space-y-4 p-5">
      {bot.id && <input type="hidden" name="id" value={bot.id} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm">
          <span className="font-medium">Name</span>
          <input name="name" defaultValue={bot.name} required maxLength={80} className="input mt-1" placeholder="Homely assistant" />
        </label>
        <label className="block text-sm">
          <span className="font-medium">Identifier (in the website code)</span>
          <input name="slug" defaultValue={bot.slug} required pattern="[a-z0-9][a-z0-9\-]{1,39}" className="input mt-1 font-mono" placeholder="shop" />
        </label>
      </div>

      <fieldset className="grid gap-4 sm:grid-cols-3">
        <label className="block text-sm">
          <span className="font-medium">Look</span>
          <select name="shape" defaultValue={bot.shape} className="input mt-1">
            <option value="Bubble">Bubble</option>
            <option value="Robot">Robot</option>
            <option value="Logo">Your logo</option>
          </select>
        </label>
        <label className="block text-sm">
          <span className="font-medium">Color</span>
          <input type="color" name="color" defaultValue={bot.color} className="mt-1 h-10 w-full rounded-md border border-stone-300" />
        </label>
        <label className="block text-sm">
          <span className="font-medium">Position</span>
          <select name="position" defaultValue={bot.position} className="input mt-1">
            <option value="right">Bottom right</option>
            <option value="left">Bottom left</option>
          </select>
        </label>
      </fieldset>

      <label className="block text-sm">
        <span className="font-medium">Greeting</span>
        <input name="greeting" defaultValue={bot.greeting} maxLength={300} className="input mt-1" />
      </label>

      <label className="block text-sm">
        <span className="font-medium">Instructions (how it talks and what it must know)</span>
        <textarea
          name="instructions"
          defaultValue={bot.instructions}
          maxLength={4000}
          rows={5}
          className="input mt-1"
          placeholder="Be friendly and informal. If they ask about international shipping, say we only ship within Sweden."
        />
        <span className="text-xs text-stone-500">Only the team sees them. They never reach the visitor's browser.</span>
      </label>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">What it can do</legend>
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
        <span className="font-medium">Other websites where it can be placed (one per line)</span>
        <textarea
          name="allowedOrigins"
          defaultValue={bot.allowedOrigins}
          maxLength={1000}
          rows={2}
          className="input mt-1 font-mono"
          placeholder="https://my-blog.com"
        />
        <span className="text-xs text-stone-500">This shop always can. Any other website has to be on the list.</span>
      </label>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="isActive" defaultChecked={bot.isActive} /> Activo
      </label>

      {state.error && <Notice kind="error">{state.error}</Notice>}
      {state.done && <Notice kind="success">{state.done}</Notice>}
      <SubmitButton>{bot.id ? "Save changes" : "Create bot"}</SubmitButton>
    </form>
  );
}

export function LogoForm({ id }: { id: string }) {
  const [state, action] = useActionState<AdminState, FormData>(uploadLogo, {});
  return (
    <form action={action} className="card space-y-3 p-5">
      <input type="hidden" name="id" value={id} />
      <p className="text-sm font-medium">Logo (for the "Your logo" look)</p>
      <input type="file" name="file" accept="image/png,image/jpeg,image/webp" className="text-sm" />
      <p className="text-xs text-stone-500">PNG, JPEG or WebP, up to 200 KB. Square looks best.</p>
      {state.error && <Notice kind="error">{state.error}</Notice>}
      {state.done && <Notice kind="success">{state.done}</Notice>}
      <SubmitButton pending="Uploading…">Upload logo</SubmitButton>
    </form>
  );
}
