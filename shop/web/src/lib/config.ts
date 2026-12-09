import "server-only";

/** Server-side settings, read from web/.env.local. None of them ever reaches the browser. */
export const config = {
  apiUrl: (process.env.TIENDAZA_API_URL ?? "http://localhost:5290").replace(/\/+$/, ""),
  tenant: process.env.TIENDAZA_TENANT ?? "default",
  kiporaUrl: (process.env.KIPORA_URL ?? "http://127.0.0.1:4340").replace(/\/+$/, ""),
  kiporaSupportKey: process.env.KIPORA_SUPPORT_KEY ?? "",
  /** The shop API key of this server (permission bots:read): it reads a bot's instructions, which never reach the browser. */
  shopWebKey: process.env.SHOP_WEB_KEY ?? "",
};
