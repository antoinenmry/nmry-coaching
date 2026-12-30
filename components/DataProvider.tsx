"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useCallback,
} from "react";
import { useRouter } from "next/navigation";
import { produce, setAutoFreeze } from "immer";
import { createClient } from "@/lib/supabase/client";
import { AUTH_ENABLED } from "@/lib/config";
import {
  emptyState,
  type AppState,
  type ExerciseLibrary,
  type Profile,
  type Role,
  type TemplateLibrary,
} from "@/lib/types";
type Mode = "auth" | "local";

// immer : mutations via brouillon avec partage structurel (les sous-arbres non
// modifiés sont réutilisés) → fini le structuredClone intégral de l'état à chaque
// frappe. autoFreeze désactivé pour garder un comportement identique à avant
// (pas de gel des objets → aucune régression sur du code qui muterait l'état).
setAutoFreeze(false);

const LOCAL_KEY = "nmry-local-state";
const LOCAL_ROLE_KEY = "nmry-local-role";
const COACH_CLIENT_KEY = "nmry-coach-selected-client";
const LOCAL_PROFILE: Profile = { id: "local", email: "", name: "Moi", role: "client" };
const EMPTY_TEMPLATES: TemplateLibrary = { sessionTemplates: [], weekTemplates: [] };
// Sauvegarde différée : 2 s (au lieu de 500 ms) → bien moins d'écritures du blob
// app_state pendant l'édition (↓ Disk IO Supabase). + dédoublonnage : on ne
// réécrit pas un blob identique au dernier sauvegardé (cf. pushNow).
const SAVE_DEBOUNCE_MS = 2000;

function loadLocal(): AppState {
  if (typeof window === "undefined") return emptyState();
  try {
    return { ...emptyState(), ...JSON.parse(localStorage.getItem(LOCAL_KEY) || "{}") };
  } catch {
    return emptyState();
  }
}

function savedRole(): Role {
  if (typeof window === "undefined") return "client";
  const r = localStorage.getItem(LOCAL_ROLE_KEY);
  return r === "coach" || r === "client" || r === "admin" ? r : "client";
}

interface DataContextValue {
  me: Profile | null;
  state: AppState;
  update: (recipe: (draft: AppState) => void) => void;
  library: ExerciseLibrary;
  updateLibrary: (recipe: (draft: ExerciseLibrary) => void) => void;
  flushLibrary: () => Promise<void>;
  templates: TemplateLibrary;
  updateTemplates: (recipe: (draft: TemplateLibrary) => void) => void;
  loading: boolean;
  saving: boolean;
  /** true = la dernière tentative de sauvegarde a échoué (ex : hors ligne) et sera réessayée */
  syncError: boolean;
  activeUserId: string | null;
  clients: Profile[];
  /** Ajoute à la liste un sportif qui vient d'être accepté (visible sans recharger l'app). */
  addClient: (client: Profile) => void;
  switchClient: (userId: string) => Promise<void>;
  signOut: () => Promise<void>;
  role: Role;
  setRole: (r: Role) => void;
  previewAsClient: boolean;
  setPreviewAsClient: (v: boolean) => void;
  hasCoach: boolean; // false = client sans coach affecté (accès bloqué)
  paused: boolean;   // true = sportif mis en pause par son coach (accès bloqué)
  /** Coach : { [clientId]: ISOstring } — dernière notif programme par sportif */
  planNotifSentAt: Record<string, string>;
  /** Enregistre localement qu'une notif vient d'être envoyée (le serveur gère la persistence) */
  recordPlanNotif: (clientId: string) => void;
}

const DataContext = createContext<DataContextValue | null>(null);

export function useData() {
  const ctx = useContext(DataContext);
  if (!ctx) throw new Error("useData doit être utilisé dans <DataProvider>");
  return ctx;
}

