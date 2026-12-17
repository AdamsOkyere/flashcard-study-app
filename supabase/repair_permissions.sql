-- Run this in the SQL Editor for the same Supabase project used by the app.
-- These SQL grants let signed-in requests reach the tables; RLS still filters
-- every row. Do not disable RLS or grant table access to anon.
-- Run it after applying the schema and all migrations.

grant usage on schema public to authenticated;
grant select, insert, update, delete on table public.decks to authenticated;
grant select, insert, delete on table public.flashcards to authenticated;
revoke update on table public.flashcards from authenticated;
revoke update (next_review_date, ease_rating, review_count, good_easy_count)
  on table public.flashcards from authenticated;
grant update (front_text, back_text) on table public.flashcards to authenticated;
grant select on table public.review_events to authenticated;
revoke insert, update, delete on table public.review_events from anon, authenticated;
grant execute on function public.submit_flashcard_review(uuid, integer) to authenticated;

-- Reapply the least-privilege grants introduced by the additive migrations.
grant select, insert, update on table public.daily_study_goals to authenticated;
revoke all on table public.daily_study_goals from anon, public;
revoke all on function public.get_daily_study_activity() from public, anon;
grant execute on function public.get_daily_study_activity() to authenticated;

revoke all on table public.quiz_questions from anon, public, authenticated;
grant insert, update, delete on table public.quiz_questions to authenticated;
revoke all on table public.quiz_attempts from anon, public, authenticated;
grant select on table public.quiz_attempts to authenticated;
revoke all on table public.quiz_sessions from anon, public, authenticated;
revoke all on function public.start_quiz(uuid, integer) from public, anon;
revoke all on function public.submit_quiz_answer(uuid, uuid, text, text) from public, anon;
revoke all on function public.finish_quiz(uuid) from public, anon;
grant execute on function public.start_quiz(uuid, integer) to authenticated;
grant execute on function public.submit_quiz_answer(uuid, uuid, text, text) to authenticated;
grant execute on function public.finish_quiz(uuid) to authenticated;

grant select, insert, update, delete on table public.subjects, public.tags to authenticated;
grant select, insert, delete on table public.deck_tags to authenticated;
revoke update on table public.deck_tags from authenticated;
revoke all on table public.subjects, public.tags, public.deck_tags from anon, public;
revoke all on function public.get_deck_recent_activity() from public, anon;
grant execute on function public.get_deck_recent_activity() to authenticated;

-- Confirm table permissions and RLS are enabled after applying the grants.
select
  table_name,
  has_table_privilege('authenticated', format('public.%I', table_name), 'select') as can_select,
  has_table_privilege('authenticated', format('public.%I', table_name), 'insert') as can_insert,
  case
    when table_name = 'flashcards' then
      has_column_privilege('authenticated', 'public.flashcards', 'front_text', 'update')
      and has_column_privilege('authenticated', 'public.flashcards', 'back_text', 'update')
    else has_table_privilege('authenticated', format('public.%I', table_name), 'update')
  end as can_update,
  has_table_privilege('authenticated', format('public.%I', table_name), 'delete') as can_delete,
  coalesce((
    select c.relrowsecurity
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = table_name
  ), false) as rls_enabled
from (values
  ('decks'),
  ('flashcards'),
  ('review_events'),
  ('daily_study_goals'),
  ('quiz_questions'),
  ('quiz_attempts'),
  ('quiz_sessions'),
  ('subjects'),
  ('tags'),
  ('deck_tags')
) as tables(table_name);
