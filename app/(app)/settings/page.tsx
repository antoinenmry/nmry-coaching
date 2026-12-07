"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useData } from "@/components/DataProvider";
import { useTheme } from "@/components/ThemeProvider";
import { clampBgForTheme } from "@/lib/themeColor";
import NotifPrefsPanel from "@/components/NotifPrefsPanel";
import AnnouncementsManager from "@/components/AnnouncementsManager";
import SportsManager from "@/components/SportsManager";
import MyDataSection from "@/components/MyDataSection";
import { SIGNUP_REQUESTS_CHANGED, SignupRequestList, useSignupRequests } from "@/components/SignupRequests";
import { sportsOf } from "@/lib/sports";
import { COMPOSER_EMOJIS } from "@/lib/emojis";
import { canEditAnnouncements } from "@/lib/config";
import type { AthleteAdminData, AthleteStatus, AdminOverview, CoachWithClients, Profile } from "@/lib/types";

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  // Supabase peut retourner des timestamps sans indicateur de timezone → forcer UTC
  const normalized = /[Z+]/.test(iso.slice(10)) ? iso : iso.replace(" ", "T") + "Z";
  const d = new Date(normalized);
  const diffMs = Date.now() - d.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  const diffH = Math.floor(diffMs / 3_600_000);
  const diffDays = Math.floor(diffMs / 86_400_000);
  if (diffMin < 1) return "À l'instant";
  if (diffMin < 60) return `Il y a ${diffMin} min`;
  if (diffH < 24) return `Il y a ${diffH} h`;
  if (diffDays < 7) return `Il y a ${diffDays} jour${diffDays > 1 ? "s" : ""}`;
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString("fr-FR", { day: "numeric", month: "long", ...(sameYear ? {} : { year: "numeric" }) });
}

// ─── Ajout d'un sportif par le coach (invitation par mail) ───────────────────
function AddAthleteForm({ onAdded }: { onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok?: boolean } | null>(null);

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/coach/athletes/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ firstName, lastName, email }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        setMsg({ text: `Invitation envoyée à ${email.trim()}. Le sportif choisira son mot de passe depuis le mail.`, ok: true });
        setFirstName(""); setLastName(""); setEmail("");
        onAdded();
      } else {
        setMsg({ text: body.error ?? "L'invitation n'a pas pu être envoyée. Réessaie." });
      }
    } catch {
      setMsg({ text: "Pas de connexion. Réessaie." });
    }
    setBusy(false);
  }

  if (!open) {
    return (
      <div className="mb-3 space-y-2">
        <button
          onClick={() => { setOpen(true); setMsg(null); }}
          className="w-full rounded-2xl bg-gradient-to-br from-[#ffc53d] to-[#ff9f00] py-3 text-sm font-black text-[#1a1500]"
        >
          Ajouter un sportif
        </button>
        {msg?.ok && <p className="text-center text-[12.5px] font-semibold text-ok">{msg.text}</p>}
      </div>
    );
  }

  return (
    <form onSubmit={invite} className="mb-3 space-y-2.5 rounded-2xl border border-accent/40 bg-accent/5 p-4">
      <p className="text-sm font-semibold">Ajouter un sportif</p>
      <p className="text-[12px] text-dim">Il reçoit un mail pour choisir son mot de passe, et il est directement rattaché à toi.</p>
      <div className="grid grid-cols-2 gap-2">
        <input value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="Prénom" aria-label="Prénom" autoComplete="off" required />
        <input value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Nom" aria-label="Nom" autoComplete="off" required />
      </div>
      <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" aria-label="Email" autoComplete="off" required />
      {msg && !msg.ok && <p role="alert" className="text-[12.5px] font-semibold text-danger">{msg.text}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={() => setOpen(false)} className="flex-1 rounded-xl bg-surface2 py-2.5 text-sm font-bold">Annuler</button>
        <button
          type="submit"
          disabled={busy || !firstName.trim() || !lastName.trim() || !email.trim()}
          className="flex-1 rounded-xl bg-accent py-2.5 text-sm font-black text-[#1a1500] disabled:opacity-50"
        >
          {busy ? "Envoi…" : "Envoyer l'invitation"}
        </button>
      </div>
    </form>
  );
}

