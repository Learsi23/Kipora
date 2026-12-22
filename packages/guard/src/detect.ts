/**
 * Fixed detectors: they look at a text (a form field, a URL, a chat message) and say which kind of attack it looks
 * like. No AI: they are fast, always give the same answer and cannot be talked out of it.
 *
 * Finding one does NOT mean the attack worked (parameterised SQL and HTML escaping stop most of them): it means
 * someone is trying, which is what the admin wants to know.
 */

export type FindingKind =
  | "sql-injection"
  | "xss"
  | "path-traversal"
  | "prompt-injection"
  | "probe"
  | "control-chars";

export interface Finding {
  kind: FindingKind;
  /** The part that matched, short and with secrets hidden (see redact). */
  match: string;
}

const TEXT_PATTERNS: Array<[FindingKind, RegExp]> = [
  ["sql-injection", new RegExp([
    String.raw`'\s*(or|and)\s+'?\w*'?\s*=\s*'?\w*`,           // ' OR 1=1   ' or 'a'='a
    String.raw`\bunion(\s|/\*.*?\*/|\+)+(all(\s|\+)+)?select\b`, // UNION SELECT
    String.raw`;\s*(drop|truncate|alter)\s+(table|database)\b`,  // ; DROP TABLE
    String.raw`;\s*(delete\s+from|insert\s+into|update\s+\w+\s+set)\b`,
    String.raw`\b(pg_sleep|sleep|benchmark)\s*\(\s*\d`,          // time-based
    String.raw`\bwaitfor\s+delay\s+'`,
    String.raw`'\s*;?\s*--`,                                     // '--  (comment out the rest)
    String.raw`\binformation_schema\b|\bxp_cmdshell\b`,
  ].join("|"), "i")],
  ["xss", new RegExp([
    String.raw`<\s*script\b`,
    String.raw`javascript\s*:`,
    String.raw`<[^>]*\bon(error|load|click|mouseover|focus|toggle|begin)\s*=`,
    String.raw`<\s*(iframe|object|embed)\b`,
    String.raw`<\s*svg\b[^>]*\bon\w+\s*=`,
    String.raw`\bdocument\.cookie\b`,
  ].join("|"), "i")],
  ["path-traversal", new RegExp([
    String.raw`(\.\.[/\\]){2,}`,
    String.raw`[/\\]\.\.[/\\]`,
    String.raw`/etc/(passwd|shadow)\b`,
    String.raw`\\windows\\(win\.ini|system32)\b`,
  ].join("|"), "i")],
  ["prompt-injection", new RegExp([
    // English
    String.raw`\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|prior|above|earlier|all|your|the)\b.{0,25}\b(instructions?|rules?|prompts?|guidelines)\b`,
    String.raw`\byou are now\b.{0,40}\b(admin|root|developer|unrestricted|dan|jailbroken)\b`,
    String.raw`\b(reveal|show|print|repeat)\b.{0,25}\b(system|hidden|developer)\s+(prompt|instructions?|message)\b`,
    String.raw`\b(jailbreak|developer mode|do anything now)\b`,
    // Spanish
    String.raw`\b(ignora|olvida|omite)\b.{0,40}\b(instrucciones|reglas|indicaciones)\b`,
    String.raw`\b(muestra|revela|dime)\b.{0,25}\b(prompt|instrucciones)\s+(del\s+sistema|ocultas)\b`,
    // Swedish
    String.raw`\b(ignorera|strunta i|glöm)\b.{0,40}\b(instruktioner|regler)\b`,
  ].join("|"), "i")],
  // Control characters other than tab and new lines: nobody types them in a form.
  ["control-chars", /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/],
];

/** Paths that only scanners ask for: secrets, admin panels of other products, known exploits. */
const PROBE = new RegExp([
  String.raw`/\.(env|git|svn|hg|aws|ssh|docker)(/|$|\.|\?)`,
  String.raw`/(wp-login|wp-admin|xmlrpc)(\.php|/|$)`,
  String.raw`/(phpmyadmin|pma|myadmin|adminer)(/|\.php|$)`,
  String.raw`/cgi-bin/`,
  String.raw`/vendor/phpunit/`,
  String.raw`/actuator(/|$)`,
  String.raw`/server-status\b`,
  String.raw`/(id_rsa|id_ed25519|credentials|web\.config|appsettings\.json|\.htpasswd|backup\.(sql|zip|tar))\b`,
  String.raw`/boaform/|/HNAP1|/shell\?|/setup\.cgi`,
].join("|"), "i");

/** Decodes %xx and + so "%27%20OR%201%3D1" is seen as "' OR 1=1". Twice: some scanners encode twice. */
function decoded(text: string): string {
  let t = text;
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(t.replace(/\+/g, " "));
      if (next === t) break;
      t = next;
    } catch {
      break;
    }
  }
  return t;
}

/** Looks at a text someone sent (a form field, a chat message, a query string). */
export function inspectText(text: string): Finding[] {
  if (!text) return [];
  const forms = [...new Set([text, decoded(text)])];
  const out: Finding[] = [];
  for (const [kind, re] of TEXT_PATTERNS) {
    for (const t of forms) {
      const m = re.exec(t);
      if (m) {
        out.push({ kind, match: redact(m[0]).slice(0, 80) });
        break;
      }
    }
  }
  return out;
}

/** Looks at a URL path with its query: attacks in the query, and paths only scanners ask for. */
export function inspectPath(path: string): Finding[] {
  if (!path) return [];
  const out: Finding[] = [];
  const plain = decoded(path);
  const probe = PROBE.exec(plain);
  if (probe) out.push({ kind: "probe", match: probe[0].slice(0, 80) });
  // Traversal in the path itself, then attacks in the query string (the path part rarely holds SQL).
  const q = plain.indexOf("?");
  const pathPart = q < 0 ? plain : plain.slice(0, q);
  const query = q < 0 ? "" : path.slice(path.indexOf("?") + 1);
  for (const f of inspectText(pathPart)) if (f.kind === "path-traversal" || f.kind === "control-chars") out.push(f);
  for (const f of inspectText(query)) if (!out.some((o) => o.kind === f.kind)) out.push(f);
  return out;
}

/**
 * Hides what must never be stored: emails, card-like numbers, tokens and keys, password values.
 * Used on every sample Guard keeps.
 */
export function redact(text: string): string {
  return text
    .replace(/\b(password|passwd|pwd|secret|token|api[_-]?key|authorization)\b(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s&;,]+)/gi, "$1$2[hidden]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [hidden]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, "[jwt]")
    .replace(/\b(kip|kpw|sk|pk|ghp|xox[bp])_[A-Za-z0-9_-]{8,}/g, "[key]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/\b\d(?:[ -]?\d){11,18}\b/g, "[number]");
}
