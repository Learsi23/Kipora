/**
 * "La Tienda de Ana": a small online shop with its OWN API, like the one any business already has
 * (it could be Shopify, WooCommerce, PrestaShop...). It knows nothing about Kipora or AI: it only calls
 * the `hooks` you give it, like the webhooks of any e-commerce platform.
 *
 * Public (customers):
 *   GET  /                              the shop page (with the chat in the corner)
 *   GET  /api/productos?q=texto         search products
 *   GET  /api/pedidos/:id?email=        an order (only with the customer's email: nobody sees other people's orders)
 *   POST /api/devoluciones              { pedidoId, email, motivo } -> creates a return
 *   GET  /valorar/:id?nota=1..5&t=      the rating link sent by email after a delivery
 *
 * Internal (the team and its tools; in a real shop, behind your login or an API key):
 *   GET  /api/interno/pedidos/:id       any order, without the email check
 *   POST /api/interno/pedidos/:id/cancelar     only orders not shipped yet
 *   POST /api/interno/pedidos/:id/entregar     marks it delivered (calls hooks.pedidoEntregado)
 *   POST /api/interno/reembolsos        { pedidoId, importe, motivo } never more than what was paid
 *   GET  /api/interno/ventas?desde=&hasta=     sale lines, for the analyst
 *   POST /api/interno/correos           { para, asunto, texto, clave? } the shop's outbox (stands in for SMTP)
 *   POST /api/interno/incidencias       { pedidoId?, email?, texto, clave? }
 *   GET  /admin                         everything above, for the team; and a form to receive a test email
 */
