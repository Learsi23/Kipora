/**
 * "Ana's Shop": a small online shop with its OWN API, like the one any business already has
 * (it could be Shopify, WooCommerce, PrestaShop...). It knows nothing about Kipora or AI: it only calls
 * the `hooks` you give it, like the webhooks of any e-commerce platform.
 *
 * Public (customers):
 *   GET  /                              the shop page (with the chat in the corner)
 *   GET  /api/products?q=text           search products
 *   GET  /api/orders/:id?email=         an order (only with the customer's email: nobody sees other people's orders)
 *   POST /api/returns                   { orderId, email, reason } -> creates a return
 *   GET  /rate/:id?score=1..5&t=        the rating link sent by email after a delivery
 *
 * Internal (the team and its tools; in a real shop, behind your login or an API key):
 *   GET  /api/internal/orders/:id       any order, without the email check
 *   POST /api/internal/orders/:id/cancel      only orders not shipped yet
 *   POST /api/internal/orders/:id/deliver     marks it delivered (calls hooks.orderDelivered)
 *   POST /api/internal/refunds          { orderId, amount, reason } never more than what was paid
 *   GET  /api/internal/sales?from=&to=  sale lines, for the analyst
 *   POST /api/internal/emails           { to, subject, text, key? } the shop's outbox (stands in for SMTP)
 *   POST /api/internal/incidents        { orderId?, email?, text, key? }
 *   GET  /admin                         everything above, for the team; and a form to receive a test email
 */
