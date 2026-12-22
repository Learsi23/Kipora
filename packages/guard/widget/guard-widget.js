/*
 * Kipora Guard widget: shows Guard's alert pop-up in YOUR admin panel.
 *
 *   <script src="/kipora-guard/widget.js" defer></script>
 *
 * Put it only on admin pages. It asks your own server (the Guard middleware) every 15 seconds; your server checks
 * that the user is an admin and asks Kipora. The Guard secret never reaches the browser.
 *
 * Optional attributes on the <script> tag:
 *   data-endpoint="/kipora-guard/alerts"   where your server answers
 *   data-token="accessToken"               localStorage key of a bearer token (for panels that use JWT, not cookies)
 *   data-interval="15"                     seconds between checks
 * Or, before the script: window.KiporaGuard = { headers: () => ({ Authorization: "Bearer " + myToken }) };
 *
 * It only reads and shows: it cannot change anything in Guard or in your system.
 */
(function () {
  "use strict";
  var me = document.currentScript;
  var cfg = window.KiporaGuard || {};
  var endpoint = (me && me.getAttribute("data-endpoint")) || cfg.endpoint || "/kipora-guard/alerts";
  var tokenKey = (me && me.getAttribute("data-token")) || cfg.tokenKey || null;
  var interval = Math.max(5, Number((me && me.getAttribute("data-interval")) || cfg.interval || 15)) * 1000;
  var ORDER = ["low", "medium", "high", "critical"];
  var SEEN = "kipora.guard.seen";
  var showing = false;
  var timer = null;

  var SHAPES = {
    robot: '<rect x="14" y="20" width="36" height="30" rx="8" fill="C"/><circle cx="26" cy="34" r="5" fill="#fff"/><circle cx="38" cy="34" r="5" fill="#fff"/><circle cx="26" cy="34" r="2" fill="C"/><circle cx="38" cy="34" r="2" fill="C"/><rect x="25" y="43" width="14" height="3" rx="1.5" fill="#fff"/><line x1="32" y1="20" x2="32" y2="11" stroke="C" stroke-width="3"/><circle cx="32" cy="9" r="4" fill="C"/><rect x="8" y="30" width="6" height="12" rx="3" fill="C"/><rect x="50" y="30" width="6" height="12" rx="3" fill="C"/>',
    shield: '<path d="M32 6 L54 14 V30 C54 44 44 54 32 58 C20 54 10 44 10 30 V14 Z" fill="C"/><path d="M22 32 L29 39 L43 24" stroke="#fff" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
    siren: '<path d="M18 46 V32 C18 24 24 18 32 18 C40 18 46 24 46 32 V46 Z" fill="C"/><rect x="12" y="46" width="40" height="8" rx="3" fill="C"/><path d="M26 32 C26 28 28 26 32 26" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round"/><g stroke="C" stroke-width="3" stroke-linecap="round"><line x1="32" y1="4" x2="32" y2="11"/><line x1="10" y1="12" x2="15" y2="17"/><line x1="54" y1="12" x2="49" y2="17"/><line x1="4" y1="30" x2="10" y2="30"/><line x1="60" y1="30" x2="54" y2="30"/></g>',
    eye: '<path d="M4 32 C14 16 50 16 60 32 C50 48 14 48 4 32 Z" fill="C"/><circle cx="32" cy="32" r="10" fill="#fff"/><circle cx="32" cy="32" r="5" fill="C"/>',
    bell: '<path d="M32 8 C22 8 16 16 16 26 V38 L10 46 H54 L48 38 V26 C48 16 42 8 32 8 Z" fill="C"/><circle cx="32" cy="52" r="6" fill="C"/><rect x="29" y="4" width="6" height="6" rx="3" fill="C"/>'
  };

  var CSS = [
    ":host{all:initial}",
    ".ov{position:fixed;inset:0;background:rgba(20,20,30,.45);display:flex;align-items:center;justify-content:center;z-index:2147483000;padding:16px;font:14px/1.45 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#222}",
    ".ov.corner{background:none;pointer-events:none;align-items:flex-end;justify-content:flex-end}",
    ".ov.corner .box{pointer-events:auto;max-width:380px}",
    ".box{background:#fff;border-radius:14px;padding:20px 22px;max-width:520px;width:100%;box-shadow:0 18px 50px rgba(0,0,0,.25);text-align:center;box-sizing:border-box}",
    "h2{margin:6px 0 10px;font-size:18px}",
    ".icon{width:72px;height:72px;object-fit:contain}",
    ".sym{font-size:54px;line-height:72px;height:72px;font-weight:700}",
    ".pulse .icon,.pulse .sym{animation:p 1.2s ease-in-out infinite}",
    "@keyframes p{0%,100%{transform:scale(1)}50%{transform:scale(1.12)}}",
    "@media (prefers-reduced-motion:reduce){.pulse .icon,.pulse .sym{animation:none}}",
    ".sev{display:inline-block;font-size:11px;text-transform:uppercase;padding:1px 7px;border-radius:9px;background:#fcebeb;color:#a32d2d;margin-right:6px}",
    ".sev.medium{background:#fdf3dc;color:#8a5a00}.sev.low{background:#eef;color:#447}",
    ".hint{color:#666;font-size:12px}",
    ".act{display:flex;gap:8px;justify-content:center;margin-top:12px}",
    "button,a.btn{font:inherit;padding:7px 14px;border-radius:7px;border:1px solid #ccc;background:#fff;cursor:pointer;color:#222;text-decoration:none}",
    ".main,a.btn.main{color:#fff}"
  ].join("\n");

  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    for (var k in attrs || {}) {
      if (k === "text") e.textContent = attrs[k];
      else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), attrs[k]);
      else e.setAttribute(k, attrs[k]);
    }
    (kids || []).forEach(function (c) { if (c) e.appendChild(c); });
    return e;
  }

  function icon(style) {
    if (style.icon === "symbol") {
      var s = el("div", { class: "sym", text: style.symbol || "!" });
      s.style.color = style.color;
      return s;
    }
    var src = style.icon === "image" && style.image ? style.image
      : "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' + (SHAPES[style.icon] || SHAPES.robot).replace(/"C"/g, '"' + style.color + '"') + "</svg>");
    var img = el("img", { class: "icon", alt: "", src: src });
    // If this site's Content-Security-Policy forbids data: pictures, show a symbol instead.
    img.addEventListener("error", function () { img.replaceWith(icon({ icon: "symbol", symbol: "!", color: style.color })); });
    return img;
  }

  function seen() { try { return JSON.parse(localStorage.getItem(SEEN) || "{}"); } catch (e) { return {}; } }
  function markSeen(list) {
    var s = seen();
    list.forEach(function (i) { s[i.id] = i.notifiedAt; });
    var keep = Object.keys(s).slice(-300), out = {};
    keep.forEach(function (k) { out[k] = s[k]; });
    try { localStorage.setItem(SEEN, JSON.stringify(out)); } catch (e) { /* private mode */ }
  }

  function beep() {
    try {
      var ctx = new (window.AudioContext || window.webkitAudioContext)();
      [880, 660].forEach(function (f, n) {
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = f;
        g.gain.setValueAtTime(0.15, ctx.currentTime + n * 0.25);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + n * 0.25 + 0.22);
        o.connect(g).connect(ctx.destination);
        o.start(ctx.currentTime + n * 0.25);
        o.stop(ctx.currentTime + n * 0.25 + 0.24);
      });
    } catch (e) { /* no sound */ }
  }

  function show(style, list, link) {
    list.sort(function (a, b) { return ORDER.indexOf(b.severity) - ORDER.indexOf(a.severity); });
    var first = list[0];
    var host = el("div", { "data-kipora-guard": "" });
    var root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
    try {
      var sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];
    } catch (e) {
      root.appendChild(el("style", { text: CSS }));
    }
    var close = function () { markSeen(list); host.remove(); showing = false; };
    var href = link ? link.replace("{id}", encodeURIComponent(first.id)) : null;
    var main = href
      ? el("a", { class: "btn main", href: href, target: href.charAt(0) === "/" ? "_self" : "_blank", rel: "noopener", onclick: function () { markSeen(list); host.remove(); showing = false; }, text: style.button })
      : el("button", { class: "main", onclick: close, text: style.button });
    main.style.background = style.color;
    main.style.borderColor = style.color;
    var title = el("h2", { text: style.title, id: "kg-title" });
    title.style.color = style.color;
    var box = el("div", { class: "box" + (style.animate ? " pulse" : ""), role: "alertdialog", "aria-modal": "true", "aria-labelledby": "kg-title" }, [
      icon(style),
      title,
      el("div", {}, [el("span", { class: "sev " + first.severity, text: first.severity }), el("b", { text: first.title })]),
      el("p", { text: first.summary }),
      el("p", { class: "hint", text: first.explain }),
      list.length > 1 ? el("p", { class: "hint", text: "And " + (list.length - 1) + " more open incident" + (list.length === 2 ? "" : "s") + "." }) : null,
      el("div", { class: "act" }, [main, el("button", { onclick: close, text: style.later })])
    ]);
    box.style.borderTop = "6px solid " + style.color;
    var ov = el("div", { class: "ov" + (style.position === "corner" ? " corner" : "") }, [box]);
    ov.addEventListener("click", function (e) { if (e.target === ov && style.position !== "corner") close(); });
    ov.addEventListener("keydown", function (e) { if (e.key === "Escape") close(); });
    root.appendChild(ov);
    document.body.appendChild(host);
    showing = true;
    main.focus();
    if (style.sound) beep();
  }

  function headers() {
    var h = { Accept: "application/json" };
    if (tokenKey) {
      var t = localStorage.getItem(tokenKey) || sessionStorage.getItem(tokenKey);
      if (t) h.Authorization = "Bearer " + t.replace(/^"|"$/g, "");
    }
    if (typeof cfg.headers === "function") {
      var extra = cfg.headers() || {};
      for (var k in extra) h[k] = extra[k];
    }
    return h;
  }

  function check() {
    if (showing || document.hidden) return;
    fetch(endpoint, { credentials: "same-origin", headers: headers() })
      .then(function (r) {
        // 401/403: this user is not an admin. Stop asking.
        if (r.status === 401 || r.status === 403) { clearInterval(timer); return null; }
        return r.ok ? r.json() : null;
      })
      .then(function (d) {
        if (!d || !d.style || !Array.isArray(d.incidents)) return;
        var s = seen(), min = ORDER.indexOf(d.style.minSeverity);
        var fresh = d.incidents.filter(function (i) { return ORDER.indexOf(i.severity) >= min && s[i.id] !== i.notifiedAt; });
        if (fresh.length) show(d.style, fresh, d.link || null);
      })
      .catch(function () { /* Guard or the network is down: try again later */ });
  }

  function start() {
    check();
    timer = setInterval(check, interval);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
