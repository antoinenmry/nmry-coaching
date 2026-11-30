"use client";

import { useEffect, useState, type Ref } from "react";
import ChatAvatar from "@/components/ChatAvatar";
import { highlightParts, searchTerms } from "@/lib/search";

export interface SearchHit {
  id: string;
  clientId: string;
  senderName: string;
  isMine: boolean;
  snippet: string;
  createdAt: string;
}

/** Au moins 2 lettres utiles avant de chercher dans les messages. */
export const isSearchable = (q: string) => searchTerms(q).join("").length >= 2;

/** Recherche dans les messages (300 ms après la dernière frappe). `clientId` limite à une conversation. */
export function useChatSearch(query: string, clientId?: string | null) {
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!isSearchable(query)) { setHits([]); setLoading(false); return; }
    setLoading(true);
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: query.trim() });
        if (clientId) params.set("clientId", clientId);
        const res = await fetch(`/api/chat/search?${params}`, { signal: ctrl.signal });
        setHits(res.ok ? (await res.json()).results ?? [] : []);
      } catch {
        if (ctrl.signal.aborted) return;
        setHits([]);
      }
      setLoading(false);
    }, 300);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [query, clientId]);
  return { hits, loading };
}

const SearchIcon = ({ size = 18 }: { size?: number }) => (
  <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
  </svg>
);
export { SearchIcon };

/** Champ de recherche avec loupe et bouton d'effacement. */
export function SearchField({ value, onChange, placeholder, inputRef, autoFocus, onEscape }: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  inputRef?: Ref<HTMLInputElement>;
  autoFocus?: boolean;
  onEscape?: () => void;
}) {
  return (
    <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl bg-surface2 px-3 text-dim focus-within:ring-2 focus-within:ring-accent/50">
      <SearchIcon />
      <input
        ref={inputRef}
        type="search"
        value={value}
        autoFocus={autoFocus}
        onChange={e => onChange(e.target.value)}
        onKeyDown={e => { if (e.key === "Escape") { if (value) onChange(""); else onEscape?.(); } }}
        placeholder={placeholder}
        aria-label={placeholder}
        enterKeyHint="search"
        className="!h-auto min-w-0 flex-1 !rounded-none !border-0 !bg-transparent !p-0 text-base text-ink !shadow-none outline-none placeholder:text-dim [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button type="button" onClick={() => onChange("")} aria-label="Effacer la recherche" className="-mr-1 grid h-7 w-7 shrink-0 place-items-center rounded-full text-dim hover:text-ink">
          <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      )}
    </label>
  );
}

function hitDate(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  return d.toLocaleDateString("fr-FR", { day: "numeric", month: "short", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "2-digit" }) });
}

/** Texte avec les mots cherchés surlignés. */
function Highlighted({ text, query }: { text: string; query: string }) {
  return (
    <>
      {highlightParts(text, searchTerms(query)).map((p, i) =>
        p.hit ? <mark key={i} className="rounded-[3px] bg-[#ffc53d]/40 px-px text-ink">{p.text}</mark> : <span key={i}>{p.text}</span>,
      )}
    </>
  );
}

/**
 * Résultats de recherche dans les messages. `people` (coach, toutes conversations) affiche le
 * sportif concerné ; sinon on affiche l'auteur du message.
 */
export function MessageHits({ hits, loading, query, onPick, people, hideEmpty }: {
  hits: SearchHit[];
  loading: boolean;
  query: string;
  onPick: (hit: SearchHit) => void;
  people?: Map<string, { name: string; photo?: string }>;
  /** Pas de « aucun message » (ex. : des sportifs correspondent déjà au nom tapé). */
  hideEmpty?: boolean;
}) {
  if (!isSearchable(query) || (hideEmpty && hits.length === 0 && !loading)) return null;
  return (
    <section aria-label="Messages trouvés" aria-busy={loading}>
      <h2 className="px-2 pb-1 text-sm font-black text-dim">
        Messages{hits.length > 0 && ` (${hits.length >= 40 ? "40+" : hits.length})`}
      </h2>
      {hits.length === 0 ? (
        <p className="px-2 py-3 text-sm text-dim">{loading ? "Recherche…" : "Aucun message ne contient ces mots."}</p>
      ) : (
        <ul className={loading ? "opacity-60 transition" : ""}>
          {hits.map(h => {
            const person = people?.get(h.clientId);
            const author = h.isMine ? "Toi" : (h.senderName.split(/\s+/)[0] || "Message");
            return (
              <li key={h.id}>
                <button
                  onClick={() => onPick(h)}
                  className="flex w-full items-start gap-3 rounded-[14px] p-2 text-left transition hover:bg-surface2 active:scale-[0.99]"
                >
                  {person && <ChatAvatar name={person.name} photo={person.photo} size={40} />}
                  <span className="min-w-0 flex-1 border-b border-surface2 pb-2">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-[15px] font-bold">{person ? person.name : author}</span>
                      <span className="shrink-0 text-xs text-dim">{hitDate(h.createdAt)}</span>
                    </span>
                    <span className="mt-0.5 line-clamp-2 text-sm text-dim">
                      {person && <span className="font-semibold">{author} : </span>}
                      <Highlighted text={h.snippet} query={query} />
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