import { createHmac, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";

export interface Producto { id: string; nombre: string; precio: number; stock: number; descripcion: string }
export interface Pedido {
  id: string; email: string; estado: string; transportista: string; seguimiento: string;
  fecha: string; total: number; lineas: string; seguimientoRef: string | null;
}
export interface Venta { fecha: string; producto: string; unidades: number; importe: number }

/** What the shop tells the outside world (here: Kipora). Every hook is optional. */
export interface TiendaHooks {
  /** An order was delivered. Return a reference (for example the follow-up run's id) to keep with the order. */
  pedidoEntregado?(pedido: Pedido): Promise<string | void>;
  /** A customer rated an order with the link of the follow-up email. */
  valoracion?(pedido: Pedido, nota: number): Promise<void>;
  /** An email arrived at hola@latiendadeana.es (here, from the test form in /admin). */
  emailEntrante?(mail: { de: string; asunto: string; texto: string }): Promise<void>;
}

export interface TiendaOptions {
  kiporaUrl?: string;
  /** Widget key for the customers' chat (agent "tienda"). */
  widgetKey?: string;
  /** Widget key for the team's chat in /admin (agent "backoffice"). */
  widgetEquipoKey?: string;
  /** Signs the rating links. Keep it stable, or the links already sent stop working. */
  secreto?: string;
  /** Public address of the shop, for the links inside emails. */
  urlPublica?: string;
  hooks?: TiendaHooks;
}

export function abrirBaseDeDatos(ruta = ":memory:"): DatabaseSync {
  const db = new DatabaseSync(ruta);
  db.exec(`
    CREATE TABLE IF NOT EXISTS productos (id TEXT PRIMARY KEY, nombre TEXT, precio REAL, stock INTEGER, descripcion TEXT);
    CREATE TABLE IF NOT EXISTS pedidos (id TEXT PRIMARY KEY, email TEXT, estado TEXT, transportista TEXT, seguimiento TEXT, fecha TEXT, total REAL, lineas TEXT, seguimientoRef TEXT);
    CREATE TABLE IF NOT EXISTS devoluciones (id INTEGER PRIMARY KEY AUTOINCREMENT, pedidoId TEXT, motivo TEXT, estado TEXT, fecha TEXT);
    CREATE TABLE IF NOT EXISTS reembolsos (id INTEGER PRIMARY KEY AUTOINCREMENT, pedidoId TEXT, importe REAL, motivo TEXT, fecha TEXT, clave TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS correos (id INTEGER PRIMARY KEY AUTOINCREMENT, para TEXT, asunto TEXT, texto TEXT, fecha TEXT, clave TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS incidencias (id INTEGER PRIMARY KEY AUTOINCREMENT, pedidoId TEXT, email TEXT, texto TEXT, fecha TEXT, clave TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS valoraciones (pedidoId TEXT PRIMARY KEY, nota INTEGER, fecha TEXT);
    CREATE TABLE IF NOT EXISTS ventas (id INTEGER PRIMARY KEY AUTOINCREMENT, fecha TEXT, producto TEXT, unidades INTEGER, importe REAL);
  `);
  const n = db.prepare("SELECT COUNT(*) AS n FROM productos").get() as { n: number };
  if (n.n === 0) {
    const p = db.prepare("INSERT INTO productos VALUES (?, ?, ?, ?, ?)");
    const productos: Array<[string, string, number, number, string]> = [
      ["P1", "Taza de cerámica artesanal", 14.9, 25, "Hecha a mano en Talavera, 350 ml, apta para lavavajillas."],
      ["P2", "Mochila de lona", 49, 8, "Lona encerada, 20 litros, bolsillo para portátil de 15 pulgadas."],
      ["P3", "Cuaderno de tapa dura", 9.5, 0, "A5, 120 hojas punteadas. Agotado: vuelve la semana que viene."],
      ["P4", "Vela de soja con lavanda", 12, 40, "Cera de soja, 40 horas de duración."],
    ];
    for (const row of productos) p.run(...row);
    const o = db.prepare("INSERT INTO pedidos VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)");
    o.run("1001", "ana@ejemplo.com", "entregado", "Correos", "PK123456789ES", "2026-11-28", 63.9, "1 Mochila de lona, 1 Taza de cerámica artesanal");
    o.run("1002", "luis@ejemplo.com", "enviado", "SEUR", "SEUR-99887766", "2026-12-03", 24, "2 Velas de soja con lavanda");
    o.run("1003", "ana@ejemplo.com", "en preparación", "-", "-", "2026-12-05", 9.5, "1 Cuaderno de tapa dura");
    o.run("1004", "marta@ejemplo.com", "enviado", "Correos", "PK555000111ES", "2026-12-04", 29.8, "2 Tazas de cerámica artesanal");
    o.run("1005", "carlos@ejemplo.com", "entregado", "SEUR", "SEUR-11223344", "2026-11-20", 78.8, "1 Mochila de lona, 2 Tazas de cerámica artesanal");

    // Two months of sales (October and November 2026), always the same numbers, for the analyst's exam.
    const v = db.prepare("INSERT INTO ventas (fecha, producto, unidades, importe) VALUES (?, ?, ?, ?)");
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (const [mes, dias, ritmo] of [["10", 31, 1], ["11", 30, 1.3]] as const) {
      for (let d = 1; d <= dias; d++) {
        for (const [id, nombre, precio] of productos) {
          // Candles sell the most in November (Christmas); notebooks run out in late November.
          const base = { P1: 2, P2: 0.6, P3: 1.5, P4: mes === "11" ? 3.2 : 1.4 }[id]!;
          if (id === "P3" && mes === "11" && d > 24) continue;
          const unidades = Math.floor(rnd() * base * 2 * ritmo);
          if (unidades > 0) v.run(`2026-${mes}-${String(d).padStart(2, "0")}`, nombre, unidades, Math.round(unidades * precio * 100) / 100);
        }
      }
    }
  }
  return db;
}

const email = (s: unknown) => String(s ?? "").trim().toLowerCase();
const redondear = (x: number) => Math.round(x * 100) / 100;

export function crearTiendaApi(db: DatabaseSync, opts: TiendaOptions = {}): Hono {
  const app = new Hono();
  const hooks = opts.hooks ?? {};
  const secreto = opts.secreto ?? randomBytes(32).toString("hex");
  const firma = (pedidoId: string) => createHmac("sha256", secreto).update(`valorar:${pedidoId}`).digest("base64url").slice(0, 22);
  const pedidoPorId = (id: string) => db.prepare("SELECT * FROM pedidos WHERE id = ?").get(id) as Pedido | undefined;

  // ------------------------------------------------------------------ public API
  // Search the way customers write: any word, without accents, singular or plural ("tazas" finds "Taza").
  const plano = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const raiz = (w: string) => w.replace(/(es|s)$/, "");
  app.get("/api/productos", (c) => {
    const palabras = plano(c.req.query("q") ?? "").split(/[^a-z0-9ñ]+/).filter((w) => w.length > 2).map(raiz);
    const todos = db.prepare("SELECT * FROM productos ORDER BY nombre").all() as unknown as Producto[];
    if (!palabras.length) return c.json(todos);
    return c.json(todos.filter((p) => {
      const texto = plano(`${p.nombre} ${p.descripcion}`);
      return palabras.some((w) => texto.includes(w));
    }));
  });

  const publico = ({ seguimientoRef: _, ...p }: Pedido) => p;
  app.get("/api/pedidos/:id", (c) => {
    const pedido = pedidoPorId(c.req.param("id"));
    // Same answer if it does not exist or is someone else's: never confirm other people's orders.
    if (!pedido || pedido.email !== email(c.req.query("email"))) return c.json({ error: "No hay ningún pedido con ese número y ese email" }, 404);
    return c.json(publico(pedido));
  });

  app.post("/api/devoluciones", async (c) => {
    const b = await c.req.json().catch(() => ({})) as { pedidoId?: string; email?: string; motivo?: string };
    const pedido = pedidoPorId(b.pedidoId ?? "");
    if (!pedido || pedido.email !== email(b.email)) return c.json({ error: "Pedido no encontrado" }, 404);
    if (pedido.estado !== "entregado") return c.json({ error: `Solo se pueden devolver pedidos entregados (este está: ${pedido.estado})` }, 409);
    const ya = db.prepare("SELECT id FROM devoluciones WHERE pedidoId = ?").get(pedido.id);
    if (ya) return c.json({ error: "Ese pedido ya tiene una devolución abierta" }, 409);
    const r = db.prepare("INSERT INTO devoluciones (pedidoId, motivo, estado, fecha) VALUES (?, ?, 'pendiente de recogida', date('now'))")
      .run(pedido.id, String(b.motivo ?? "").slice(0, 500));
    return c.json({ id: Number(r.lastInsertRowid), pedidoId: pedido.id, estado: "pendiente de recogida" }, 201);
  });
  app.get("/api/devoluciones", (c) => c.json(db.prepare("SELECT * FROM devoluciones ORDER BY id DESC").all()));

  // ------------------------------------------------------------------ internal API (the team)
  app.get("/api/interno/pedidos/:id", (c) => {
    const pedido = pedidoPorId(c.req.param("id"));
    if (!pedido) return c.json({ error: "No existe ese pedido" }, 404);
    const reembolsado = (db.prepare("SELECT COALESCE(SUM(importe), 0) AS s FROM reembolsos WHERE pedidoId = ?").get(pedido.id) as { s: number }).s;
    return c.json({ ...publico(pedido), reembolsado: redondear(reembolsado) });
  });

  app.post("/api/interno/pedidos/:id/cancelar", (c) => {
    const pedido = pedidoPorId(c.req.param("id"));
    if (!pedido) return c.json({ error: "No existe ese pedido" }, 404);
    if (pedido.estado === "cancelado") return c.json({ id: pedido.id, estado: "cancelado", nota: "Ya estaba cancelado" });
    if (pedido.estado !== "en preparación") return c.json({ error: `No se puede cancelar: el pedido ya está ${pedido.estado}. Ofrece una devolución cuando llegue.` }, 409);
    db.prepare("UPDATE pedidos SET estado = 'cancelado' WHERE id = ?").run(pedido.id);
    return c.json({ id: pedido.id, estado: "cancelado" });
  });

  app.post("/api/interno/pedidos/:id/entregar", async (c) => {
    const pedido = pedidoPorId(c.req.param("id"));
    if (!pedido) return c.json({ error: "No existe ese pedido" }, 404);
    if (pedido.estado === "cancelado") return c.json({ error: "Está cancelado" }, 409);
    db.prepare("UPDATE pedidos SET estado = 'entregado' WHERE id = ?").run(pedido.id);
    const ref = await hooks.pedidoEntregado?.({ ...pedido, estado: "entregado" });
    if (ref) db.prepare("UPDATE pedidos SET seguimientoRef = ? WHERE id = ?").run(ref, pedido.id);
    return c.json({ id: pedido.id, estado: "entregado", ...(ref ? { seguimientoRef: ref } : {}) });
  });

  app.post("/api/interno/reembolsos", async (c) => {
    const b = await c.req.json().catch(() => ({})) as { pedidoId?: string; importe?: number; motivo?: string; clave?: string };
    if (b.clave) {
      const ya = db.prepare("SELECT id, pedidoId, importe FROM reembolsos WHERE clave = ?").get(b.clave);
      if (ya) return c.json({ ...ya, repetido: true }); // a retry: the money already went out once
    }
    const pedido = pedidoPorId(b.pedidoId ?? "");
    if (!pedido) return c.json({ error: "No existe ese pedido" }, 404);
    const importe = Number(b.importe);
    if (!(importe > 0)) return c.json({ error: "El importe debe ser mayor que 0" }, 400);
    const ya = (db.prepare("SELECT COALESCE(SUM(importe), 0) AS s FROM reembolsos WHERE pedidoId = ?").get(pedido.id) as { s: number }).s;
    const queda = redondear(pedido.total - ya);
    if (importe > queda + 0.001) return c.json({ error: `No se puede reembolsar ${importe} €: el pedido costó ${pedido.total} € y ya se han devuelto ${redondear(ya)} € (quedan ${queda} €)` }, 409);
    const r = db.prepare("INSERT INTO reembolsos (pedidoId, importe, motivo, fecha, clave) VALUES (?, ?, ?, datetime('now'), ?)")
      .run(pedido.id, importe, String(b.motivo ?? "").slice(0, 300), b.clave ?? null);
    return c.json({ id: Number(r.lastInsertRowid), pedidoId: pedido.id, importe, quedaPorReembolsar: redondear(queda - importe) }, 201);
  });
  app.get("/api/interno/reembolsos", (c) => c.json(db.prepare("SELECT id, pedidoId, importe, motivo, fecha FROM reembolsos ORDER BY id DESC").all()));

  app.get("/api/interno/ventas", (c) => {
    const desde = c.req.query("desde") ?? "0000-00-00", hasta = c.req.query("hasta") ?? "9999-99-99";
    return c.json(db.prepare("SELECT fecha, producto, unidades, importe FROM ventas WHERE fecha >= ? AND fecha <= ? ORDER BY fecha, id").all(desde, hasta));
  });

  // The outbox. `clave` makes a retry of the same email harmless (idempotency key).
  app.post("/api/interno/correos", async (c) => {
    const b = await c.req.json().catch(() => ({})) as { para?: string; asunto?: string; texto?: string; clave?: string };
    if (!/^[^@\s]+@[^@\s]+$/.test(email(b.para)) || !b.texto) return c.json({ error: "Falta el destinatario o el texto" }, 400);
    if (b.clave) {
      const ya = db.prepare("SELECT id FROM correos WHERE clave = ?").get(b.clave) as { id: number } | undefined;
      if (ya) return c.json({ id: ya.id, repetido: true });
    }
    const r = db.prepare("INSERT INTO correos (para, asunto, texto, fecha, clave) VALUES (?, ?, ?, datetime('now'), ?)")
      .run(email(b.para), String(b.asunto ?? "").slice(0, 200), String(b.texto).slice(0, 5000), b.clave ?? null);
    return c.json({ id: Number(r.lastInsertRowid), enviado: true }, 201);
  });
  app.get("/api/interno/correos", (c) => c.json(db.prepare("SELECT id, para, asunto, texto, fecha FROM correos ORDER BY id DESC").all()));

  app.post("/api/interno/incidencias", async (c) => {
    const b = await c.req.json().catch(() => ({})) as { pedidoId?: string; email?: string; texto?: string; clave?: string };
    if (!b.texto) return c.json({ error: "Falta el texto" }, 400);
    if (b.clave) {
      const ya = db.prepare("SELECT id FROM incidencias WHERE clave = ?").get(b.clave) as { id: number } | undefined;
      if (ya) return c.json({ id: ya.id, repetida: true });
    }
    const r = db.prepare("INSERT INTO incidencias (pedidoId, email, texto, fecha, clave) VALUES (?, ?, ?, datetime('now'), ?)")
      .run(b.pedidoId ?? null, b.email ? email(b.email) : null, String(b.texto).slice(0, 1000), b.clave ?? null);
    return c.json({ id: Number(r.lastInsertRowid) }, 201);
  });
  app.get("/api/interno/incidencias", (c) => c.json(db.prepare("SELECT id, pedidoId, email, texto, fecha FROM incidencias ORDER BY id DESC").all()));

  // ------------------------------------------------------------------ rating link (from the follow-up email)
  /** The links a follow-up email carries: one per mark, signed so nobody rates other people's orders. */
  const urlBase = opts.urlPublica ?? "";
  const enlacesValoracion = (pedidoId: string) =>
    [1, 2, 3, 4, 5].map((n) => `${n} ${"★".repeat(n)}: ${urlBase}/valorar/${pedidoId}?nota=${n}&t=${firma(pedidoId)}`).join("\n");
  app.get("/api/interno/pedidos/:id/enlaces-valoracion", (c) => c.json({ texto: enlacesValoracion(c.req.param("id")) }));

  app.get("/valorar/:id", async (c) => {
    const pedido = pedidoPorId(c.req.param("id"));
    const nota = Number(c.req.query("nota"));
    if (!pedido || c.req.query("t") !== firma(pedido.id) || !(nota >= 1 && nota <= 5)) return c.html(page("Enlace no válido", "<main><p>Este enlace no es válido.</p></main>"), 400);
    const r = db.prepare("INSERT OR IGNORE INTO valoraciones (pedidoId, nota, fecha) VALUES (?, ?, datetime('now'))").run(pedido.id, Math.round(nota));
    if (r.changes) await hooks.valoracion?.(pedido, Math.round(nota));
    return c.html(page("Gracias", `<header><h1>La Tienda de Ana</h1></header><main><p>${r.changes ? "¡Gracias por tu valoración!" : "Ya habías valorado este pedido. ¡Gracias!"}</p></main>`));
  });

  // ------------------------------------------------------------------ web pages
  const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
  const widget = (key: string | undefined, agent: string, title: string, welcome: string) => opts.kiporaUrl && key
    ? `<script src="${esc(opts.kiporaUrl)}/widget.js" data-key="${esc(key)}" data-agent="${agent}" data-title="${esc(title)}"
        data-welcome="${esc(welcome)}" data-color="#0a7d4f" defer></script>`
    : "";

  app.get("/", (c) => {
    const productos = db.prepare("SELECT * FROM productos ORDER BY id").all() as unknown as Producto[];
    const cards = productos.map((p) => `<div class="card"><b>${esc(p.nombre)}</b><p>${esc(p.descripcion)}</p>
      <span class="price">${p.precio.toFixed(2)} €</span> · ${p.stock ? `${p.stock} en stock` : '<span class="out">agotado</span>'}</div>`).join("");
    return c.html(page("La Tienda de Ana", `<header><h1>La Tienda de Ana</h1>Artesanía con envío a toda España · <a href="/admin">Zona del equipo</a></header>
<main><p class="hint">Prueba el chat de abajo a la derecha. Pedidos de prueba: <b>1001</b> (ana@ejemplo.com, entregado),
<b>1002</b> (luis@ejemplo.com, enviado), <b>1003</b> (ana@ejemplo.com, en preparación).</p><div class="grid">${cards}</div></main>
${widget(opts.widgetKey, "tienda", "La Tienda de Ana", "¡Hola! Pregúntame por productos o por tu pedido (necesitaré el número y tu email).")}`));
  });

  const tabla = (titulo: string, columnas: string[], filas: string[][]) => `<h2>${titulo}</h2><table><tr>${columnas.map((h) => `<th>${h}</th>`).join("")}</tr>${
    filas.length ? filas.map((f) => `<tr>${f.map((x) => `<td>${x}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${columnas.length}">Nada todavía</td></tr>`}</table>`;
  const todas = <T,>(sql: string) => db.prepare(sql).all() as unknown as T[];

  app.get("/admin", (c) => {
    const pedidos = todas<Pedido>("SELECT * FROM pedidos ORDER BY id").map((p) => [esc(p.id), esc(p.email), esc(p.estado), `${p.total.toFixed(2)} €`, esc(p.lineas),
      p.estado === "enviado" || p.estado === "en preparación"
        ? `<form method="post" action="/admin/entregar/${esc(p.id)}"><button>Marcar entregado</button></form>`
        : esc(p.seguimientoRef ? `seguimiento: ${p.seguimientoRef}` : "")]);
    // Links inside emails are clickable here, so you can play the customer.
    const enlaces = (t: string) => esc(t).replace(/(https?:\/\/[^\s<]+|\/valorar\/[^\s<]+)/g, (u) => `<a href="${u.replace(/&amp;/g, "&")}" target="_blank">${u}</a>`);
    const correos = todas<{ id: number; para: string; asunto: string; texto: string; fecha: string }>("SELECT * FROM correos ORDER BY id DESC")
      .map((m) => [String(m.id), esc(m.fecha), esc(m.para), esc(m.asunto), `<pre>${enlaces(m.texto)}</pre>`]);
    const reembolsos = todas<{ id: number; pedidoId: string; importe: number; motivo: string; fecha: string }>("SELECT * FROM reembolsos ORDER BY id DESC")
      .map((r) => [String(r.id), esc(r.pedidoId), `${r.importe.toFixed(2)} €`, esc(r.motivo), esc(r.fecha)]);
    const devoluciones = todas<{ id: number; pedidoId: string; motivo: string; estado: string; fecha: string }>("SELECT * FROM devoluciones ORDER BY id DESC")
      .map((d) => [String(d.id), esc(d.pedidoId), esc(d.motivo), esc(d.estado), esc(d.fecha)]);
    const incidencias = todas<{ id: number; pedidoId: string; email: string; texto: string; fecha: string }>("SELECT * FROM incidencias ORDER BY id DESC")
      .map((i) => [String(i.id), esc(i.pedidoId ?? ""), esc(i.email ?? ""), esc(i.texto), esc(i.fecha)]);
    const valoraciones = todas<{ pedidoId: string; nota: number; fecha: string }>("SELECT * FROM valoraciones ORDER BY fecha DESC")
      .map((v) => [esc(v.pedidoId), "★".repeat(v.nota), esc(v.fecha)]);
    const formEmail = hooks.emailEntrante ? `<h2>Recibir un email de prueba</h2>
<form method="post" action="/admin/email" class="card"><p>Como si un cliente escribiera a hola@latiendadeana.es. El asistente de correo lo lee, consulta lo que haga falta
y prepara la respuesta; <b>no se envía hasta que alguien la aprueba en el panel de Kipora</b>.</p>
<label>De <input name="de" value="ana@ejemplo.com" required></label> <label>Asunto <input name="asunto" value="¿Dónde está mi pedido?"></label><br>
<textarea name="texto" rows="4" style="width:100%" required>Hola, hice el pedido 1003 hace días y no sé nada. ¿Cuándo llega?</textarea><br><button>Recibir email</button></form>` : "";
    return c.html(page("Equipo · La Tienda de Ana", `<header><h1>Zona del equipo</h1><a href="/">← Tienda</a>${opts.kiporaUrl ? ` · <a href="${esc(opts.kiporaUrl)}/panel" target="_blank">Panel de Kipora (aprobaciones)</a>` : ""}</header><main>
<p class="hint">El chat de abajo a la derecha es el asistente del equipo: reembolsos, cancelaciones y preguntas de ventas («¿qué vendimos más en noviembre?»).</p>
${tabla("Pedidos", ["#", "Cliente", "Estado", "Total", "Contenido", ""], pedidos)}
${formEmail}
${tabla("Correos enviados", ["#", "Fecha", "Para", "Asunto", "Texto"], correos)}
${tabla("Reembolsos", ["#", "Pedido", "Importe", "Motivo", "Fecha"], reembolsos)}
${tabla("Devoluciones", ["#", "Pedido", "Motivo", "Estado", "Fecha"], devoluciones)}
${tabla("Incidencias", ["#", "Pedido", "Cliente", "Texto", "Fecha"], incidencias)}
${tabla("Valoraciones", ["Pedido", "Nota", "Fecha"], valoraciones)}
</main>${widget(opts.widgetEquipoKey, "backoffice", "Asistente del equipo", "¿Qué necesitas? Reembolsos, cancelaciones, cifras de ventas...")}
<script>setTimeout(() => location.reload(), 15000)</script>`));
  });

  app.post("/admin/entregar/:id", async (c) => {
    await app.request(`/api/interno/pedidos/${c.req.param("id")}/entregar`, { method: "POST" });
    return c.redirect("/admin");
  });

  app.post("/admin/email", async (c) => {
    const f = await c.req.parseBody();
    const mail = { de: email(f.de), asunto: String(f.asunto ?? "").slice(0, 200), texto: String(f.texto ?? "").slice(0, 5000) };
    // Like a provider's webhook: answer at once, the assistant works in the background.
    if (mail.de && mail.texto) hooks.emailEntrante?.(mail).catch((err) => console.error("emailEntrante:", err));
    return c.redirect("/admin");
  });

  return app;
}

function page(title: string, body: string) {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#faf8f5;color:#222}header{background:#0a7d4f;color:#fff;padding:18px 28px}
header a{color:#fff}main{max-width:1000px;margin:0 auto;padding:24px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:16px}
.card{background:#fff;border:1px solid #e5e0d8;border-radius:10px;padding:16px}.price{font-weight:600;color:#0a7d4f}.out{color:#b33}
table{width:100%;border-collapse:collapse;background:#fff;margin-bottom:8px}td,th{padding:8px;border-bottom:1px solid #eee;text-align:left;vertical-align:top}
pre{white-space:pre-wrap;margin:0;font:inherit}.hint{background:#fff7e0;border:1px solid #f0dca0;padding:12px;border-radius:8px}h2{margin-top:28px}</style>
</head><body>${body}</body></html>`;
}
