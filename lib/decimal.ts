/** Saisie décimale valide en cours de frappe : « 22 », « 22, », « ,5 », « 102,25 » (2 décimales max). */
const TYPING = /^\d{0,6}(?:[.,]\d{0,2})?$/;

/** Texte nettoyé si la saisie est acceptable, sinon null (la frappe est ignorée). Le point devient une virgule. */
export function cleanDecimal(raw: string): string | null {
  const s = raw.replace(/\s/g, "");
  return TYPING.test(s) ? s.replace(".", ",") : null;
}

/** « 22,5 », « 22.5 » ou « 22, » → nombre ; undefined si vide ou illisible. */
export function parseDecimal(raw: string): number | undefined {
  const n = parseFloat(raw.trim().replace(",", "."));
  return Number.isNaN(n) ? undefined : n;
}

/** 22.5 → « 22,5 » (2 décimales max, sans zéros inutiles). */
export function fmtNum(n: number): string {
  return String(Math.round(n * 100) / 100).replace(".", ",");
}
