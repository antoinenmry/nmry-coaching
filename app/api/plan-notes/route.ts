import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isPausedClient, pausedResponse } from "@/lib/apiAuth";

/**
 * « Notes du coach » (Programmation) : le coach écrit, le sportif lit sans répondre ni modifier.
 * GET   /api/plan-notes[?clientId=…]       sportif : ses notes actives ; coach/admin : actives + archivées du sportif
 * POST  /api/plan-notes { clientId, text }  coach/admin : nouvelle note
 * PATCH /api/plan-notes { id, action: "archive" }  coach/admin : archiver (disparaît chez le sportif)
 * PATCH /api/plan-notes { action: "read" }  sportif : marque ses notes comme lues
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLS = "id, body, author_name, created_at, read_at, archived_at";
const MISSING = { error: "Notes indisponibles : lance supabase/plan-notes.sql." };
type Admin = ReturnType<typeof createAdminClient>;
const missingTable = (e: { code?: string } | null) => e?.code === "42P01" || e?.code === "PGRST205";

async function caller() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const admin = createAdminClient();
  const { data } = await admin.from("profiles").select("role, name").eq("id", user.id).maybeSingle();
  const p = data as { role?: string; name?: string } | null;
  return { user, admin, role: p?.role ?? "client", name: p?.name || user.email || "Coach" };
}

async function coaches(admin: Admin, c: { user: { id: string }; role: string }, clientId: string) {
  if (c.role === "admin") return true;
  if (c.role !== "coach") return false;
  const { data } = await admin.from("coach_client").select("client_id").eq("coach_id", c.user.id).eq("client_id", clientId).maybeSingle();
  return !!data;
}

export async function GET(req: NextRequest) {
  const c = await caller();
  if (!c) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const asked = req.nextUrl.searchParams.get("clientId");
  const isCoach = c.role === "coach" || c.role === "admin";

  if (!isCoach || !asked || asked === c.user.id) {
    if (await isPausedClient(c.user.id)) return pausedResponse();
    const { data, error } = await c.admin.from("plan_notes").select(COLS)
      .eq("client_id", c.user.id).is("archived_at", null).order("created_at", { ascending: false }).limit(100);
    if (error) return missingTable(error) ? NextResponse.json(MISSING, { status: 503 }) : NextResponse.json({ error: "Lecture impossible" }, { status: 500 });
    return NextResponse.json({ notes: data ?? [] });
  }

  if (!UUID_RE.test(asked)) return NextResponse.json({ error: "clientId invalide" }, { status: 400 });
  if (!(await coaches(c.admin, c, asked))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const { data, error } = await c.admin.from("plan_notes").select(COLS)
    .eq("client_id", asked).order("created_at", { ascending: false }).limit(200);
  if (error) return missingTable(error) ? NextResponse.json(MISSING, { status: 503 }) : NextResponse.json({ error: "Lecture impossible" }, { status: 500 });
  return NextResponse.json({ notes: data ?? [] });
}

export async function POST(req: NextRequest) {
  const c = await caller();
  if (!c) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const clientId = String(body?.clientId ?? "");
  const text = String(body?.text ?? "").trim();
  if (!UUID_RE.test(clientId)) return NextResponse.json({ error: "clientId invalide" }, { status: 400 });
  if (!text) return NextResponse.json({ error: "Note vide" }, { status: 400 });
  if (text.length > 2000) return NextResponse.json({ error: "Note trop longue (2 000 caractères max)." }, { status: 400 });
  if (clientId === c.user.id || !(await coaches(c.admin, c, clientId))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { data, error } = await c.admin.from("plan_notes")
    .insert({ client_id: clientId, author_id: c.user.id, author_name: c.name, body: text })
    .select(COLS).single();
  if (error) return missingTable(error) ? NextResponse.json(MISSING, { status: 503 }) : NextResponse.json({ error: "Enregistrement impossible" }, { status: 500 });
  return NextResponse.json({ note: data });
}

export async function PATCH(req: NextRequest) {
  const c = await caller();
  if (!c) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const now = new Date().toISOString();

  if (body?.action === "read") {
    if (await isPausedClient(c.user.id)) return pausedResponse();
    await c.admin.from("plan_notes").update({ read_at: now })
      .eq("client_id", c.user.id).is("read_at", null).is("archived_at", null);
    return NextResponse.json({ ok: true });
  }

  if (body?.action === "archive") {
    const id = String(body?.id ?? "");
    if (!UUID_RE.test(id)) return NextResponse.json({ error: "id invalide" }, { status: 400 });
    const { data: note } = await c.admin.from("plan_notes").select("client_id").eq("id", id).maybeSingle();
    if (!note) return NextResponse.json({ error: "Introuvable" }, { status: 404 });
    if (!(await coaches(c.admin, c, (note as { client_id: string }).client_id))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    await c.admin.from("plan_notes").update({ archived_at: now }).eq("id", id);
    return NextResponse.json({ ok: true, archivedAt: now });
  }

  return NextResponse.json({ error: "Action inconnue" }, { status: 400 });
}
