import { z } from "zod";
import type { ToolSpec } from "@kipora/models";

/**
 * Qué tipo de efecto tiene una herramienta. Decide qué hace Kipora si el proceso
 * se cae justo mientras la herramienta se ejecutaba:
 *  - "read":       solo lee (consultar un pedido). Se puede repetir sin miedo.
 *  - "idempotent": cambia algo, pero repetirla con la misma clave no duplica (crear factura con id único).
 *  - "unsafe":     repetirla puede causar daño (enviar un email, cobrar). Kipora se detiene y espera a un humano.
 */
export type Effect = "read" | "idempotent" | "unsafe";

export interface ToolContext {
  runId: string;
  /** Identificador estable del paso, por ejemplo "tool:2:0" (paso 2, primera tool). */
  stepKey: string;
  /** Igual en cada reintento del mismo paso: pásalo a la API externa para que no duplique. */
  idempotencyKey: string;
}

export interface ToolPolicy<I> {
  /** Máximo de veces que se puede usar en una misma ejecución. */
  maxPerRun?: number;
  /** Regla sobre los argumentos. Devuelve true para permitir, o un texto con el motivo del bloqueo. */
  args?: (args: I) => true | string;
}

export interface Tool<I = any, O = unknown> {
  name: string;
  description: string;
  input: z.ZodType<I>;
  effect: Effect;
  policy?: ToolPolicy<I>;
  run: (args: I, ctx: ToolContext) => O | Promise<O>;
}

const NAME = /^[a-zA-Z0-9_-]{1,64}$/;

/** Define una herramienta. El tipo de `args` sale automáticamente del esquema Zod. */
export function tool<S extends z.ZodType, O>(def: {
  name: string;
  description: string;
  input: S;
  effect: Effect;
  policy?: ToolPolicy<z.infer<S>>;
  run: (args: z.infer<S>, ctx: ToolContext) => O | Promise<O>;
}): Tool<z.infer<S>, O> {
  if (!NAME.test(def.name)) {
    throw new Error(`Nombre de tool no válido "${def.name}": usa letras, números, _ o - (máx. 64)`);
  }
  return def as unknown as Tool<z.infer<S>, O>;
}

/** Convierte la tool al formato que entienden los modelos (esquema JSON de los argumentos). */
export function toToolSpec(t: Tool): ToolSpec {
  const { $schema: _ignored, ...parameters } = z.toJSONSchema(t.input) as Record<string, unknown>;
  return { name: t.name, description: t.description, parameters };
}
