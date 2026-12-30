-- =========================================================================
-- Filet de sécurité des dossiers sportifs (app_state)
-- À coller dans : Supabase → SQL Editor → New query → Run. Ré-exécutable sans danger.
--
-- Pourquoi : le 23/12/2026, le dossier de Kevin Evano a été remplacé par un dossier vide
-- (lecture ratée côté app, puis sauvegarde par-dessus). Les sauvegardes Supabase ne
-- remontent qu'à 7 jours : rien n'a pu être récupéré.
--
-- Ce script ne modifie AUCUNE donnée existante. Il ajoute :
--   1. la table app_state_history : copie de l'ancienne version d'un dossier, au plus
--      une par heure et par sportif, effacée au bout de 30 jours et avec le compte ;
--   2. un garde-fou : la base refuse une sauvegarde qui ferait passer un dossier
--      d'au moins 5 séances à 0 séance d'un coup (aucune fonction de l'app ne fait ça :
--      les séances se suppriment une par une).
--
-- Tout retirer (les dossiers ne sont pas touchés) :
--   drop trigger if exists app_state_guard_trg on public.app_state;
--   drop trigger if exists app_state_history_trg on public.app_state;
--   drop function if exists public.app_state_guard();
--   drop function if exists public.app_state_keep_history();
--   drop table if exists public.app_state_history;
-- =========================================================================

-- Tout ou rien : si une ligne échoue, rien n'est créé.
begin;

-- 1) Table des anciennes versions -----------------------------------------
create table if not exists public.app_state_history (
  id        bigint generated always as identity primary key,
  user_id   uuid not null references auth.users on delete cascade,
  data      jsonb not null,
  saved_at  timestamptz not null default now(),
  seances   int not null default 0  -- nombre de séances, pour choisir la bonne version d'un coup d'œil
);
create index if not exists app_state_history_user_idx on public.app_state_history (user_id, saved_at desc);
create index if not exists app_state_history_saved_idx on public.app_state_history (saved_at);

-- Fermée à l'app : RLS active sans aucune policy + aucun droit pour les rôles du navigateur.
-- Seuls le serveur (service role) et le SQL Editor peuvent la lire.
alter table public.app_state_history enable row level security;
revoke all on table public.app_state_history from anon, authenticated, public;

-- 2) Copie de l'ancienne version, au plus une fois par heure et par sportif --
create or replace function public.app_state_keep_history()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.data is distinct from new.data
     and old.data <> '{}'::jsonb
     and not exists (
       select 1 from public.app_state_history h
       where h.user_id = old.user_id and h.saved_at > now() - interval '1 hour'
     )
  then
    insert into public.app_state_history (user_id, data, seances)
    values (
      old.user_id,
      old.data,
      case when jsonb_typeof(old.data->'sessions') = 'array'
           then jsonb_array_length(old.data->'sessions') else 0 end
    );
    -- Purge des copies de plus de 30 jours (tous sportifs).
    delete from public.app_state_history where saved_at < now() - interval '30 days';
  end if;
  return null; -- trigger AFTER : la valeur de retour est ignorée
end;
$$;
revoke all on function public.app_state_keep_history() from anon, authenticated, public;

drop trigger if exists app_state_history_trg on public.app_state;
create trigger app_state_history_trg
  after update on public.app_state
  for each row execute function public.app_state_keep_history();

-- 3) Garde-fou : refuser qu'un dossier rempli soit vidé d'un coup -------------
--    Pour vider volontairement un dossier depuis le SQL Editor, lancer ensemble :
--      begin; set local nmry.autoriser_vidage = 'on'; update public.app_state set ... ; commit;
create or replace function public.app_state_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  avant int := case when jsonb_typeof(old.data->'sessions') = 'array'
                    then jsonb_array_length(old.data->'sessions') else 0 end;
  apres int := case when jsonb_typeof(new.data->'sessions') = 'array'
                    then jsonb_array_length(new.data->'sessions') else 0 end;
begin
  if avant >= 5 and apres = 0
     and coalesce(current_setting('nmry.autoriser_vidage', true), '') <> 'on'
  then
    raise exception 'Sauvegarde refusée : le dossier passerait de % séances à 0 (protection contre l''effacement).', avant
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function public.app_state_guard() from anon, authenticated, public;

drop trigger if exists app_state_guard_trg on public.app_state;
create trigger app_state_guard_trg
  before update on public.app_state
  for each row execute function public.app_state_guard();

commit;

-- =========================================================================
-- RESTAURER UN DOSSIER (exemple) :
--   1. Voir les versions :
--      select id, saved_at, seances, data->'profile'->>'name' as nom
--      from public.app_state_history
--      where user_id = '<id du sportif>' order by saved_at desc;
--   2. Remettre la version choisie :
--      update public.app_state a set data = h.data, updated_at = now()
--      from public.app_state_history h
--      where h.id = <id de la version> and a.user_id = h.user_id;
-- =========================================================================
