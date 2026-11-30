"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useData } from "@/components/DataProvider";
import { COMPOSER_EMOJIS } from "@/lib/emojis";

type PlanNote = { id: string; body: string; author_name: string | null; created_at: string; read_at: string | null; archived_at: string | null };

const fmtStamp = (iso: string) => {
  const d = new Date(iso);
  const day = d.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
  return `${day} · ${d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`;
};

function Icon({ size = 19 }: { size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="5" y="4" width="14" height="17" rx="2" />
      <path d="M9 4V3h6v1M9 10h6M9 14h6M9 18h3" />
    </svg>
  );
}

/**
 * « Notes du coach » (Programmation, à droite des onglets) : le coach écrit et archive, le sportif lit
 * sans répondre ni modifier. Bouton doré et lumineux tant qu'une note n'a pas été lue.
 * La fenêtre s'ouvre par-dessus la page (portail : le pull-to-refresh transforme le conteneur).
 */
export default function PlanNotesButton() {
  const { me, activeUserId, clients } = useData();
  const elevated = me?.role === "coach" || me?.role === "admin";
  const coachView = elevated && !!activeUserId && activeUserId !== me?.id;
  const athleteView = me?.role === "client";
  const clientId = coachView ? activeUserId : athleteView ? me?.id ?? null : null;
  const client = clients.find((c) => c.id === activeUserId);
  const firstName = (client?.name || client?.email || "ce sportif").split(/\s+/)[0];

  const [notes, setNotes] = useState<PlanNote[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [freshIds, setFreshIds] = useState<Set<string>>(new Set());
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const draftRef = useRef<HTMLTextAreaElement>(null);
  // Insère l'emoji à l'endroit du curseur (comme dans le chat).
  function insertEmoji(e: string) {
    const el = draftRef.current;
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? draft.length;
    setDraft((t) => t.slice(0, start) + e + t.slice(end));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(start + e.length, start + e.length); });
  }
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const load = useCallback(async () => {
    if (!clientId) return;
    try {
      const res = await fetch(coachView ? `/api/plan-notes?clientId=${encodeURIComponent(clientId)}` : "/api/plan-notes");
      const d = await res.json().catch(() => ({}));
      if (res.ok) { setNotes(d.notes ?? []); setError(null); }
      else { setNotes([]); setError(d.error ?? "Notes indisponibles."); }
    } catch {
      setNotes((n) => n ?? []);
    }
  }, [clientId, coachView]);

  // Changement de sportif : jamais les notes d'un autre à l'écran.
  useEffect(() => {
    setNotes(null); setOpen(false); setDraft(""); setShowArchived(false);
    load();
  }, [load]);

  // Retour dans l'appli : le sportif voit une note arrivée entre-temps.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!clientId) return null;

  const active = (notes ?? []).filter((n) => !n.archived_at);
  const archived = (notes ?? []).filter((n) => n.archived_at);
  const unread = athleteView ? active.filter((n) => !n.read_at).length : 0;

  function openSheet() {
    setOpen(true);
    if (!athleteView || unread === 0) return;
    // « Nouveau » reste affiché pendant cette lecture, puis les notes passent en lues.
    setFreshIds(new Set(active.filter((n) => !n.read_at).map((n) => n.id)));
    const now = new Date().toISOString();
    setNotes((prev) => (prev ?? []).map((n) => (n.read_at ? n : { ...n, read_at: now })));
    fetch("/api/plan-notes", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "read" }) }).catch(() => {});
  }

  async function send() {
    const text = draft.trim();
    if (!text || busy || !clientId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/plan-notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId, text }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.note) { setNotes((prev) => [d.note as PlanNote, ...(prev ?? [])]); setDraft(""); setEmojiOpen(false); }
      else setError(d.error ?? "La note n'a pas pu être envoyée.");
    } catch {
      setError("Pas de connexion. Réessaie.");
    }
    setBusy(false);
  }

  async function archive(id: string) {
    const before = notes;
    const now = new Date().toISOString();
    setNotes((prev) => (prev ?? []).map((n) => (n.id === id ? { ...n, archived_at: now } : n)));
    const res = await fetch("/api/plan-notes", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, action: "archive" }),
    }).catch(() => null);
    if (!res?.ok) { setNotes(before); setError("Archivage impossible. Réessaie."); }
  }

  const NoteCard = ({ n, canArchive }: { n: PlanNote; canArchive: boolean }) => {
    const fresh = freshIds.has(n.id);
    return (
      <article className={`rounded-2xl border p-3 ${fresh ? "border-accent/60 bg-accent/10" : "border-line bg-surface2"}`}>
        <div className="flex items-center gap-2">
          <time dateTime={n.created_at} className="flex-1 text-xs font-black text-accent">
            {fmtStamp(n.created_at)}
            {fresh && <span className="ml-2 rounded-full bg-accent px-2 py-px text-[10px] text-[#1a1500]">Nouveau</span>}
          </time>
          {canArchive && (
            <button onClick={() => archive(n.id)} className="shrink-0 rounded-lg bg-surface px-2.5 py-1 text-xs font-bold">
              Archiver
            </button>
          )}
        </div>
        <p className="mt-1.5 whitespace-pre-wrap break-words text-sm">{n.body}</p>
        {coachView && !n.archived_at && (
          <p className="mt-1.5 text-[11px] text-dim">
            {n.read_at ? `✓✓ Lue le ${fmtStamp(n.read_at)}` : "Pas encore lue"}
          </p>
        )}
      </article>
    );
  };

  const authorName = active[0]?.author_name?.split(/\s+/)[0];

  return (
    <>
      <div className="mx-1 w-px self-stretch bg-line" />
      <button
        onClick={openSheet}
        title="Notes du coach"
        aria-label={`Notes du coach${unread ? ` : ${unread} nouvelle${unread > 1 ? "s" : ""}` : active.length ? ` (${active.length})` : ""}`}
        className={`relative grid w-10 shrink-0 touch-manipulation place-items-center rounded-full transition ${
          unread
            ? "nmry-note-blink bg-gradient-to-br from-[#ffc53d] to-[#ff9f00] text-[#1a1500]"
            : active.length ? "text-accent" : "text-dim"
        }`}
      >
        <Icon />
        {/* Pastille = notes NON LUES du sportif uniquement (le coach n'a pas de compteur : ce n'est pas une alerte). */}
        {unread > 0 && (
          <span className="absolute -right-1 -top-1 grid h-[18px] min-w-[18px] place-items-center rounded-full border-2 border-surface bg-danger px-1 text-[10px] font-black text-white">
            {unread}
          </span>
        )}
      </button>

      {open && mounted && createPortal(
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
          onClick={(e) => e.target === e.currentTarget && setOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="plan-notes-title"
            className="flex max-h-[88vh] w-full max-w-lg flex-col rounded-t-3xl border-t border-line bg-surface p-5 sm:rounded-3xl sm:border"
          >
            <div className="flex shrink-0 items-start gap-3">
              <span className="mt-0.5 text-accent"><Icon size={20} /></span>
              <div className="min-w-0 flex-1">
                <h2 id="plan-notes-title" className="text-lg font-black">
                  {coachView ? `Notes du coach pour ${firstName}` : `Notes du coach${authorName ? ` · ${authorName}` : ""}`}
                </h2>
                <p className="text-xs text-dim">
                  {coachView ? `${firstName} les lit, sans pouvoir répondre ni modifier.` : "À garder en tête pour ta programmation."}
                </p>
              </div>
              <button onClick={() => setOpen(false)} aria-label="Fermer" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-surface2 text-dim">
                <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            </div>

            {coachView && (
              <div className="mt-4 shrink-0 space-y-2">
                <div className="relative">
                <textarea
                  ref={draftRef}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send(); }}
                  rows={3}
                  maxLength={2000}
                  aria-label="Nouvelle note"
                  placeholder="Cette semaine, on remplace les fentes par du step-up."
                  className="w-full resize-none !pb-10"
                />
                <button
                  type="button"
                  onClick={() => setEmojiOpen((o) => !o)}
                  aria-label={emojiOpen ? "Fermer les emojis" : "Ajouter un emoji"}
                  aria-expanded={emojiOpen}
                  className={`absolute bottom-1.5 left-1.5 grid h-9 w-9 place-items-center rounded-full ${emojiOpen ? "bg-accent/15 text-accent" : "text-dim"}`}
                >
                  <svg aria-hidden width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01" /></svg>
                </button>
                </div>
                {emojiOpen && (
                  <div role="group" aria-label="Emojis" className="grid grid-cols-8 gap-0.5 rounded-2xl bg-surface2 p-1.5">
                    {COMPOSER_EMOJIS.map((e) => (
                      <button
                        key={e}
                        type="button"
                        onClick={() => insertEmoji(e)}
                        aria-label={`Ajouter ${e}`}
                        className="grid h-9 place-items-center rounded-xl text-[20px] transition hover:bg-surface active:scale-90"
                      >
                        {e}
                      </button>
                    ))}
                  </div>
                )}
                <button
                  onClick={send}
                  disabled={!draft.trim() || busy}
                  className="w-full rounded-xl bg-gradient-to-br from-[#ffc53d] to-[#ff9f00] py-2.5 text-sm font-black text-[#1a1500] disabled:opacity-40"
                >
                  {busy ? "Envoi…" : `Envoyer à ${firstName}`}
                </button>
              </div>
            )}
            {error && <p role="alert" className="mt-2 shrink-0 text-xs font-semibold text-danger">{error}</p>}

            <div className="-mx-1 mt-4 min-h-0 flex-1 space-y-2 overflow-y-auto px-1 pb-1">
              {notes === null && <p className="py-6 text-center text-sm text-dim">Chargement…</p>}
              {notes !== null && active.length === 0 && !error && (
                <p className="py-6 text-center text-sm text-dim">
                  {coachView ? `Aucune note en cours pour ${firstName}.` : "Aucune note de ton coach pour l'instant."}
                </p>
              )}
              {active.map((n) => <NoteCard key={n.id} n={n} canArchive={coachView} />)}

              {coachView && archived.length > 0 && (
                <div className="pt-2">
                  <button
                    onClick={() => setShowArchived((v) => !v)}
                    aria-expanded={showArchived}
                    className="flex items-center gap-1.5 text-xs font-black text-dim"
                  >
                    Archivées ({archived.length})
                    <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className={showArchived ? "rotate-180" : ""}><path d="m6 9 6 6 6-6" /></svg>
                  </button>
                  {showArchived && (
                    <div className="mt-2 space-y-2 opacity-70">
                      {archived.map((n) => <NoteCard key={n.id} n={n} canArchive={false} />)}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
