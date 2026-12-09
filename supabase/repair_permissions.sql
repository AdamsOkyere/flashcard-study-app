-- Run this in the SQL Editor for the same Supabase project used by the app.
-- These SQL grants let signed-in requests reach the tables; RLS still filters
-- every row. Do not disable RLS or grant table access to anon.

grant usage on schema public to authenticated;
grant select, insert, update, delete on table public.decks, public.flashcards to authenticated;
grant select on table public.review_events to authenticated;
revoke insert, update, delete on table public.review_events from anon, authenticated;
grant execute on function public.submit_flashcard_review(uuid, integer) to authenticated;

-- Confirm table permissions and RLS are enabled after applying the grants.
select
  table_name,
  has_table_privilege('authenticated', format('public.%I', table_name), 'select') as can_select,
  has_table_privilege('authenticated', format('public.%I', table_name), 'insert') as can_insert,
  has_table_privilege('authenticated', format('public.%I', table_name), 'update') as can_update,
  has_table_privilege('authenticated', format('public.%I', table_name), 'delete') as can_delete,
  coalesce((
    select c.relrowsecurity
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = table_name
  ), false) as rls_enabled
from (values ('decks'), ('flashcards'), ('review_events')) as tables(table_name);
