"use client";

import { useState, type InputHTMLAttributes } from "react";
import { cleanDecimal, fmtNum, parseDecimal } from "@/lib/decimal";

type Base = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "inputMode" | "value" | "onChange">;

/**
 * Champ décimal dont l'état est le texte saisi (formulaires avec bouton de validation).
 * ⚠️ Pas de `type="number"` : sur iPhone, « 22, » y est lu comme vide et la virgule est perdue.
 */
export function DecimalTextInput({ value, onChange, ...rest }: Base & { value: string; onChange: (v: string) => void }) {
  return (
    <input
      {...rest}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      value={value}
      onChange={(e) => { const s = cleanDecimal(e.target.value); if (s !== null) onChange(s); }}
    />
  );
}

const show = (v: number | undefined) => (v ? fmtNum(v) : "");

/** Champ décimal relié à un nombre : garde le texte en cours de frappe (« 22, »). 0 et vide = non renseigné. */
export default function DecimalInput({ value, onChange, onBlur, ...rest }: Base & {
  value: number | undefined;
  onChange: (v: number | undefined) => void;
}) {
  const [raw, setRaw] = useState(() => show(value));
  // Valeur changée ailleurs (autre appareil, ligne supprimée…) : on réaligne le texte, jamais pendant sa propre frappe.
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if ((parseDecimal(raw) ?? 0) !== (value ?? 0)) setRaw(show(value));
  }
  return (
    <DecimalTextInput
      {...rest}
      value={raw}
      onChange={(s) => { setRaw(s); onChange(parseDecimal(s)); }}
      onBlur={(e) => { setRaw(show(parseDecimal(raw))); onBlur?.(e); }}
    />
  );
}
