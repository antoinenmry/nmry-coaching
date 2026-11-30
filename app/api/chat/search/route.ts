import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isPausedClient, pausedResponse } from "@/lib/apiAuth";
import { rateLimit } from "@/lib/rateLimit";
import { foldText, searchTerms, snippetAround } from "@/lib/search";

const MAX_RESULTS = 40;
const BATCH = 1000;
const MAX_SCANNED = 6000;

/**
 * GET /api/chat/search?q=…[&clientId=…]
 * Recherche par mots-clés dans les messages (tous les mots, accents et majuscules ignorés),
 * du plus récent au plus ancien. Sportif : sa conversation. Coach : ses sportifs
 * (ou un seul avec clientId). Admin : tous les sportifs.
 */
export async function GET(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (await isPausedClient(user.id)) return pausedResponse();
  if (!rateLimit(`chat-search:${user.id}`, 60, 60_000).ok) {
    return NextResponse.json({ error: "Trop de recherches, réessaie dans un instant" }, { status: 429 });
  }

  const q = (req.nextUrl.searchParams.get("q") ?? "").slice(0, 100);
  const terms = searchTerms(q);
  if (terms.length === 0 || terms.join("").length < 2) return NextResponse.json({ results: [] });

  const admin = createAdminClient();
  const { data: me } = await admin.from("profiles").select("role").eq("id", user.id).maybeSingle();
  const role = (me as { role?: string } | null)?.role ?? "client";

  let clientIds: string[];
  if (role === "coach") {
    const { data } = await admin.from("coach_client").select("client_id").eq("coach_id", user.id);
    clientIds = ((data as { client_id: string }[] | null) ?? []).map(r => r.client_id);
  } else if (role === "admin") {
    const { data } = await admin.from("profiles").select("id").eq("role", "client");
    clientIds = ((data as { id: string }[] | null) ?? []).map(r => r.id);
  } else {
    clientIds = [user.id];
  }
  const only = req.nextUrl.searchParams.get("clientId");
  if (only && role !== "client") clientIds = clientIds.filter(id => id === only);
  if (clientIds.length === 0) return NextResponse.json({ results: [] });

  // Le texte est comparé sans accents côté serveur : on parcourt les messages par lots.
  type Row = { id: string; client_id: string; sender_id: string; sender_name: string | null; body: string | null; created_at: string };
  const results: { id: string; clientId: string; senderName: string; isMine: boolean; snippet: string; createdAt: string }[] = [];
  let before: string | null = null;
  for (let scanned = 0; scanned < MAX_SCANNED && results.length < MAX_RESULTS; scanned += BATCH) {
    let query = admin
      .from("chat_messages")
      .select("id,client_id,sender_id,sender_name,body,created_at")
      .in("client_id", clientIds)
      .not("body", "is", null)
      .neq("body", "")
      .order("created_at", { ascending: false })
      .limit(BATCH);
    if (before) query = query.lt("created_at", before);
    const { data, error } = await query;
    if (error) return NextResponse.json({ error: "Recherche impossible" }, { status: 500 });
    const rows = (data as Row[] | null) ?? [];
    for (const r of rows) {
      const body = r.body ?? "";
      const folded = foldText(body);
      if (!terms.every(t => folded.includes(t))) continue;
      results.push({
        id: r.id,
        clientId: r.client_id,
        senderName: r.sender_name ?? "",
        isMine: r.sender_id === user.id,
        snippet: snippetAround(body, terms),
        createdAt: r.created_at,
      });
      if (results.length >= MAX_RESULTS) break;
    }
    if (rows.length < BATCH) break;
    before = rows[rows.length - 1].created_at;
  }

  return NextResponse.json({ results });
}
