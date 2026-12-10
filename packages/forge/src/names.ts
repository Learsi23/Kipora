/**
 * Turning the words a person (or a model) writes into C# and database names. Always done
 * here, in code, so "first name", "First Name" and "firstName" all become FirstName.
 */

/** Lower case without accents: "Teléfono" -> "telefono". */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function words(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
}

/**
 * "org number" -> OrgNumber, "VAT number" -> VatNumber, "ProductVariant" stays ProductVariant.
 * A word that mixes cases is kept as written (it is already PascalCase or camelCase); an all-upper
 * or all-lower word is capitalised, which is the .NET convention for acronyms (Sku, Vat, Id).
 */
export function pascal(text: string): string {
  return words(text)
    .map((w) => {
      const mixed = /[a-z]/.test(w) && /[A-Z]/.test(w);
      return mixed ? w[0]!.toUpperCase() + w.slice(1) : w[0]!.toUpperCase() + w.slice(1).toLowerCase();
    })
    .join("");
}

/** ProductVariants -> product_variants */
export function snake(identifier: string): string {
  return identifier
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
}

/** ProductVariants -> product-variants */
export function kebab(identifier: string): string {
  return snake(identifier).replace(/_/g, "-");
}

/** Company -> companies-style plural of the last word: Company -> Companies, Box -> Boxes, Deal -> Deals. */
export function plural(identifier: string): string {
  if (/[^aeiou]y$/i.test(identifier)) return identifier.slice(0, -1) + "ies";
  if (/(s|x|z|ch|sh)$/i.test(identifier)) return identifier + "es";
  return identifier + "s";
}

/** A C# identifier: starts with a letter, letters and digits only. */
export function isIdentifier(name: string): boolean {
  return /^[A-Za-z][A-Za-z0-9]*$/.test(name);
}

/** C# reserved words. A field or entity with one of these names would not compile. */
export const CSHARP_KEYWORDS: ReadonlySet<string> = new Set([
  "abstract", "as", "base", "bool", "break", "byte", "case", "catch", "char", "checked", "class", "const", "continue",
  "decimal", "default", "delegate", "do", "double", "else", "enum", "event", "explicit", "extern", "false", "finally",
  "fixed", "float", "for", "foreach", "goto", "if", "implicit", "in", "int", "interface", "internal", "is", "lock", "long",
  "namespace", "new", "null", "object", "operator", "out", "override", "params", "private", "protected", "public",
  "readonly", "ref", "return", "sbyte", "sealed", "short", "sizeof", "stackalloc", "static", "string", "struct", "switch",
  "this", "throw", "true", "try", "typeof", "uint", "ulong", "unchecked", "unsafe", "ushort", "using", "virtual", "void",
  "volatile", "while",
]);