export function DataProvider({ children }: { children: React.ReactNode }) {
  const supabase = createClient();
  const router = useRouter();

  const [mode, setMode] = useState<Mode>("local");
  const [me, setMe] = useState<Profile | null>(null);
  const [clients, setClients] = useState<Profile[]>([]);
  const [activeUserId, setActiveUserId] = useState<string | null>(null);
  const [state, setState] = useState<AppState>(emptyState());
  const [library, setLibraryState] = useState<ExerciseLibrary>(emptyState().library);
  const [templates, setTemplates] = useState<TemplateLibrary>(EMPTY_TEMPLATES);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncError, setSyncError] = useState(false);
  const [role, setRoleState] = useState<Role>("client");
  const [previewAsClient, setPreviewAsClient] = useState(false);
  const [hasCoach, setHasCoach] = useState(true); // optimiste par défaut
  const [paused, setPaused] = useState(false);
  const [planNotifSentAt, setPlanNotifSentAt] = useState<Record<string, string>>({});

  const setRole = useCallback((r: Role) => {
    setRoleState(r);
    if (typeof window !== "undefined") localStorage.setItem(LOCAL_ROLE_KEY, r);
  }, []);

  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const libraryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const templatesTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Nouvelle tentative programmée après un échec réseau (ex : mode avion) — cf. pushNow.
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Dédoublonnage des sauvegardes app_state : on mémorise le dernier blob écrit
  // (par profil) pour ne pas réécrire un état identique → ↓ Disk IO.
  const lastSavedJson = useRef<string | null>(null);
  // Profil dont la lecture en base a réussi : seul profil qu'on a le droit de réécrire.
  const loadedOkFor = useRef<string | null>(null);
  const lastSavedUserId = useRef<string | null>(null);
  const stateRef = useRef(state);
  const libraryRef = useRef(library);
  const templatesRef = useRef(templates);
  const activeRef = useRef(activeUserId);
  const modeRef = useRef(mode);
  const meRef = useRef(me);
  stateRef.current = state;
  libraryRef.current = library;
  templatesRef.current = templates;
  activeRef.current = activeUserId;
  modeRef.current = mode;
  meRef.current = me;

  // Le nom affiché dans les listes (sélecteur de sportif…) doit être celui du PROFIL
  // du sportif (app_state.profile.name, modifiable par lui), pas seulement celui saisi à
  // l'inscription (profiles.name) → sinon « Hugo » reste « Hugo » alors que son profil
  // dit « Hugo Dupont ». Requête légère : le seul champ name, pas le blob.
  const withProfileNames = useCallback(
    async (list: Profile[]): Promise<Profile[]> => {
      if (list.length === 0) return list;
      const { data } = await supabase
        .from("app_state")
        .select("user_id, name:data->profile->>name")
        .in("user_id", list.map((p) => p.id));
      const names = new Map(
        ((data ?? []) as { user_id: string; name: string | null }[])
          .filter((r) => r.name && r.name.trim())
          .map((r) => [r.user_id, r.name!.trim()]),
      );
      return list.map((p) => (names.has(p.id) ? { ...p, name: names.get(p.id)! } : p));
    },
    [supabase],
  );

  const loadStateFor = useCallback(
    async (userId: string) => {
      const { data, error } = await supabase
        .from("app_state")
        .select("data")
        .eq("user_id", userId)
        .maybeSingle();
      if (error || !data) {
        // ⚠️ Lecture ratée : NE PAS afficher un profil vide qu'une simple retouche réécrirait
        // par-dessus les vraies données (incident Kevin, 12/2026). Deux cas :
        //  - erreur (réseau, base saturée) ;
        //  - aucune ligne alors que chaque compte en a une dès l'inscription (trigger
        //    handle_new_user) : session pas encore revalidée, la RLS masque le dossier.
        // On bloque les sauvegardes de ce profil et on relit jusqu'à réussir.
        console.error(
          error ? "Chargement du profil impossible, nouvel essai programmé" : "Dossier introuvable (session pas prête ?), nouvel essai programmé",
          error,
        );
        loadedOkFor.current = null;
        setSyncError(true);
        setActiveUserId(userId);
        setState(emptyState());
        setTimeout(() => {
          if (activeRef.current === userId && loadedOkFor.current !== userId) void loadStateFor(userId);
        }, 4000);
        return;
      }
      const loaded = { ...emptyState(), ...(data?.data ?? {}) };
      // Nouveau compte : le blob app_state est vide, donc `profile.name` aussi.
      // On reprend le nom donné à l'inscription (table profiles) — sinon l'app
      // retombait sur le nom de l'utilisateur connecté (le coach voyait SON nom
      // sur la fiche de son sportif).
      if (!loaded.profile?.name) {
        const { data: prof } = await supabase
          .from("profiles")
          .select("name")
          .eq("id", userId)
          .maybeSingle();
        const signupName = ((prof as { name?: string } | null)?.name ?? "").trim();
        if (signupName) loaded.profile = { ...loaded.profile, name: signupName };
      }
      setActiveUserId(userId);
      setState(loaded);
      // Amorce le baseline : on vient de charger ce blob → ne pas le réécrire tel quel.
      lastSavedJson.current = JSON.stringify(loaded);
      lastSavedUserId.current = userId;
      loadedOkFor.current = userId;
      setSyncError(false);
    },
    [supabase],
  );

  useEffect(() => {
    // --- Mode local forcé (AUTH_ENABLED = false) ---
    if (!AUTH_ENABLED) {
      const local = loadLocal();
      setMode("local");
      setMe(LOCAL_PROFILE);
      setActiveUserId(LOCAL_PROFILE.id);
      setState(local);
      setLibraryState(local.library);
      setRoleState(savedRole());
      setLoading(false);
      return;
    }

    (async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      // --- Non connecté ---
      if (!user) {
        router.replace("/login");
        return;
      }

      // --- Compte Supabase ---
      setMode("auth");
      const { data: profile } = await supabase
        .from("profiles")
        .select("id,email,name,role,status,vacation_start,vacation_end")
        .eq("id", user.id)
        .maybeSingle();
      const myProfile: Profile =
        profile ?? { id: user.id, email: user.email ?? "", name: "", role: "client" };
      setMe(myProfile);
      setRoleState(myProfile.role);

      // Charger la bibliothèque globale (partagée entre tous les comptes)
      const { data: libRow } = await supabase
        .from("library_state")
        .select("data")
        .eq("id", 1)
        .maybeSingle();
      setLibraryState((libRow?.data as ExerciseLibrary | null) ?? emptyState().library);

      // Charger les templates (coach/admin uniquement — RLS bloque les clients)
      if (myProfile.role === "coach" || myProfile.role === "admin") {
        const res = await fetch("/api/templates");
        if (res.ok) setTemplates((await res.json()) as TemplateLibrary);
      }

      // Helper : charger planNotifSentAt depuis les préférences propres au coach
      const coachUserId = user.id;
      async function loadCoachPlanNotif() {
        const { data: ownRow } = await supabase
          .from("app_state").select("data").eq("user_id", coachUserId).maybeSingle();
        const ownPrefs = (ownRow?.data as Record<string,unknown> | null)?.preferences as Record<string,unknown> | undefined;
        if (ownPrefs?.planNotifSentAt) {
          setPlanNotifSentAt(ownPrefs.planNotifSentAt as Record<string, string>);
        }
      }

      if (myProfile.role === "admin") {
        // Admin : voit tous les profils (clients + coaches)
        const { data: all } = await supabase
          .from("profiles")
          .select("id,email,name,role,status,vacation_start,vacation_end")
          .order("created_at");
        const list = await withProfileNames((all ?? []) as Profile[]);
        setClients(list);
        const savedId = typeof window !== "undefined" ? localStorage.getItem(COACH_CLIENT_KEY) : null;
        const savedClient = savedId ? list.find((c) => c.id === savedId) : null;
        await Promise.all([
          loadStateFor(savedClient ? savedClient.id : user.id),
          loadCoachPlanNotif(),
        ]);
      } else if (myProfile.role === "coach") {
        // Coach : uniquement ses clients affectés
        const { data: assignments } = await supabase
          .from("coach_client")
          .select("client_id")
          .eq("coach_id", user.id);
        const assignedIds = (assignments ?? []).map((a: { client_id: string }) => a.client_id);
        let list: Profile[] = [];
        if (assignedIds.length > 0) {
          const { data: assigned } = await supabase
            .from("profiles")
            .select("id,email,name,role,status,vacation_start,vacation_end")
            .in("id", assignedIds)
            .order("created_at");
          list = await withProfileNames((assigned ?? []) as Profile[]);
        }
        setClients(list);
        const savedId = typeof window !== "undefined" ? localStorage.getItem(COACH_CLIENT_KEY) : null;
        const savedClient = savedId ? list.find((c) => c.id === savedId) : null;
        await Promise.all([
          loadStateFor(savedClient ? savedClient.id : user.id),
          loadCoachPlanNotif(),
        ]);
      } else {
        // Client : inscription validée = coach affecté (API, bypass RLS coach_client).
        // Fail-closed : en cas d'erreur on affiche l'écran d'attente, qui revérifie toutes les 15 s.
        let isPaused = false;
        try {
          const res = await fetch("/api/me/has-coach", { cache: "no-store" });
          const access = res.ok ? await res.json() : null;
          setHasCoach(!!access?.hasCoach);
          isPaused = !!access?.paused;
          setPaused(isPaused);
        } catch {
          setHasCoach(false);
        }
        if (isPaused) {
          // En pause : la RLS masque volontairement son dossier et seul l'écran « Accès en pause »
          // s'affiche (il recharge la page à la réactivation). Pas de lecture, sauvegardes bloquées.
          setActiveUserId(user.id);
          setState(emptyState());
        } else {
          await loadStateFor(user.id);
        }
      }
      setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pushNow = useCallback(async (expectedUserId?: string) => {
    const userId = activeRef.current;
    if (!userId) return;

    // ── Write-fence (anti-contamination) ──────────────────────────────────────
    // Si le profil actif a changé depuis la programmation de cette sauvegarde,
    // on l'abandonne : les données en mémoire (stateRef) appartiennent désormais
    // à un autre profil et ne doivent JAMAIS être écrites dans la ligne d'un tiers.
    if (expectedUserId && expectedUserId !== userId) return;

    if (modeRef.current !== "auth") {
      localStorage.setItem(LOCAL_KEY, JSON.stringify(stateRef.current));
      return;
    }

    // Profil pas (encore) lu correctement : ce qui est en mémoire est un état vide de
    // secours, l'écrire effacerait les vraies données en base.
    if (loadedOkFor.current !== userId) return;

    // Dédoublonnage : si le blob est identique à la dernière sauvegarde de CE
    // profil, on n'écrit rien → économie de Disk IO (ex. édition annulée, valeur
    // re-saisie à l'identique, effet qui déclenche update() sans réel changement).
    const json = JSON.stringify(stateRef.current);
    if (userId === lastSavedUserId.current && json === lastSavedJson.current) return;

    setSaving(true);
    const now = new Date().toISOString();
    const isCoachSaving = ["coach","admin"].includes(meRef.current?.role ?? "");
    try {
      const { error } = await supabase.from("app_state").upsert({
        user_id: userId,
        data: stateRef.current,
        updated_at: now,
        ...(isCoachSaving
          ? { updated_by_coach_at: now }
          : { updated_by_client_at: now }),
      });
      if (error) throw error;
      lastSavedJson.current = json;
      lastSavedUserId.current = userId;
      setSyncError(false);
    } catch (e) {
      // ⚠️ Panne réseau (ex : mode avion) : SANS ce catch+retry, l'erreur se
      // perdait silencieusement (aucun throw géré) et la modif locale n'était
      // JAMAIS réécrite → au prochain chargement, loadStateFor() récupère
      // l'ancien blob serveur et écrase l'édition faite hors-ligne, sur TOUS
      // les appareils. On retente donc automatiquement (5s) tant que ce
      // profil reste actif, + immédiatement au retour réseau (cf. listener
      // "online" plus bas) — jusqu'à ce que la sauvegarde aboutisse.
      // Refus du garde-fou en base (supabase/app-state-history.sql) : l'app allait vider un
      // dossier rempli. Ne pas réessayer : relire le dossier intact depuis la base.
      if ((e as { code?: string } | null)?.code === "P0001") {
        console.error("Sauvegarde refusée par la base (dossier vidé), rechargement", e);
        setSaving(false);
        if (activeRef.current === userId) await loadStateFor(userId);
        return;
      }
      console.error("Sauvegarde échouée, nouvelle tentative programmée", e);
      setSyncError(true);
      if (retryTimer.current) clearTimeout(retryTimer.current);
      retryTimer.current = setTimeout(() => pushNow(expectedUserId), 5000);
    }
    setSaving(false);
  }, [supabase, loadStateFor]);

  const pushLibraryNow = useCallback(async () => {
    if (modeRef.current !== "auth") return;
    const res = await fetch("/api/library", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(libraryRef.current),
    });
    if (!res.ok) console.error("Sauvegarde bibliothèque échouée", await res.text());
  }, []);

  const pushTemplatesNow = useCallback(async () => {
    if (modeRef.current !== "auth") return;
    const res = await fetch("/api/templates", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(templatesRef.current),
    });
    if (!res.ok) console.error("Sauvegarde templates échouée", await res.text());
  }, []);

  const update = useCallback(
    (recipe: (draft: AppState) => void) => {
      if (
        modeRef.current === "auth" &&
        meRef.current?.role === "client" &&
        activeRef.current !== meRef.current?.id
      ) {
        console.error("[NMRY] Écriture refusée : client ne peut modifier que ses propres données.");
        return;
      }
      setState((prev) => produce(prev, recipe));
      // On capture le profil actif au moment de l'édition : la sauvegarde différée
      // ne pourra s'écrire que dans CETTE ligne (cf. write-fence dans pushNow).
      const scheduledFor = activeRef.current ?? undefined;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => pushNow(scheduledFor), SAVE_DEBOUNCE_MS);
    },
    [pushNow],
  );

  const updateLibrary = useCallback(
    (recipe: (draft: ExerciseLibrary) => void) => {
      if (modeRef.current !== "auth") {
        update((s) => { recipe(s.library); });
        return;
      }
      setLibraryState((prev) => produce(prev, recipe));
      if (libraryTimer.current) clearTimeout(libraryTimer.current);
      libraryTimer.current = setTimeout(pushLibraryNow, SAVE_DEBOUNCE_MS);
    },
    [pushLibraryNow, update],
  );

  const updateTemplates = useCallback(
    (recipe: (draft: TemplateLibrary) => void) => {
      if (modeRef.current === "auth" && !["coach","admin"].includes(meRef.current?.role ?? "")) {
        console.error("[NMRY] Modification templates refusée : rôle insuffisant.");
        return;
      }
      setTemplates((prev) => produce(prev, recipe));
      if (templatesTimer.current) clearTimeout(templatesTimer.current);
      templatesTimer.current = setTimeout(pushTemplatesNow, SAVE_DEBOUNCE_MS);
    },
    [pushTemplatesNow],
  );

  // Filet de sécurité anti-perte de données (mode avion / coupure réseau / app mise en
  // arrière-plan) :
  // 1) dès que la connexion revient, on retente aussitôt la sauvegarde en attente
  //    (au lieu d'attendre le prochain debounce, qui ne se redéclenche que sur une
  //    NOUVELLE modification — s'il n'y en a pas, l'ancienne restait bloquée) ;
  // 2) quand l'onglet/app passe en arrière-plan (verrouillage tél., changement d'appli),
  //    on flushe immédiatement le debounce en attente plutôt que d'attendre 2s au risque
  //    que l'app soit tuée avant.
  useEffect(() => {
    function handleOnline() {
      if (modeRef.current === "auth" && activeRef.current) pushNow(activeRef.current);
    }
    function handleVisibility() {
      if (document.visibilityState === "hidden" && saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
        pushNow(activeRef.current ?? undefined);
      }
    }
    window.addEventListener("online", handleOnline);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener("online", handleOnline);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [pushNow]);

  const switchClient = useCallback(
    async (userId: string) => {
      // Flush la sauvegarde en attente du profil COURANT avant de charger le suivant :
      // ses données sont écrites dans SA ligne, puis on bascule. Ni perte, ni mélange.
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
        await pushNow(activeRef.current ?? undefined);
      }
      setLoading(true);
      if (typeof window !== "undefined") localStorage.setItem(COACH_CLIENT_KEY, userId);
      await loadStateFor(userId);
      setLoading(false);
      // Changer de sportif actif ne navigue pas vers une nouvelle page (même route,
      // juste un autre `activeUserId`) → le scroll restait où il était avant le switch.
      // Ex : /followup scrollé dans les messages d'un sportif, puis bascule vers un
      // autre → les onglets Messages/Santé/Bloc-notes du haut restaient masqués.
      if (typeof window !== "undefined") window.scrollTo({ top: 0 });
    },
    [loadStateFor, pushNow],
  );

  const signOut = useCallback(async () => {
    if (modeRef.current === "auth") await supabase.auth.signOut();
    router.replace("/login");
  }, [supabase, router]);

  const recordPlanNotif = useCallback((clientId: string) => {
    setPlanNotifSentAt((prev) => ({ ...prev, [clientId]: new Date().toISOString() }));
  }, []);

  function addClient(client: Profile) {
    setClients((prev) => (prev.some((c) => c.id === client.id) ? prev : [...prev, client]));
  }

  return (
    <DataContext.Provider
      value={{
        me, state, update,
        library, updateLibrary, flushLibrary: pushLibraryNow,
        templates, updateTemplates,
        loading, saving, syncError,
        activeUserId, clients, addClient, switchClient, signOut,
        role: previewAsClient ? "client" : role,
        setRole, previewAsClient, setPreviewAsClient,
        hasCoach, paused,
        planNotifSentAt, recordPlanNotif,
      }}
    >
      {children}
    </DataContext.Provider>
  );
}
