/**
 * Redacción: oculta secretos ANTES de guardar un evento.
 * El ledger es para siempre (solo-añadir), así que un secreto que entre ahí
 * no se puede borrar. Mejor que nunca entre.
 */

const SECRET_KEY_NAMES = /^(password|passwd|contrase(n|ñ)a|secret|token|api[_-]?key|apikey|authorization|access[_-]?token)$/i;

const PATTERNS: Array<[RegExp, (m: string) => string]> = [
  // Claves de API típicas: sk-..., sk-ant-..., pk_live_..., ghp_...
  [/\b(sk|pk|rk)[-_](live[-_]|test[-_]|ant[-_]|proj[-_])?[A-Za-z0-9_-]{12,}\b/g, (m) => `${m.slice(0, 3)}***`],
  [/\bghp_[A-Za-z0-9]{20,}\b/g, () => "ghp_***"],
  // Cabecera "Bearer <token>"
  [/\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/g, () => "Bearer ***"],
  // Números de tarjeta (13 a 19 dígitos, con o sin espacios/guiones) que pasan el test de Luhn
  [/\b(?:\d[ -]?){12,18}\d\b/g, (m) => (luhn(m.replace(/\D/g, "")) ? `****${m.replace(/\D/g, "").slice(-4)}` : m)],
];

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return digits.length >= 13 && sum % 10 === 0;
}

export function redactString(text: string): string {
  let out = text;
  for (const [re, replace] of PATTERNS) out = out.replace(re, replace);
  return out;
}

/** Recorre cualquier valor (objetos, listas, textos) y devuelve una copia redactada. */
export function redact<T>(value: T): T {
  if (typeof value === "string") return redactString(value) as T;
  if (Array.isArray(value)) return value.map((v) => redact(v)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY_NAMES.test(k) && v != null ? "***" : redact(v);
    }
    return out as T;
  }
  return value;
}