// ─── Vue Gestion des Profils ─────────────────────────────────────────────────
function AthletesManager() {
  const signupRequests = useSignupRequests();
  const [athletes, setAthletes] = useState<AthleteAdminData[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);

  const fetchAthletes = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await fetch("/api/coach/athletes");
      if (!res.ok) throw new Error(await res.text());
      setAthletes(await res.json());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAthletes();
    // Un sportif accepté rejoint la liste, sans écran de chargement.
    const refresh = () => {
      fetch("/api/coach/athletes")
        .then((r) => (r.ok ? r.json() : null))
        .then((list: AthleteAdminData[] | null) => { if (list) setAthletes(list); })
        .catch(() => {});
    };
    window.addEventListener(SIGNUP_REQUESTS_CHANGED, refresh);
    return () => window.removeEventListener(SIGNUP_REQUESTS_CHANGED, refresh);
  }, [fetchAthletes]);

  async function toggleStatus(id: string, current: AthleteStatus) {
    const athlete = athletes.find((a) => a.id === id);
    if (current === "active" && !window.confirm(
      `Mettre ${athlete?.name || "ce sportif"} en pause ? Il n'aura plus accès à rien dans l'appli jusqu'à ce que tu le réactives. Ses données sont conservées.`,
    )) return;
    setPendingAction(id + "-status");
    const next: AthleteStatus = current === "active" ? "inactive" : "active";
    await fetch(`/api/coach/athletes/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: next }),
    });
    setAthletes((prev) => prev.map((a) => a.id === id ? { ...a, status: next } : a));
    setPendingAction(null);
  }

  async function deleteAthlete(id: string) {
    setPendingAction(id + "-delete");
    const res = await fetch(`/api/coach/athletes/${id}`, { method: "DELETE" });
    if (res.ok) {
      setAthletes((prev) => prev.filter((a) => a.id !== id));
    } else {
      const body = await res.json().catch(() => ({}));
      alert(body.error ?? "Erreur lors de la suppression");
    }
    setDeletingId(null);
    setPendingAction(null);
  }

  if (loading) return <p className="py-6 text-center text-sm text-dim">Chargement des sportifs…</p>;
  if (error)   return <p className="py-6 text-center text-sm text-danger">Erreur : {error}</p>;

  return (
    <>
      <AddAthleteForm onAdded={fetchAthletes} />
      {athletes.length === 0 && signupRequests.requests.length === 0 && (
        <p className="py-6 text-center text-sm text-dim">Aucun sportif enregistré.</p>
      )}
      <div className="space-y-3">
        {athletes.map((a) => {
          const isActive = a.status === "active";
          return (
            <div
              key={a.id}
              className={`rounded-2xl border p-4 ${isActive ? "border-line bg-surface" : "border-danger/40 bg-danger/5"}`}
            >
              {/* En-tête : nom + badges */}
              <div className="mb-3 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{a.name || "—"}</p>
                  <p className="truncate text-[12px] text-dim">{a.email}</p>
                </div>
                <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                  {(() => {
                    const today = new Date().toISOString().slice(0, 10);
                    const onVacation = !!a.vacation_start && today >= a.vacation_start && (!a.vacation_end || today <= a.vacation_end);
                    return onVacation ? (
                      <span className="rounded-full bg-orange-500/20 px-2.5 py-1 text-[12px] font-bold text-orange-400">
                        🌴 Vacances
                      </span>
                    ) : null;
                  })()}
                  <span className={`rounded-full px-2.5 py-1 text-[12px] font-bold ${isActive ? "bg-ok/20 text-ok" : "bg-danger/15 text-danger"}`}>
                    {isActive ? "Actif" : "⏸ En pause"}
                  </span>
                </div>
              </div>

              {/* Métadonnées */}
              <div className="grid grid-cols-1 gap-1.5 rounded-xl bg-surface2 px-3 py-2.5 sm:grid-cols-3">
                <div>
                  <p className="text-[11px] font-semibold text-dim">Dernière connexion</p>
                  <p className="text-[12px]">{fmtDate(a.last_sign_in_at)}</p>
                </div>
                <div>
                  <p className="text-[11px] font-semibold text-dim">Modif. par le sportif</p>
                  <p className="text-[12px]">{fmtDate(a.updated_by_client_at)}</p>
                </div>
                <div>
                  <p className="text-[11px] font-semibold text-dim">Modif. par le coach</p>
                  <p className="text-[12px]">{fmtDate(a.updated_by_coach_at)}</p>
                </div>
              </div>

              {/* Actions : pause / réactivation, suppression */}
              <div className="mt-3 flex flex-wrap justify-end gap-2">
                <button
                  onClick={() => toggleStatus(a.id, a.status)}
                  disabled={pendingAction === a.id + "-status"}
                  className={`rounded-lg px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50 ${
                    isActive ? "bg-surface2 text-ink hover:bg-line" : "bg-ok/20 text-ok hover:bg-ok/30"
                  }`}
                >
                  {pendingAction === a.id + "-status" ? "…" : isActive ? "Mettre en pause" : "Réactiver l'accès"}
                </button>
                <button
                  onClick={() => setDeletingId(a.id)}
                  className="rounded-lg bg-danger/10 px-3 py-1.5 text-[12px] font-semibold text-danger hover:bg-danger/20"
                >
                  Supprimer le sportif
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Demandes d'inscription à valider */}
      {signupRequests.requests.length > 0 && (
        <div className="mt-4 rounded-2xl border border-accent/40 bg-accent/5 p-4">
          <p className="mb-1 text-sm font-semibold">
            Demandes d&apos;inscription ({signupRequests.requests.length})
          </p>
          <p className="mb-3 text-[12px] text-dim">
            Ces personnes n&apos;ont accès à rien tant que tu ne les as pas acceptées.
          </p>
          <SignupRequestList sr={signupRequests} />
        </div>
      )}

      {/* Modale confirmation suppression */}
      {deletingId && (() => {
        const target = athletes.find((a) => a.id === deletingId);
        return (
          <div
            className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
            onClick={(e) => e.target === e.currentTarget && setDeletingId(null)}
          >
            <div className="w-full max-w-sm rounded-t-3xl border-t border-line bg-surface p-5 sm:rounded-3xl sm:border">
              <h2 className="mb-2 text-lg font-bold text-danger">Supprimer le sportif ?</h2>
              <p className="mb-1 text-sm">
                <span className="font-semibold">{target?.name || target?.email}</span>
              </p>
              <p className="mb-5 text-sm text-dim">
                Cette action est <strong>irréversible</strong> : le compte, les données de planning,
                objectifs, suivi et records seront définitivement supprimés.
              </p>
              <div className="flex gap-3">
                <button
                  onClick={() => setDeletingId(null)}
                  className="flex-1 rounded-xl border border-line py-3 text-sm font-semibold"
                >
                  Annuler
                </button>
                <button
                  onClick={() => deleteAthlete(deletingId)}
                  disabled={!!pendingAction}
                  className="flex-1 rounded-xl bg-danger py-3 text-sm font-semibold text-white disabled:opacity-50"
                >
                  {pendingAction ? "Suppression…" : "Confirmer"}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </>
  );
}

// ─── Panneau Administration (admin uniquement) ────────────────────────────────
function AdminManager() {
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await fetch("/api/admin/overview");
      if (!res.ok) throw new Error(await res.text());
      setOverview(await res.json());
    } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function changeRole(userId: string, newRole: "client" | "coach") {
    setPending(userId + "-role");
    await fetch(`/api/coach/athletes/${userId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: newRole }),
    });
    await load();
    setPending(null);
  }

  async function unassign(clientId: string) {
    setPending(clientId + "-unassign");
    await fetch(`/api/admin/assignments/${clientId}`, { method: "DELETE" });
    await load();
    setPending(null);
  }

  async function refuse(clientId: string, label: string) {
    if (!window.confirm(`Refuser l'inscription de ${label} ? Son compte sera supprimé.`)) return;
    setPending(clientId + "-refuse");
    await fetch(`/api/coach/athletes/${clientId}`, { method: "DELETE" });
    await load();
    setPending(null);
  }

  async function assign(clientId: string, coachId: string) {
    setPending(clientId + "-assign");
    await fetch("/api/admin/assignments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientId, coachId }),
    });
    await load();
    setPending(null);
  }

  if (loading) return <p className="py-6 text-center text-sm text-dim">Chargement…</p>;
  if (error) return <p className="py-6 text-center text-sm text-danger">Erreur : {error}</p>;
  if (!overview) return null;

  const coaches = overview.coaches;
  const allCoaches = coaches.filter((c) => c.role === "coach" || c.role === "admin");

  return (
    <div className="space-y-4">
      {/* Coaches et leurs clients */}
      {coaches.map((coach) => (
        <div key={coach.id} className="rounded-2xl border border-line bg-surface2 p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate font-semibold">{coach.name || "—"}</p>
              <p className="truncate text-xs text-dim">{coach.email}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className={`rounded-full px-2.5 py-1 text-[12px] font-bold ${
                coach.role === "admin" ? "bg-[#a855f7]/20 text-[#a855f7]" : "bg-accent/20 text-accent"
              }`}>
                {coach.role === "admin" ? "Admin" : "Coach"}
              </span>
              {coach.role === "coach" && (
                <button
                  onClick={() => changeRole(coach.id, "client")}
                  disabled={!!pending}
                  className="rounded-lg bg-surface px-2.5 py-1 text-[12px] font-semibold text-dim hover:bg-danger/10 hover:text-danger"
                >
                  {pending === coach.id + "-role" ? "…" : "→ Client"}
                </button>
              )}
            </div>
          </div>

          {/* Clients affectés */}
          {coach.clients.length === 0 ? (
            <p className="text-sm text-dim">Aucun client affecté.</p>
          ) : (
            <div className="space-y-1.5">
              {coach.clients.map((client) => (
                <div key={client.id} className="flex items-center justify-between rounded-xl bg-surface px-3 py-2">
                  <div className="min-w-0">
                    <span className="text-sm font-medium">{client.name || client.email}</span>
                    {client.name && <span className="ml-2 text-xs text-dim">{client.email}</span>}
                  </div>
                  <button
                    onClick={() => unassign(client.id)}
                    disabled={!!pending}
                    className="shrink-0 text-[12px] text-dim hover:text-danger"
                  >
                    {pending === client.id + "-unassign" ? "…" : "✕"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}

      {/* Clients sans coach */}
      {overview.unassigned.length > 0 && (
        <div className="rounded-2xl border border-line p-4">
          <p className="mb-3 text-sm font-semibold text-dim">
            Demandes d&apos;inscription ({overview.unassigned.length})
          </p>
          <p className="mb-3 text-[12px] text-dim">Aucun accès tant qu&apos;un coach n&apos;est pas affecté.</p>
          <div className="space-y-2">
            {overview.unassigned.map((client) => (
              <div key={client.id} className="flex items-center justify-between gap-2 rounded-xl bg-surface px-3 py-2">
                <div className="min-w-0">
                  <span className="text-sm">{client.name || client.email}</span>
                  {client.name && <span className="ml-2 text-xs text-dim">{client.email}</span>}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <select
                    defaultValue=""
                    onChange={(e) => e.target.value && assign(client.id, e.target.value)}
                    disabled={!!pending}
                    className="rounded-lg border border-line bg-surface2 px-2 py-1 text-[12px]"
                  >
                    <option value="" disabled>Accepter et affecter à…</option>
                    {allCoaches.map((c) => (
                      <option key={c.id} value={c.id}>{c.name || c.email}</option>
                    ))}
                  </select>
                  <button
                    onClick={() => changeRole(client.id, "coach")}
                    disabled={!!pending}
                    className="rounded-lg bg-surface2 px-2.5 py-1 text-[12px] font-semibold text-dim hover:bg-accent/10 hover:text-accent"
                  >
                    {pending === client.id + "-role" ? "…" : "→ Coach"}
                  </button>
                  <button
                    onClick={() => refuse(client.id, client.name || client.email)}
                    disabled={!!pending}
                    className="rounded-lg bg-danger/10 px-2.5 py-1 text-[12px] font-semibold text-danger hover:bg-danger/20"
                  >
                    {pending === client.id + "-refuse" ? "…" : "Refuser"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Composer Broadcast ──────────────────────────────────────────────────────
function BroadcastComposer() {
  const { library } = useData();
  const allSports = sportsOf(library);
  const [sportsSel, setSportsSel] = useState<string[]>([]);
  const [msg, setMsg] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Emojis : les claviers d'ordinateur n'en ont pas (même grille que le chat).
  const [emojiOpen, setEmojiOpen] = useState(false);
  const msgRef = useRef<HTMLTextAreaElement>(null);
  function insertEmoji(e: string) {
    const el = msgRef.current;
    const start = el?.selectionStart ?? msg.length;
    const end = el?.selectionEnd ?? msg.length;
    setMsg((t) => t.slice(0, start) + e + t.slice(end));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(start + e.length, start + e.length); });
  }

  async function send() {
    if (!msg.trim()) return;
    setSending(true); setError(null); setSent(false);
    try {
      const res = await fetch("/api/broadcasts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: msg.trim(), expiresInHours: 24, ...(sportsSel.length ? { sports: sportsSel } : {}) }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? "Erreur inconnue");
      }
      setMsg("");
      setSportsSel([]);
      setEmojiOpen(false);
      setSent(true);
      setTimeout(() => setSent(false), 3000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="rounded-2xl border border-line bg-surface p-4">
      <h2 className="mb-1 font-bold">Message aux sportifs</h2>
      <p className="mb-3 text-[12px] text-dim">
        Envoie un message pop-up en temps réel, à tous tes sportifs ou à un ou plusieurs sports. Visible 24 h.
      </p>
      <div className="mb-3 flex flex-wrap gap-1.5">
        <button type="button" onClick={() => setSportsSel([])}
          className={`rounded-full border px-3 py-1.5 text-[12px] font-black ${sportsSel.length === 0 ? "border-transparent bg-gradient-to-br from-[#ffc53d] to-[#ff9f00] text-[#1a1500]" : "border-line bg-surface2 text-dim"}`}>Tous</button>
        {allSports.map((sp) => {
          const on = sportsSel.includes(sp);
          return (
            <button key={sp} type="button" onClick={() => setSportsSel((a) => (on ? a.filter((x) => x !== sp) : [...a, sp]))}
              className={`rounded-full border px-3 py-1.5 text-[12px] font-black ${on ? "border-transparent bg-gradient-to-br from-[#ffc53d] to-[#ff9f00] text-[#1a1500]" : "border-line bg-surface2 text-dim"}`}>{sp}</button>
          );
        })}
      </div>
      <div className="relative">
        <textarea
          ref={msgRef}
          value={msg}
          onChange={(e) => setMsg(e.target.value)}
          placeholder="Rappel séance, fermeture, annonce…"
          rows={3}
          maxLength={2000}
          className="w-full resize-none rounded-xl border border-line bg-surface2 p-3 !pb-10 text-sm outline-none focus:border-accent"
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
        <div role="group" aria-label="Emojis" className="mt-1.5 grid grid-cols-8 gap-0.5 rounded-2xl bg-surface2 p-1.5">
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
      {error && <p className="mt-1 text-xs text-danger">{error}</p>}
      <button
        onClick={send}
        disabled={sending || !msg.trim()}
        className="mt-2 w-full rounded-xl bg-accent py-2.5 font-semibold text-[#1a1500] transition disabled:opacity-40"
      >
        {sending ? "Envoi…" : sent ? "Envoyé !" : sportsSel.length ? `Envoyer : ${sportsSel.join(", ")}` : "Envoyer à tous les sportifs"}
      </button>
    </section>
  );
}

// ─── Page principale ──────────────────────────────────────────────────────────
export default function SettingsPage() {
  const { me, role, signOut, state, update } = useData();
  const { theme, setTheme, bgColor, setBgColor, resetBgColor } = useTheme();
  const [tab, setTab] = useState<"affichage" | "sportifs" | "admin">("affichage");
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    if (t === "sportifs") setTab("sportifs");
  }, []);

  // Mode vacances — dates de début/fin (null = pas en vacances)
  const [vacationStart, setVacationStart] = useState<string>("");
  const [vacationEnd, setVacationEnd] = useState<string>("");
  const [vacationLoaded, setVacationLoaded] = useState(false);
  const [vacationPending, setVacationPending] = useState(false);
  const [vacationOpen, setVacationOpen] = useState(false);

  // Charger l'état initial depuis profiles (via API)
  useEffect(() => {
    if (!me?.id || vacationLoaded) return;
    fetch("/api/me/vacation-status")
      .then((r) => r.ok ? r.json() : null)
      .then((d) => {
        if (d) {
          setVacationStart(d.vacationStart ?? "");
          setVacationEnd(d.vacationEnd ?? "");
          setVacationLoaded(true);
        }
      })
      .catch(() => { setVacationLoaded(true); });
  }, [me?.id, vacationLoaded]);

  // Calcul : est-on actuellement en vacances ?
  const todayStr = new Date().toISOString().slice(0, 10);
  const isCurrentlyOnVacation = !!vacationStart && todayStr >= vacationStart && (!vacationEnd || todayStr <= vacationEnd);

  async function saveVacation() {
    if (vacationPending || !vacationStart) return;
    setVacationPending(true);
    await fetch("/api/me/vacation", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vacationStart, vacationEnd: vacationEnd || null }),
    }).catch(() => {});
    setVacationPending(false);
  }

  async function clearVacation() {
    if (vacationPending) return;
    setVacationPending(true);
    const prevStart = vacationStart;
    const prevEnd = vacationEnd;
    setVacationStart("");
    setVacationEnd("");
    await fetch("/api/me/vacation", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vacationStart: null, vacationEnd: null }),
    }).catch(() => {
      setVacationStart(prevStart);
      setVacationEnd(prevEnd);
    });
    setVacationPending(false);
  }

  const isElevated = role === "coach" || role === "admin";

  // Définir les onglets selon le rôle
  const tabs = [
    { id: "affichage" as const, label: "Affichage" },
    ...(isElevated ? [{ id: "sportifs" as const, label: "Sportifs" }] : []),
    ...(role === "admin" ? [{ id: "admin" as const, label: "Admin" }] : []),
  ];

  return (
    <div className="space-y-4">

      {/* Compte — toujours visible */}
      <section className="rounded-2xl border border-line bg-surface p-4">
        <h2 className="mb-3 font-bold">Compte</h2>
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate font-semibold">{me?.name || me?.email}</p>
            <p className="truncate text-sm text-dim">{me?.email}</p>
          </div>
          <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
            <span className={`rounded-full px-2.5 py-1 text-sm font-bold ${
              role === "admin"  ? "bg-[#a855f7]/20 text-[#a855f7]" :
              role === "coach"  ? "bg-accent/20 text-accent" :
                                  "bg-accent2/20 text-accent2"
            }`}>
              {role === "admin" ? "Admin" : role === "coach" ? "Coach" : "Sportif"}
            </span>
            {isCurrentlyOnVacation && (
              <span className="rounded-full bg-orange-500/20 px-2.5 py-1 text-sm font-bold text-orange-400">
                🌴 En vacances
              </span>
            )}
          </div>
        </div>

        {/* Mode vacances — replié derrière un bouton « + » tant qu'aucune date n'est posée */}
        {!vacationStart && !vacationOpen ? (
          <button
            onClick={() => setVacationOpen(true)}
            className="mt-3 flex w-full items-center gap-2.5 rounded-xl border-[1.5px] border-line px-3 py-2.5 text-left text-[13px] font-bold text-dim"
          >
            <span aria-hidden className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-orange-500/15 text-[15px] leading-none">🌴</span>
            Ajouter des vacances
            <span aria-hidden className="ml-auto font-black text-orange-400">+</span>
          </button>
        ) : (
        <div className="mt-3 rounded-xl bg-surface2 px-3 py-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <p className="flex items-center gap-2 text-sm font-bold"><span aria-hidden className="text-base leading-none">🌴</span>Mode vacances</p>
            {vacationStart ? (
              <button
                onClick={() => { clearVacation(); setVacationOpen(false); }}
                disabled={vacationPending}
                className="text-[12px] text-dim hover:text-danger disabled:opacity-50"
              >
                Effacer
              </button>
            ) : (
              <button onClick={() => setVacationOpen(false)} className="text-[12px] text-dim">Annuler</button>
            )}
          </div>
          <p className="text-[12px] text-dim -mt-1">
            {isCurrentlyOnVacation
              ? `En vacances${vacationEnd ? ` jusqu'au ${new Date(vacationEnd + "T00:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "long" })}` : ""}`
              : vacationStart && !isCurrentlyOnVacation
              ? `Programmé du ${new Date(vacationStart + "T00:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "long" })}${vacationEnd ? ` au ${new Date(vacationEnd + "T00:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "long" })}` : ""}`
              : "Indique à ton coach que tu ne seras pas disponible"}
          </p>
          <div className="flex gap-2">
            <div className="flex-1">
              <p className="mb-1 text-[11px] font-semibold text-dim">Début</p>
              <input
                type="date"
                value={vacationStart}
                onChange={(e) => setVacationStart(e.target.value)}
                className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-orange-400"
              />
            </div>
            <div className="flex-1">
              <p className="mb-1 text-[11px] font-semibold text-dim">Fin (optionnel)</p>
              <input
                type="date"
                value={vacationEnd}
                min={vacationStart}
                onChange={(e) => setVacationEnd(e.target.value)}
                className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-orange-400"
              />
            </div>
          </div>
          <button
            onClick={saveVacation}
            disabled={vacationPending || !vacationStart}
            className="w-full rounded-xl bg-orange-500/20 py-2 text-sm font-semibold text-orange-400 hover:bg-orange-500/30 disabled:opacity-40 transition"
          >
            {vacationPending ? "Enregistrement…" : "Enregistrer les vacances"}
          </button>
        </div>
        )}

        <button
          onClick={signOut}
          className="mt-3 w-full rounded-xl bg-danger/15 py-2.5 font-semibold text-danger"
        >
          Déconnexion
        </button>
        <MyDataSection />
      </section>

      {/* Switch pleine largeur */}
      {tabs.length > 1 && (
        <div className="flex rounded-2xl bg-surface2 p-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex-1 rounded-xl py-2.5 text-sm font-semibold transition ${
                tab === t.id ? "bg-accent text-[#1a1500] shadow-sm" : "text-dim"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}

      {/* Onglet Affichage */}
      {tab === "affichage" && (
        <>
          <section className="rounded-2xl border border-line bg-surface p-4">
            <h2 className="mb-3 font-bold">Apparence</h2>
            <p className="mb-2 text-sm">Thème</p>
            <div className="flex rounded-xl bg-surface2 p-1" role="group" aria-label="Thème">
              {([
                { id: "dark", label: "Sombre" },
                { id: "light", label: "Clair" },
                { id: "aurora", label: "Aurora" },
              ] as const).map((t) => {
                // Aperçu du fond : la couleur réellement affichée pour ce thème.
                const swatch =
                  t.id === "aurora"
                    ? "radial-gradient(circle at 25% 30%, #7c3aed, transparent 60%), radial-gradient(circle at 80% 70%, #06b6d4, transparent 60%), #0b0d1a"
                    : clampBgForTheme(
                        theme === t.id ? bgColor : t.id === "dark" ? "#0f1115" : "#f4f5f7",
                        t.id,
                      );
                return (
                  <button
                    key={t.id}
                    onClick={() => setTheme(t.id)}
                    aria-pressed={theme === t.id}
                    className={`flex flex-1 items-center justify-center gap-2 rounded-lg py-2 text-sm font-bold transition ${
                      theme === t.id ? "bg-accent text-[#1a1500]" : "text-dim"
                    }`}
                  >
                    <span
                      aria-hidden
                      className="h-5 w-5 shrink-0 rounded-full border border-black/25 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.15)]"
                      style={{ background: swatch }}
                    />
                    {t.label}
                  </button>
                );
              })}
            </div>
            {isElevated && theme === "aurora" && (
              <p className="mt-3 text-[12px] text-dim">
                En Aurora, l&apos;aurore sert de fond : la couleur de fond personnalisée ne s&apos;applique pas.
              </p>
            )}
            {isElevated && theme !== "aurora" && (
              <>
                <hr className="my-3 border-line" />
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium">Couleur de fond</p>
                    <p className="text-[12px] text-dim">Différenciation visuelle coach / sportif</p>
                    {clampBgForTheme(bgColor, theme) !== bgColor && (
                      <p className="mt-0.5 text-[12px] text-dim">
                        Couleur {theme === "light" ? "éclaircie" : "assombrie"} à l&apos;affichage pour que le texte reste lisible.
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={bgColor}
                      onChange={(e) => setBgColor(e.target.value)}
                      className="h-9 w-12 cursor-pointer rounded-lg border border-line bg-surface2 p-1"
                    />
                    <button
                      onClick={resetBgColor}
                      className="rounded-lg bg-surface2 px-3 py-1.5 text-[12px] text-dim hover:text-ink"
                    >
                      Reset
                    </button>
                  </div>
                </div>
                {/* Presets de couleurs */}
                <div className="mt-2.5 flex gap-2">
                  {(theme === "dark"
                    ? ["#0f1115", "#0a0f1a", "#10091a", "#091510", "#150909", "#0f120a"]
                    : ["#f4f5f7", "#e8f0fe", "#f3e8ff", "#e8f5e9", "#fce8e6", "#fffde7"]
                  ).map((preset) => (
                    <button
                      key={preset}
                      onClick={() => setBgColor(preset)}
                      title={preset}
                      className="h-7 w-7 shrink-0 rounded-full border-2 transition"
                      style={{
                        background: preset,
                        borderColor: bgColor === preset ? "var(--color-accent)" : "var(--color-line)",
                      }}
                    />
                  ))}
                </div>
              </>
            )}
          </section>

          <section className="rounded-2xl border border-line bg-surface p-4">
            <div className="flex items-center gap-3">
              <span className="flex-1">
                <span className="block font-bold">Check-in du jour</span>
                <span className="block text-[12px] text-dim">Pop-up « Comment tu te sens ? » à la première ouverture de la journée</span>
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={state.preferences?.checkinDisabled !== true}
                onClick={() => update((d) => { d.preferences.checkinDisabled = d.preferences.checkinDisabled ? undefined : true; })}
                className={`relative h-[30px] w-[50px] shrink-0 rounded-full border transition ${state.preferences?.checkinDisabled !== true ? "border-transparent bg-gradient-to-br from-[#ffc53d] to-[#ff9f00]" : "border-line bg-line/60"}`}
              >
                <span className={`absolute top-[3px] h-[22px] w-[22px] rounded-full bg-white shadow transition-all ${state.preferences?.checkinDisabled !== true ? "left-[23px]" : "left-[3px]"}`} />
              </button>
            </div>
          </section>

          <section className="rounded-2xl border border-line bg-surface p-4">
            <h2 className="mb-3 font-bold">Notifications</h2>
            <NotifPrefsPanel />
          </section>

        </>
      )}

      {/* Onglet Sportifs */}
      {tab === "sportifs" && isElevated && (
        <>
          <BroadcastComposer />
          {canEditAnnouncements(me?.email) && <AnnouncementsManager />}
          {canEditAnnouncements(me?.email) && <SportsManager />}
          <a href="/library?tab=challenges" className="flex items-center justify-between rounded-2xl border border-line bg-surface p-4">
            <span>
              <span className="block font-bold">Défis et badges</span>
              <span className="block text-[12px] text-dim">Créer et modifier les défis que les sportifs débloquent.</span>
            </span>
            <span aria-hidden className="text-lg text-dim">›</span>
          </a>
          <section className="rounded-2xl border border-line bg-surface p-4">
            <AthletesManager />
          </section>
        </>
      )}

      {/* Onglet Admin */}
      {tab === "admin" && role === "admin" && (
        <section className="rounded-2xl border border-line bg-surface p-4">
          <AdminManager />
        </section>
      )}

    </div>
  );
}
