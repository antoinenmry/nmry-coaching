import { NextRequest, NextResponse } from "next/server";
import { isMediaPath, mediaProxyUrl } from "@/lib/media";
import { isPausedClient, pausedResponse } from "@/lib/apiAuth";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendPushToUser } from "@/lib/push";
import { getUserNotifPrefs } from "@/lib/notifPrefs";
import { insertChatMessage, rowToMessage, getCoachOf, type ChatRow, loadReplyPreviews } from "@/lib/chat";

/**
 * GET  /api/chat?clientId=…   → messages d'une conversation + participants
 * POST /api/chat              → envoyer un message { clientId?, text?, audioUrl?, isVoice?, isUrgent? }
 *
 * Conversation = couple (coach, sportif). Isolation stricte garantie en base.
 */

// Nombre de messages chargés par page (les plus récents). On remonte au besoin.
const PAGE_SIZE = 15;

/**
 * Résout nom + rôle des participants (client + coach) en 1 requête batchée.
 * ⚡ Les PHOTOS sont volontairement EXCLUES ici : elles sont base64 (parfois
 *    plusieurs Mo pour de vieux uploads) et alourdiraient le payload des
 *    messages. Elles sont chargées séparément via GET /api/chat/avatars,
 *    hors du chemin critique → les messages s'affichent sans les attendre.
 */
async function resolveParticipants(
  admin: ReturnType<typeof createAdminClient>,
  ids: string[],
) {
  const { data: profs } = await admin.from("profiles").select("id, name, role").in("id", ids);
  const profMap = new Map(
    (profs as { id: string; name?: string; role?: string }[] | null ?? []).map(p => [p.id, p]),
  );
  return (id: string) => ({
    id,
    name: profMap.get(id)?.name ?? "",
    role: profMap.get(id)?.role ?? "client",
  });
}

/** Chemin Storage sous le préfixe attendu, sans remontée de dossier. */
function isSafeStoragePath(path: unknown, prefix: string): boolean {
  return typeof path === "string" && path.startsWith(prefix) && !path.includes("..") && path.length < 300;
}

