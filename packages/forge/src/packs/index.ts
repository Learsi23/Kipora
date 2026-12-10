import type { Pack } from "../pack.ts";
import { learApi } from "./lear-api/index.ts";

/** The template packs Forge knows, by the name used in forge.json ("template"). */
export const PACKS: Record<string, Pack> = {
  [learApi.name]: learApi,
};
