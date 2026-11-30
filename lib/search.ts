/** Texte comparable : minuscules, sans accents (« Séance » = « seance »). */
export function foldText(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
}

/** Mots de la recherche, repliés ; vides ignorés. */
export function searchTerms(q: string): string[] {
  return foldText(q).split(/\s+/).filter(Boolean);
}

/**
 * Découpe `text` en morceaux, `hit` = morceau correspondant à un des mots (accents ignorés).
 * NFD ne change pas la longueur des lettres latines courantes une fois les accents retirés,
 * donc les positions trouvées dans le texte replié valent pour le texte d'origine.
 */
export function highlightParts(text: string, terms: string[]): { text: string; hit: boolean }[] {
  const folded = foldText(text);
  if (folded.length !== text.length || terms.length === 0) return [{ text, hit: false }];
  const marks = new Array<boolean>(text.length).fill(false);
  for (const t of terms) {
    let i = folded.indexOf(t);
    while (i !== -1) {
      for (let k = i; k < i + t.length; k++) marks[k] = true;
      i = folded.indexOf(t, i + t.length);
    }
  }
  const parts: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = parts[parts.length - 1];
    if (last && last.hit === marks[i]) last.text += text[i];
    else parts.push({ text: text[i], hit: marks[i] });
  }
  return parts;
}

/** Extrait centré sur le premier mot trouvé (≈ `size` caractères). */
export function snippetAround(text: string, terms: string[], size = 90): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= size) return flat;
  const folded = foldText(flat);
  const pos = Math.min(...terms.map(t => folded.indexOf(t)).filter(i => i >= 0), flat.length);
  const start = Math.max(0, Math.min(pos - 30, flat.length - size));
  return (start > 0 ? "…" : "") + flat.slice(start, start + size).trim() + (start + size < flat.length ? "…" : "");
}