// ─── GET ────────────────────────────────────────────────────────────────────
export async function GET(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (await isPausedClient(user.id)) return pausedResponse();

  const admin = createAdminClient();
  const { data: me } = await admin.from("profiles").select("role").eq("id", user.id).maybeSingle();
  const myRole = (me as { role?: string } | null)?.role ?? "client";
  const isElevated = myRole === "coach" || myRole === "admin";

  // Déterminer le client de la conversation
  const paramClient = req.nextUrl.searchParams.get("clientId");
  const clientId = isElevated ? paramClient : user.id;
  if (!clientId) return NextResponse.json({ error: "clientId requis" }, { status: 400 });

  // Autorisation : soit c'est ma propre conversation, soit je suis le coach/admin du client
  if (clientId !== user.id) {
    if (!isElevated) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (myRole === "coach") {
      const { data: link } = await admin
        .from("coach_client").select("client_id")
        .eq("coach_id", user.id).eq("client_id", clientId).maybeSingle();
      if (!link) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
  }

  // Curseur de pagination : on charge les messages ANTÉRIEURS à `before` (created_at ISO).
  // Absent → première page (les plus récents).
  const before = req.nextUrl.searchParams.get("before");
  const isFirstPage = !before;
  // Recherche : `from` charge d'un coup tout ce qui sépare `before` du message trouvé (borné).
  const fromParam = req.nextUrl.searchParams.get("from");
  const from = before && fromParam && !Number.isNaN(Date.parse(fromParam)) ? fromParam : null;
  const pageSize = from ? 500 : PAGE_SIZE;

  // Charger une page : les N+1 plus récents (décroissant) pour détecter s'il en reste.
  // ⚡ On EXCLUT audio_url (vocaux base64, lourds) : il est chargé à la demande au play
  //    via GET /api/chat/audio?id=… → payload du chat très allégé.
  const BASE_COLS = "id,coach_id,client_id,sender_id,sender_name,body,is_voice,is_urgent,type,is_read,created_at,edited_at,attachment_url,attachment_type,attachment_path,reaction";
  const pageQuery = (cols: string) => {
    let q = admin.from("chat_messages").select(cols).eq("client_id", clientId)
      .order("created_at", { ascending: false }).limit(pageSize + 1);
    if (before) q = q.lt("created_at", before);
    if (from) q = q.gte("created_at", from);
    return q;
  };
  // reply_to n'existe qu'après chat-replies.sql : sans la colonne, on relit sans elle.
  const query = pageQuery(`${BASE_COLS},reply_to`).then(async (res) =>
    res.error?.code === "42703" ? await pageQuery(BASE_COLS) : res);

  // ⚡ Parallélisation : marquage lu (1ère page) + messages + résolution du coach.
  const [, { data: rows }, coachId] = await Promise.all([
    isFirstPage
      ? admin.from("chat_messages").update({ is_read: true })
          .eq("client_id", clientId).neq("sender_id", user.id).eq("is_read", false)
      : Promise.resolve(null),
    query,
    getCoachOf(admin, clientId),
  ]);

  const list = (rows as ChatRow[] | null) ?? [];
  // Avec `from`, on ignore s'il reste plus ancien : le bouton « messages précédents » reste proposé.
  const hasMore = from ? true : list.length > PAGE_SIZE;
  const page = list.slice(0, pageSize);

  // Défense en profondeur : écarter les messages dont l'expéditeur n'est pas
  // un participant légitime (client ou coach de la conversation).
  // Évite d'afficher des bulles parasites héritées d'une migration corrompue.
  const legitimateSenders = new Set([clientId, ...(coachId ? [coachId] : [])]);
  const safeRows = page.filter(r => legitimateSenders.has(r.sender_id));
  // Remettre en ordre chronologique croissant pour l'affichage.
  const messages = safeRows.reverse().map(rowToMessage);

  // Réponses : aperçu du message cité (même s'il est sur une page plus ancienne).
  const replyIds = messages.map(m => m.replyToId).filter((x): x is string => !!x);
  if (replyIds.length) {
    const previews = await loadReplyPreviews(admin, clientId, replyIds);
    for (const m of messages) {
      if (!m.replyToId) continue;
      m.reply = previews.get(m.replyToId) ?? { id: m.replyToId, text: "", kind: "text", missing: true };
    }
  }

  // Participants (avatars/noms) : utiles seulement à la première page.
  if (!isFirstPage) {
    return NextResponse.json({ messages, hasMore });
  }
  const build = await resolveParticipants(admin, [clientId, ...(coachId ? [coachId] : [])]);
  const client = build(clientId);
  const coach = coachId ? build(coachId) : null;

  return NextResponse.json({ messages, hasMore, participants: { client, coach } });
}

// ─── POST ───────────────────────────────────────────────────────────────────
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (await isPausedClient(user.id)) return pausedResponse();

  const admin = createAdminClient();
  const { data: me } = await admin.from("profiles").select("role, name").eq("id", user.id).maybeSingle();
  const myRole = (me as { role?: string } | null)?.role ?? "client";
  const myName = (me as { name?: string } | null)?.name || user.email || "Moi";
  const isElevated = myRole === "coach" || myRole === "admin";

  const body = await req.json().catch(() => ({}));
  const text: string = (body?.text ?? "").toString();
  const rawAudioUrl: string | undefined = body?.audioUrl;
  const isVoice = !!body?.isVoice;
  const isUrgent = !!body?.isUrgent;
  const rawAttachmentUrl: string | undefined = body?.attachmentUrl;
  const attachmentType: "image" | "video" | undefined = body?.attachmentType;
  const attachmentPath: string | undefined = body?.attachmentPath;
  const audioPath: string | undefined = body?.audioPath;
  const rawReplyTo = typeof body?.replyTo === "string" ? body.replyTo : undefined;
  // Les adresses des fichiers sont reconstruites ici à partir des chemins Storage (relais
  // authentifié) : une URL externe fournie par le navigateur n'est jamais enregistrée.
  const attachmentUrl = attachmentPath ? mediaProxyUrl(attachmentPath) : undefined;
  const audioUrl = audioPath
    ? mediaProxyUrl(audioPath)
    : typeof rawAudioUrl === "string" && rawAudioUrl.startsWith("data:audio/") && rawAudioUrl.length < 8_000_000
      ? rawAudioUrl
      : undefined;
  if (rawAttachmentUrl && !attachmentUrl) return NextResponse.json({ error: "Pièce jointe invalide" }, { status: 400 });
  if (attachmentPath !== undefined && attachmentType !== "image" && attachmentType !== "video") return NextResponse.json({ error: "Pièce jointe invalide" }, { status: 400 });
  if (attachmentPath !== undefined && !isMediaPath(attachmentPath)) return NextResponse.json({ error: "Pièce jointe invalide" }, { status: 400 });
  if (audioPath !== undefined && !isMediaPath(audioPath)) return NextResponse.json({ error: "Vocal invalide" }, { status: 400 });
  if (!text.trim() && !audioUrl && !attachmentUrl) {
    return NextResponse.json({ error: "Message vide" }, { status: 400 });
  }

  // Déterminer le client + coach de la conversation
  let clientId: string;
  if (isElevated) {
    clientId = body?.clientId;
    if (!clientId) return NextResponse.json({ error: "clientId requis" }, { status: 400 });
    if (myRole === "coach") {
      const { data: link } = await admin
        .from("coach_client").select("client_id")
        .eq("coach_id", user.id).eq("client_id", clientId).maybeSingle();
      if (!link) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
  } else {
    clientId = user.id;
  }

  // Chemins Storage : uniquement dans les dossiers de CETTE conversation / de l'expéditeur.
  // Sinon, en supprimant son propre message, on ferait effacer par le serveur le fichier
  // d'un autre (la suppression passe par le service role). Conventions d'upload :
  //   pièces jointes → chat/<clientId>/…   vocaux → <senderId>/…
  if (attachmentPath !== undefined && !isSafeStoragePath(attachmentPath, `chat/${clientId}/`)) {
    return NextResponse.json({ error: "Pièce jointe invalide" }, { status: 400 });
  }
  if (audioPath !== undefined && !isSafeStoragePath(audioPath, `${user.id}/`)) {
    return NextResponse.json({ error: "Vocal invalide" }, { status: 400 });
  }

  // Réponse : le message cité doit appartenir à CETTE conversation.
  let replyTo: string | undefined;
  if (rawReplyTo) {
    if (!/^[0-9a-f-]{36}$/i.test(rawReplyTo)) return NextResponse.json({ error: "Réponse invalide" }, { status: 400 });
    const { data: quoted } = await admin.from("chat_messages").select("id").eq("id", rawReplyTo).eq("client_id", clientId).maybeSingle();
    if (!quoted) return NextResponse.json({ error: "Message cité introuvable" }, { status: 400 });
    replyTo = rawReplyTo;
  }

  // coach_id = coach affecté au client (sinon, si l'envoyeur est élevé, lui-même)
  const assignedCoach = await getCoachOf(admin, clientId);
  const coachId = assignedCoach ?? (isElevated ? user.id : "");
  if (!coachId) {
    return NextResponse.json({ error: "Aucun coach affecté" }, { status: 400 });
  }

  const row = await insertChatMessage(admin, {
    coachId,
    clientId,
    senderId: user.id,
    senderName: myName,
    text: text.trim(),
    audioUrl,
    isVoice,
    isUrgent,
    attachmentUrl,
    attachmentType,
    attachmentPath,
    audioPath,
    replyTo,
  });
  if (!row) return NextResponse.json({ error: "Erreur d'enregistrement" }, { status: 500 });

  // ── Notifications push ──────────────────────────────────────────────────
  // Le nom de l'expéditeur est mis dans le TITRE (visible même écran verrouillé),
  // le corps du message dans le body — pas de répétition du nom.
  const notifBody = text.trim()
    ? text.trim().slice(0, 100)
    : attachmentUrl ? "📎 Pièce jointe" : isVoice ? "🎤 Message vocal" : "Nouveau message";
  const senderIsClient = user.id === clientId;
  if (senderIsClient) {
    // Sportif → coach. Si urgent, le push (+ email) est géré par /api/messages/urgent
    // appelé côté client → on évite le double push ici.
    if (!isUrgent) {
      sendPushToUser(coachId, {
        title: `💬 ${myName}`,
        body: notifBody,
        url: "/followup",
      }).catch(() => {});
    }
  } else {
    // Coach → sportif (respecte la préférence du sportif)
    const prefs = await getUserNotifPrefs(clientId);
    if (isUrgent) {
      // ⚠️ Message urgent DU COACH : il faut une notif urgente dédiée. Avant, le flag
      // `isUrgent` était ignoré dans ce sens (seul le cas sportif→coach déclenchait un
      // traitement urgent via /api/messages/urgent) → le sportif ne recevait qu'une notif
      // banale, voire rien s'il avait coupé les messages ordinaires. On la conditionne
      // désormais à la préférence dédiée `urgentMessage` (≠ `newMessage`), pour qu'une
      // urgence passe même si les notifs de messages courants sont désactivées.
      if (prefs.urgentMessage) {
        sendPushToUser(clientId, {
          title: `🚨 Message urgent — ${myName}`,
          body: notifBody,
          url: "/followup",
        }).catch(() => {});
      }
    } else if (prefs.newMessage) {
      sendPushToUser(clientId, {
        title: `💬 ${myName}`,
        body: notifBody,
        url: "/followup",
      }).catch(() => {});
    }
  }

  return NextResponse.json({ message: rowToMessage(row) });
}
