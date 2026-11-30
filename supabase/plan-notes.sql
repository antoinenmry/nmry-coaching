-- « Notes du coach » dans Programmation : écrites par le coach, lues par le sportif (sans réponse ni modification).
-- Aucune règle d'accès pour le navigateur : tout passe par /api/plan-notes (service role), qui vérifie
-- coach affecté / sportif concerné. Idempotent. Les notes partent avec le compte du sportif.
create table if not exists public.plan_notes (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references auth.users(id) on delete cascade,
  author_id   uuid references auth.users(id) on delete set null,
  author_name text,
  body        text not null check (char_length(body) between 1 and 2000),
  created_at  timestamptz not null default now(),
  read_at     timestamptz,
  archived_at timestamptz
);
create index if not exists plan_notes_client_idx on public.plan_notes (client_id, created_at desc);
alter table public.plan_notes enable row level security;
-- Volontairement AUCUNE policy.

-- Vérification : doit afficher « plan_notes | true ».
select relname, relrowsecurity from pg_class where relname = 'plan_notes';
