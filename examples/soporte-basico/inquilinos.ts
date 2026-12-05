/**
 * Empresas clientes ("tenants") de la API del ejemplo, leídas de un fichero JSON (KIPORA_TENANTS_FILE).
 *
 *   {
 *     "acme": { "maxUsdPerDay": 5, "maxRunsPerDay": 500, "keys": { "GEMINI_API_KEY": "..." } },
 *     "beta": { "maxRunsPerDay": 100 }
 *   }
 *
 *  - maxUsdPerDay / maxRunsPerDay: límites diarios (día UTC). Al pasarse, la API responde 429.
 *  - keys: las claves de los proveedores de ESA empresa (mismos nombres que en .env). Sin "keys", usa las de .env.
 *
 * El fichero lleva claves: no lo subas a Git (está en .gitignore). Un tenant que no está en el fichero puede usar
 * la API sin límites y con las claves de .env; con KIPORA_TENANTS_REQUIRED=1, cada run debe decir su tenant.
 */
import { readFileSync } from "node:fs";
import type { TenantConfig } from "@kipora/core";
import { openaiCompatible, providersFromEnv } from "@kipora/models";
import { ollamaUrl } from "./modelos.ts";

interface Inquilino {
  maxUsdPerDay?: number;
  maxRunsPerDay?: number;
  keys?: Record<string, string>;
}

export function configurarInquilinos(env = process.env): { tenants?: TenantConfig; nombres: string[] } {
  const required = env.KIPORA_TENANTS_REQUIRED === "1";
  if (!env.KIPORA_TENANTS_FILE) return { tenants: required ? { required } : undefined, nombres: [] };

  const datos = JSON.parse(readFileSync(env.KIPORA_TENANTS_FILE, "utf8")) as Record<string, Inquilino>;
  for (const [id, t] of Object.entries(datos)) {
    for (const campo of ["maxUsdPerDay", "maxRunsPerDay"] as const) {
      const v = t[campo];
      if (v !== undefined && !(typeof v === "number" && v >= 0)) throw new Error(`${env.KIPORA_TENANTS_FILE}: "${id}.${campo}" debe ser un número >= 0`);
    }
  }
  return {
    nombres: Object.keys(datos),
    tenants: {
      required,
      quota: (id) => {
        const t = datos[id];
        return t && (t.maxUsdPerDay !== undefined || t.maxRunsPerDay !== undefined)
          ? { maxUsdPerDay: t.maxUsdPerDay, maxRunsPerDay: t.maxRunsPerDay }
          : undefined;
      },
      // Con claves propias: el modelo local más SUS proveedores. Nunca se mezclan con las claves de .env.
      providers: (id) => {
        const keys = datos[id]?.keys;
        return keys ? [openaiCompatible({ id: "local", baseURL: ollamaUrl() }), ...providersFromEnv(keys, { local: [] })] : undefined;
      },
    },
  };
}
