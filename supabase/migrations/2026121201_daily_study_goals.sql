-- Add account-level daily goals and review activity aggregation without
-- changing or removing existing decks, flashcards, or review records.

create table if not exists public.daily_study_goals (
  user_id uuid primary key references auth.users(id) on delete cascade,
  daily_target integer not null default 10 check (daily_target between 1 and 500),
  updated_at timestamptz not null default now()
);

alter table public.daily_study_goals enable row level security;

grant usage on schema public to authenticated;
grant select, insert, update on table public.daily_study_goals to authenticated;
revoke all on table public.daily_study_goals from anon, public;

drop policy if exists "Users can view their own daily study goal" on public.daily_study_goals;
create policy "Users can view their own daily study goal"
  on public.daily_study_goals for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "Users can create their own daily study goal" on public.daily_study_goals;
create policy "Users can create their own daily study goal"
  on public.daily_study_goals for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "Users can update their own daily study goal" on public.daily_study_goals;
create policy "Users can update their own daily study goal"
  on public.daily_study_goals for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create or replace function public.set_daily_study_goal_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.set_daily_study_goal_updated_at() from public, anon, authenticated;
drop trigger if exists set_daily_study_goal_updated_at on public.daily_study_goals;
create trigger set_daily_study_goal_updated_at
  before update on public.daily_study_goals
  for each row execute function public.set_daily_study_goal_updated_at();

-- This SECURITY INVOKER function respects review_events RLS. Dates use UTC to
-- match the app's existing review scheduling and daily activity conventions.
create or replace function public.get_daily_study_activity()
returns table (study_date date, review_count bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select (events.reviewed_at at time zone 'UTC')::date, count(*)::bigint
  from public.review_events as events
  where events.user_id = (select auth.uid())
  group by (events.reviewed_at at time zone 'UTC')::date
  order by (events.reviewed_at at time zone 'UTC')::date
$$;

revoke all on function public.get_daily_study_activity() from public, anon;
grant execute on function public.get_daily_study_activity() to authenticated;