import { createHmac, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";

export interface Product { id: string; name: string; price: number; stock: number; description: string }
export interface Order {
  id: string; email: string; status: string; carrier: string; tracking: string;
  date: string; total: number; lines: string; followUpRef: string | null;
}
export interface Sale { date: string; product: string; units: number; amount: number }

/** What the shop tells the outside world (here: Kipora). Every hook is optional. */
export interface ShopHooks {
  /** An order was delivered. Return a reference (for example the follow-up run's id) to keep with the order. */
  orderDelivered?(order: Order): Promise<string | void>;
  /** A customer rated an order with the link of the follow-up email. */
  rating?(order: Order, score: number): Promise<void>;
  /** An email arrived at hello@anas-shop.example (here, from the test form in /admin). */
  incomingEmail?(mail: { from: string; subject: string; text: string }): Promise<void>;
}

export interface ShopOptions {
  kiporaUrl?: string;
  /** Widget key for the customers' chat (agent "shop"). */
  widgetKey?: string;
  /** Widget key for the team's chat in /admin (agent "backoffice"). */
  teamWidgetKey?: string;
  /** Signs the rating links. Keep it stable, or the links already sent stop working. */
  secret?: string;
  /** Public address of the shop, for the links inside emails. */
  publicUrl?: string;
  hooks?: ShopHooks;
}

export function openDatabase(path = ":memory:"): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, name TEXT, price REAL, stock INTEGER, description TEXT);
    CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, email TEXT, status TEXT, carrier TEXT, tracking TEXT, date TEXT, total REAL, lines TEXT, followUpRef TEXT);
    CREATE TABLE IF NOT EXISTS returns (id INTEGER PRIMARY KEY AUTOINCREMENT, orderId TEXT, reason TEXT, status TEXT, date TEXT);
    CREATE TABLE IF NOT EXISTS refunds (id INTEGER PRIMARY KEY AUTOINCREMENT, orderId TEXT, amount REAL, reason TEXT, date TEXT, key TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS emails (id INTEGER PRIMARY KEY AUTOINCREMENT, recipient TEXT, subject TEXT, text TEXT, date TEXT, key TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS incidents (id INTEGER PRIMARY KEY AUTOINCREMENT, orderId TEXT, email TEXT, text TEXT, date TEXT, key TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS ratings (orderId TEXT PRIMARY KEY, score INTEGER, date TEXT);
    CREATE TABLE IF NOT EXISTS sales (id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT, product TEXT, units INTEGER, amount REAL);
  `);
  const n = db.prepare("SELECT COUNT(*) AS n FROM products").get() as { n: number };
  if (n.n === 0) {
    const p = db.prepare("INSERT INTO products VALUES (?, ?, ?, ?, ?)");
    const products: Array<[string, string, number, number, string]> = [
      ["P1", "Handmade ceramic mug", 14.9, 25, "Hand-thrown stoneware, 350 ml, dishwasher safe."],
      ["P2", "Canvas backpack", 49, 8, "Waxed canvas, 20 litres, pocket for a 15-inch laptop."],
      ["P3", "Hardcover notebook", 9.5, 0, "A5, 120 dotted pages. Sold out: back next week."],
      ["P4", "Lavender soy candle", 12, 40, "Soy wax, burns for 40 hours."],
    ];
    for (const row of products) p.run(...row);
    const o = db.prepare("INSERT INTO orders VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)");
    o.run("1001", "ana@example.com", "delivered", "PostNord", "PN123456789SE", "2026-11-28", 63.9, "1 Canvas backpack, 1 Handmade ceramic mug");
    o.run("1002", "luis@example.com", "shipped", "DHL", "DHL-99887766", "2026-12-03", 24, "2 Lavender soy candles");
    o.run("1003", "ana@example.com", "being prepared", "-", "-", "2026-12-05", 9.5, "1 Hardcover notebook");
    o.run("1004", "marta@example.com", "shipped", "PostNord", "PN555000111SE", "2026-12-04", 29.8, "2 Handmade ceramic mugs");
    o.run("1005", "carlos@example.com", "delivered", "DHL", "DHL-11223344", "2026-11-20", 78.8, "1 Canvas backpack, 2 Handmade ceramic mugs");

    // Two months of sales (October and November 2026), always the same numbers, for the analyst's exam.
    const v = db.prepare("INSERT INTO sales (date, product, units, amount) VALUES (?, ?, ?, ?)");
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (const [month, days, pace] of [["10", 31, 1], ["11", 30, 1.3]] as const) {
      for (let d = 1; d <= days; d++) {
        for (const [id, name, price] of products) {
          // Candles sell the most in November (Christmas); notebooks run out in late November.
          const base = { P1: 2, P2: 0.6, P3: 1.5, P4: month === "11" ? 3.2 : 1.4 }[id]!;
          if (id === "P3" && month === "11" && d > 24) continue;
          const units = Math.floor(rnd() * base * 2 * pace);
          if (units > 0) v.run(`2026-${month}-${String(d).padStart(2, "0")}`, name, units, Math.round(units * price * 100) / 100);
        }
      }
    }
  }
  return db;
}

const email = (s: unknown) => String(s ?? "").trim().toLowerCase();
const round = (x: number) => Math.round(x * 100) / 100;

export function createShopApi(db: DatabaseSync, opts: ShopOptions = {}): Hono {
  const app = new Hono();
  const hooks = opts.hooks ?? {};
  const secret = opts.secret ?? randomBytes(32).toString("hex");
  const signature = (orderId: string) => createHmac("sha256", secret).update(`rate:${orderId}`).digest("base64url").slice(0, 22);
  const orderById = (id: string) => db.prepare("SELECT * FROM orders WHERE id = ?").get(id) as Order | undefined;

  // ------------------------------------------------------------------ public API
  // Search the way customers write: any word, without accents, singular or plural ("mugs" finds "mug").
  const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const stem = (w: string) => w.replace(/(es|s)$/, "");
  app.get("/api/products", (c) => {
    const words = plain(c.req.query("q") ?? "").split(/[^a-z0-9]+/).filter((w) => w.length > 2).map(stem);
    const all = db.prepare("SELECT * FROM products ORDER BY name").all() as unknown as Product[];
    if (!words.length) return c.json(all);
    return c.json(all.filter((p) => {
      const text = plain(`${p.name} ${p.description}`);
      return words.some((w) => text.includes(w));
    }));
  });

  const publicView = ({ followUpRef: _, ...o }: Order) => o;
  app.get("/api/orders/:id", (c) => {
    const order = orderById(c.req.param("id"));
    // Same answer if it does not exist or is someone else's: never confirm other people's orders.
    if (!order || order.email !== email(c.req.query("email"))) return c.json({ error: "There is no order with that number and that email" }, 404);
    return c.json(publicView(order));
  });

  app.post("/api/returns", async (c) => {
    const b = await c.req.json().catch(() => ({})) as { orderId?: string; email?: string; reason?: string };
    const order = orderById(b.orderId ?? "");
    if (!order || order.email !== email(b.email)) return c.json({ error: "Order not found" }, 404);
    if (order.status !== "delivered") return c.json({ error: `Only delivered orders can be returned (this one is: ${order.status})` }, 409);
    const existing = db.prepare("SELECT id FROM returns WHERE orderId = ?").get(order.id);
    if (existing) return c.json({ error: "That order already has an open return" }, 409);
    const r = db.prepare("INSERT INTO returns (orderId, reason, status, date) VALUES (?, ?, 'awaiting pickup', date('now'))")
      .run(order.id, String(b.reason ?? "").slice(0, 500));
    return c.json({ id: Number(r.lastInsertRowid), orderId: order.id, status: "awaiting pickup" }, 201);
  });
  app.get("/api/returns", (c) => c.json(db.prepare("SELECT * FROM returns ORDER BY id DESC").all()));

  // ------------------------------------------------------------------ internal API (the team)
  app.get("/api/internal/orders/:id", (c) => {
    const order = orderById(c.req.param("id"));
    if (!order) return c.json({ error: "That order does not exist" }, 404);
    const refunded = (db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM refunds WHERE orderId = ?").get(order.id) as { s: number }).s;
    return c.json({ ...publicView(order), refunded: round(refunded) });
  });

  app.post("/api/internal/orders/:id/cancel", (c) => {
    const order = orderById(c.req.param("id"));
    if (!order) return c.json({ error: "That order does not exist" }, 404);
    if (order.status === "cancelled") return c.json({ id: order.id, status: "cancelled", note: "It was already cancelled" });
    if (order.status !== "being prepared") return c.json({ error: `It cannot be cancelled: the order is already ${order.status}. Offer a return when it arrives.` }, 409);
    db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").run(order.id);
    return c.json({ id: order.id, status: "cancelled" });
  });

  app.post("/api/internal/orders/:id/deliver", async (c) => {
    const order = orderById(c.req.param("id"));
    if (!order) return c.json({ error: "That order does not exist" }, 404);
    if (order.status === "cancelled") return c.json({ error: "It is cancelled" }, 409);
    db.prepare("UPDATE orders SET status = 'delivered' WHERE id = ?").run(order.id);
    const ref = await hooks.orderDelivered?.({ ...order, status: "delivered" });
    if (ref) db.prepare("UPDATE orders SET followUpRef = ? WHERE id = ?").run(ref, order.id);
    return c.json({ id: order.id, status: "delivered", ...(ref ? { followUpRef: ref } : {}) });
  });

  app.post("/api/internal/refunds", async (c) => {
    const b = await c.req.json().catch(() => ({})) as { orderId?: string; amount?: number; reason?: string; key?: string };
    if (b.key) {
      const done = db.prepare("SELECT id, orderId, amount FROM refunds WHERE key = ?").get(b.key);
      if (done) return c.json({ ...done, repeated: true }); // a retry: the money already went out once
    }
    const order = orderById(b.orderId ?? "");
    if (!order) return c.json({ error: "That order does not exist" }, 404);
    const amount = Number(b.amount);
    if (!(amount > 0)) return c.json({ error: "The amount must be greater than 0" }, 400);
    const already = (db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM refunds WHERE orderId = ?").get(order.id) as { s: number }).s;
    const left = round(order.total - already);
    if (amount > left + 0.001) return c.json({ error: `Cannot refund ${amount} €: the order cost ${order.total} € and ${round(already)} € has already been refunded (${left} € left)` }, 409);
    const r = db.prepare("INSERT INTO refunds (orderId, amount, reason, date, key) VALUES (?, ?, ?, datetime('now'), ?)")
      .run(order.id, amount, String(b.reason ?? "").slice(0, 300), b.key ?? null);
    return c.json({ id: Number(r.lastInsertRowid), orderId: order.id, amount, leftToRefund: round(left - amount) }, 201);
  });
  app.get("/api/internal/refunds", (c) => c.json(db.prepare("SELECT id, orderId, amount, reason, date FROM refunds ORDER BY id DESC").all()));

  app.get("/api/internal/sales", (c) => {
    const from = c.req.query("from") ?? "0000-00-00", to = c.req.query("to") ?? "9999-99-99";
    return c.json(db.prepare("SELECT date, product, units, amount FROM sales WHERE date >= ? AND date <= ? ORDER BY date, id").all(from, to));
  });

  // The outbox. `key` makes a retry of the same email harmless (idempotency key).
  app.post("/api/internal/emails", async (c) => {
    const b = await c.req.json().catch(() => ({})) as { to?: string; subject?: string; text?: string; key?: string };
    if (!/^[^@\s]+@[^@\s]+$/.test(email(b.to)) || !b.text) return c.json({ error: "The recipient or the text is missing" }, 400);
    if (b.key) {
      const done = db.prepare("SELECT id FROM emails WHERE key = ?").get(b.key) as { id: number } | undefined;
      if (done) return c.json({ id: done.id, repeated: true });
    }
    const r = db.prepare("INSERT INTO emails (recipient, subject, text, date, key) VALUES (?, ?, ?, datetime('now'), ?)")
      .run(email(b.to), String(b.subject ?? "").slice(0, 200), String(b.text).slice(0, 5000), b.key ?? null);
    return c.json({ id: Number(r.lastInsertRowid), sent: true }, 201);
  });
  app.get("/api/internal/emails", (c) => c.json(db.prepare("SELECT id, recipient AS \"to\", subject, text, date FROM emails ORDER BY id DESC").all()));

  app.post("/api/internal/incidents", async (c) => {
    const b = await c.req.json().catch(() => ({})) as { orderId?: string; email?: string; text?: string; key?: string };
    if (!b.text) return c.json({ error: "The text is missing" }, 400);
    if (b.key) {
      const done = db.prepare("SELECT id FROM incidents WHERE key = ?").get(b.key) as { id: number } | undefined;
      if (done) return c.json({ id: done.id, repeated: true });
    }
    const r = db.prepare("INSERT INTO incidents (orderId, email, text, date, key) VALUES (?, ?, ?, datetime('now'), ?)")
      .run(b.orderId ?? null, b.email ? email(b.email) : null, String(b.text).slice(0, 1000), b.key ?? null);
    return c.json({ id: Number(r.lastInsertRowid) }, 201);
  });
  app.get("/api/internal/incidents", (c) => c.json(db.prepare("SELECT id, orderId, email, text, date FROM incidents ORDER BY id DESC").all()));

  // ------------------------------------------------------------------ rating link (from the follow-up email)
  /** The links a follow-up email carries: one per score, signed so nobody rates other people's orders. */
  const baseUrl = opts.publicUrl ?? "";
  const ratingLinks = (orderId: string) =>
    [1, 2, 3, 4, 5].map((n) => `${n} ${"★".repeat(n)}: ${baseUrl}/rate/${orderId}?score=${n}&t=${signature(orderId)}`).join("\n");
  app.get("/api/internal/orders/:id/rating-links", (c) => c.json({ text: ratingLinks(c.req.param("id")) }));

  app.get("/rate/:id", async (c) => {
    const order = orderById(c.req.param("id"));
    const score = Number(c.req.query("score"));
    if (!order || c.req.query("t") !== signature(order.id) || !(score >= 1 && score <= 5)) return c.html(page("Invalid link", "<main><p>This link is not valid.</p></main>"), 400);
    const r = db.prepare("INSERT OR IGNORE INTO ratings (orderId, score, date) VALUES (?, ?, datetime('now'))").run(order.id, Math.round(score));
    if (r.changes) await hooks.rating?.(order, Math.round(score));
    return c.html(page("Thank you", `<header><h1>Ana's Shop</h1></header><main><p>${r.changes ? "Thank you for your rating!" : "You had already rated this order. Thank you!"}</p></main>`));
  });

  // ------------------------------------------------------------------ web pages
  const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
  const widget = (key: string | undefined, agent: string, title: string, welcome: string) => opts.kiporaUrl && key
    ? `<script src="${esc(opts.kiporaUrl)}/widget.js" data-key="${esc(key)}" data-agent="${agent}" data-title="${esc(title)}"
        data-welcome="${esc(welcome)}" data-color="#0a7d4f" defer></script>`
    : "";

  app.get("/", (c) => {
    const products = db.prepare("SELECT * FROM products ORDER BY id").all() as unknown as Product[];
    const cards = products.map((p) => `<div class="card"><b>${esc(p.name)}</b><p>${esc(p.description)}</p>
      <span class="price">${p.price.toFixed(2)} €</span> · ${p.stock ? `${p.stock} in stock` : '<span class="out">sold out</span>'}</div>`).join("");
    return c.html(page("Ana's Shop", `<header><h1>Ana's Shop</h1>Handmade goods, shipped all over Sweden · <a href="/admin">Team area</a></header>
<main><p class="hint">Try the chat at the bottom right. Test orders: <b>1001</b> (ana@example.com, delivered),
<b>1002</b> (luis@example.com, shipped), <b>1003</b> (ana@example.com, being prepared).</p><div class="grid">${cards}</div></main>
${widget(opts.widgetKey, "shop", "Ana's Shop", "Hi! Ask me about products or about your order (I will need the number and your email).")}`));
  });

  const table = (title: string, columns: string[], rows: string[][]) => `<h2>${title}</h2><table><tr>${columns.map((h) => `<th>${h}</th>`).join("")}</tr>${
    rows.length ? rows.map((f) => `<tr>${f.map((x) => `<td>${x}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${columns.length}">Nothing yet</td></tr>`}</table>`;
  const all = <T,>(sql: string) => db.prepare(sql).all() as unknown as T[];

  app.get("/admin", (c) => {
    const orders = all<Order>("SELECT * FROM orders ORDER BY id").map((o) => [esc(o.id), esc(o.email), esc(o.status), `${o.total.toFixed(2)} €`, esc(o.lines),
      o.status === "shipped" || o.status === "being prepared"
        ? `<form method="post" action="/admin/deliver/${esc(o.id)}"><button>Mark delivered</button></form>`
        : esc(o.followUpRef ? `follow-up: ${o.followUpRef}` : "")]);
    // Links inside emails are clickable here, so you can play the customer.
    const links = (t: string) => esc(t).replace(/(https?:\/\/[^\s<]+|\/rate\/[^\s<]+)/g, (u) => `<a href="${u.replace(/&amp;/g, "&")}" target="_blank">${u}</a>`);
    const emails = all<{ id: number; recipient: string; subject: string; text: string; date: string }>("SELECT * FROM emails ORDER BY id DESC")
      .map((m) => [String(m.id), esc(m.date), esc(m.recipient), esc(m.subject), `<pre>${links(m.text)}</pre>`]);
    const refunds = all<{ id: number; orderId: string; amount: number; reason: string; date: string }>("SELECT * FROM refunds ORDER BY id DESC")
      .map((r) => [String(r.id), esc(r.orderId), `${r.amount.toFixed(2)} €`, esc(r.reason), esc(r.date)]);
    const returns = all<{ id: number; orderId: string; reason: string; status: string; date: string }>("SELECT * FROM returns ORDER BY id DESC")
      .map((d) => [String(d.id), esc(d.orderId), esc(d.reason), esc(d.status), esc(d.date)]);
    const incidents = all<{ id: number; orderId: string; email: string; text: string; date: string }>("SELECT * FROM incidents ORDER BY id DESC")
      .map((i) => [String(i.id), esc(i.orderId ?? ""), esc(i.email ?? ""), esc(i.text), esc(i.date)]);
    const ratings = all<{ orderId: string; score: number; date: string }>("SELECT * FROM ratings ORDER BY date DESC")
      .map((v) => [esc(v.orderId), "★".repeat(v.score), esc(v.date)]);
    const emailForm = hooks.incomingEmail ? `<h2>Receive a test email</h2>
<form method="post" action="/admin/email" class="card"><p>As if a customer wrote to hello@anas-shop.example. The email assistant reads it, looks up what it needs
and prepares the answer; <b>it is not sent until someone approves it in Kipora's panel</b>.</p>
<label>From <input name="from" value="ana@example.com" required></label> <label>Subject <input name="subject" value="Where is my order?"></label><br>
<textarea name="text" rows="4" style="width:100%" required>Hi, I placed order 1003 days ago and have heard nothing. When will it arrive?</textarea><br><button>Receive email</button></form>` : "";
    return c.html(page("Team · Ana's Shop", `<header><h1>Team area</h1><a href="/">← Shop</a>${opts.kiporaUrl ? ` · <a href="${esc(opts.kiporaUrl)}/panel" target="_blank">Kipora panel (approvals)</a>` : ""}</header><main>
<p class="hint">The chat at the bottom right is the team's assistant: refunds, cancellations and sales questions ("what did we sell most in November?").</p>
${table("Orders", ["#", "Customer", "Status", "Total", "Contents", ""], orders)}
${emailForm}
${table("Emails sent", ["#", "Date", "To", "Subject", "Text"], emails)}
${table("Refunds", ["#", "Order", "Amount", "Reason", "Date"], refunds)}
${table("Returns", ["#", "Order", "Reason", "Status", "Date"], returns)}
${table("Incidents", ["#", "Order", "Customer", "Text", "Date"], incidents)}
${table("Ratings", ["Order", "Score", "Date"], ratings)}
</main>${widget(opts.teamWidgetKey, "backoffice", "Team assistant", "What do you need? Refunds, cancellations, sales figures...")}
<script>setTimeout(() => location.reload(), 15000)</script>`));
  });

  app.post("/admin/deliver/:id", async (c) => {
    await app.request(`/api/internal/orders/${c.req.param("id")}/deliver`, { method: "POST" });
    return c.redirect("/admin");
  });

  app.post("/admin/email", async (c) => {
    const f = await c.req.parseBody();
    const mail = { from: email(f.from), subject: String(f.subject ?? "").slice(0, 200), text: String(f.text ?? "").slice(0, 5000) };
    // Like a provider's webhook: answer at once, the assistant works in the background.
    if (mail.from && mail.text) hooks.incomingEmail?.(mail).catch((err) => console.error("incomingEmail:", err));
    return c.redirect("/admin");
  });

  return app;
}

function page(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#faf8f5;color:#222}header{background:#0a7d4f;color:#fff;padding:18px 28px}
header a{color:#fff}main{max-width:1000px;margin:0 auto;padding:24px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:16px}
.card{background:#fff;border:1px solid #e5e0d8;border-radius:10px;padding:16px}.price{font-weight:600;color:#0a7d4f}.out{color:#b33}
table{width:100%;border-collapse:collapse;background:#fff;margin-bottom:8px}td,th{padding:8px;border-bottom:1px solid #eee;text-align:left;vertical-align:top}
pre{white-space:pre-wrap;margin:0;font:inherit}.hint{background:#fff7e0;border:1px solid #f0dca0;padding:12px;border-radius:8px}h2{margin-top:28px}</style>
</head><body>${body}</body></html>`;
}
