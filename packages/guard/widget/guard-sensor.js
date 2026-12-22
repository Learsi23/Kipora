/*
 * Kipora Guard browser sensor: put it on your PUBLIC pages (sign-up, contact, login...).
 *
 *   <script src="/kipora-guard/sensor.js" defer></script>
 *
 * What it does, and only this:
 *  - adds a hidden field ("kg_website") to each form. People never see it; bots that fill in every field do.
 *  - notices forms sent faster than a person can (under 1.5 seconds after the page opened).
 *  - tells your server (POST /kipora-guard/sensor), which tells Guard. Your server adds the visitor's address.
 *
 * It never reads what people type, never stops a form, and sends no personal data. Guard knows a browser report
 * can be faked: it only counts it. The real checks of what people send happen on your server.
 *
 * Optional attributes on the <script> tag:
 *   data-endpoint="/kipora-guard/sensor"   where your server accepts reports
 *   data-forms="form.watch"                only these forms (a CSS selector). Default: every form
 *   data-honeypot="off"                    do not add the hidden field (if your server refuses unknown fields)
 */
(function () {
  "use strict";
  var me = document.currentScript;
  var attr = function (n) { return me ? me.getAttribute(n) : null; };
  var endpoint = attr("data-endpoint") || "/kipora-guard/sensor";
  var selector = attr("data-forms") || "form";
  var honeypot = attr("data-honeypot") !== "off";
  var FIELD = "kg_website";
  var opened = Date.now();
  var sent = 0;

  function send(report) {
    if (sent >= 5) return; // a few per page is plenty
    sent++;
    var body = JSON.stringify(report);
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(endpoint, new Blob([body], { type: "application/json" }))) return;
    } catch (e) { /* fall through */ }
    try {
      fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: body, keepalive: true, credentials: "same-origin" });
    } catch (e) { /* never break the page */ }
  }

  function nameOf(form) {
    var a = form.getAttribute("action") || "";
    return (form.id || form.getAttribute("name") || a.split("?")[0] || location.pathname).slice(0, 100);
  }

  function arm(form) {
    if (form.__kgArmed) return;
    form.__kgArmed = true;
    if (honeypot && !form.querySelector('[name="' + FIELD + '"]')) {
      var box = document.createElement("div");
      box.setAttribute("aria-hidden", "true");
      box.style.position = "absolute";
      box.style.left = "-10000px";
      box.style.top = "auto";
      box.style.width = "1px";
      box.style.height = "1px";
      box.style.overflow = "hidden";
      var label = document.createElement("label");
      label.textContent = "Leave this empty";
      var input = document.createElement("input");
      input.type = "text";
      input.name = FIELD;
      input.tabIndex = -1;
      input.autocomplete = "off";
      label.appendChild(input);
      box.appendChild(label);
      form.appendChild(box);
    }
    form.addEventListener("submit", function () {
      var trap = form.querySelector('[name="' + FIELD + '"]');
      if (trap && trap.value) send({ kind: "honeypot", form: nameOf(form) });
      var typed = form.querySelectorAll("input[type=text],input[type=email],input:not([type]),textarea").length;
      var ms = Date.now() - opened;
      if (typed >= 2 && ms < 1500) send({ kind: "too-fast", form: nameOf(form), ms: ms });
    }, true);
  }

  function scan() {
    var forms = document.querySelectorAll(selector);
    for (var i = 0; i < forms.length; i++) if (forms[i].tagName === "FORM") arm(forms[i]);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", scan);
  else scan();
  // Forms added later (single-page apps).
  var pending = false;
  if (window.MutationObserver) new MutationObserver(function () {
    if (pending) return;
    pending = true;
    setTimeout(function () { pending = false; scan(); }, 300);
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
