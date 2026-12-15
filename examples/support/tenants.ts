/**
 * Customer companies ("tenants") of the example API, read from a JSON file (KIPORA_TENANTS_FILE).
 *
 *   {
 *     "acme": { "maxUsdPerDay": 5, "maxRunsPerDay": 500, "keys": { "GEMINI_API_KEY": "..." } },
 *     "beta": { "maxRunsPerDay": 100 }
 *   }
 *
 *  - maxUsdPerDay / maxRunsPerDay: daily limits (UTC day). Past them, the API answers 429.
 *  - keys: THAT company's provider keys (same names as in .env). Without "keys", the ones in .env are used.
 *
 * The file holds keys: do not commit it (it is in .gitignore). A tenant that is not in the file may use
 * the API without limits and with the keys in .env; with KIPORA_TENANTS_REQUIRED=1, every run must name its tenant.
 */
import { readFileSync } from "node:fs";
import type { TenantConfig } from "@kipora/core";
import { openaiCompatible, providersFromEnv } from "@kipora/models";
import { ollamaUrl } from "./models.ts";

interface Tenant {
  maxUsdPerDay?: number;
  maxRunsPerDay?: number;
  keys?: Record<string, string>;
}

export function configureTenants(env = process.env): { tenants?: TenantConfig; names: string[] } {
  const required = env.KIPORA_TENANTS_REQUIRED === "1";
  if (!env.KIPORA_TENANTS_FILE) return { tenants: required ? { required } : undefined, names: [] };

  const data = JSON.parse(readFileSync(env.KIPORA_TENANTS_FILE, "utf8")) as Record<string, Tenant>;
  for (const [id, t] of Object.entries(data)) {
    for (const field of ["maxUsdPerDay", "maxRunsPerDay"] as const) {
      const v = t[field];
      if (v !== undefined && !(typeof v === "number" && v >= 0)) throw new Error(`${env.KIPORA_TENANTS_FILE}: "${id}.${field}" must be a number >= 0`);
    }
  }
  return {
    names: Object.keys(data),
    tenants: {
      required,
      quota: (id) => {
        const t = data[id];
        return t && (t.maxUsdPerDay !== undefined || t.maxRunsPerDay !== undefined)
          ? { maxUsdPerDay: t.maxUsdPerDay, maxRunsPerDay: t.maxRunsPerDay }
          : undefined;
      },
      // With their own keys: the local model plus THEIR providers. Never mixed with the keys in .env.
      providers: (id) => {
        const keys = data[id]?.keys;
        return keys ? [openaiCompatible({ id: "local", baseURL: ollamaUrl() }), ...providersFromEnv(keys, { local: [] })] : undefined;
      },
    },
  };
}
