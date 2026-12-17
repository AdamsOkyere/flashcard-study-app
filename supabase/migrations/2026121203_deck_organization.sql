-- Add account-owned subjects and tags without changing existing deck/card rows.
create table if not exists public.subjects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  created_at timestamptz not null default now()
);

create table if not exists public.tags (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  created_at timestamptz not null default now()
);

create unique index if not exists subjects_user_name_unique_idx
  on public.subjects(user_id, lower(btrim(name)));
create unique index if not exists tags_user_name_unique_idx
  on public.tags(user_id, lower(btrim(name)));
create index if not exists subjects_user_name_idx on public.subjects(user_id, name);
create index if not exists tags_user_name_idx on public.tags(user_id, name);

alter table public.decks
  add column if not exists subject_id uuid references public.subjects(id) on delete set null;
alter table public.decks
  add column if not exists difficulty text not null default 'unspecified';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'decks_difficulty_check'
      and conrelid = 'public.decks'::regclass
  ) then
    alter table public.decks
      add constraint decks_difficulty_check
      check (difficulty in ('unspecified', 'beginner', 'intermediate', 'advanced'));
  end if;
end
$$;

create index if not exists decks_user_subject_difficulty_idx
  on public.decks(user_id, subject_id, difficulty);

create table if not exists public.deck_tags (
  deck_id uuid not null references public.decks(id) on delete cascade,
  tag_id uuid not null references public.tags(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (deck_id, tag_id)
);

create index if not exists deck_tags_tag_deck_idx on public.deck_tags(tag_id, deck_id);

alter table public.subjects enable row level security;
alter table public.tags enable row level security;
alter table public.deck_tags enable row level security;

grant usage on schema public to authenticated;
grant select, insert, update, delete on table public.subjects, public.tags to authenticated;
grant select, insert, delete on table public.deck_tags to authenticated;
revoke all on table public.subjects, public.tags, public.deck_tags from anon, public;
revoke update on table public.deck_tags from authenticated;

drop policy if exists "Users can view their own subjects" on public.subjects;
create policy "Users can view their own subjects"
  on public.subjects for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "Users can create their own subjects" on public.subjects;
create policy "Users can create their own subjects"
  on public.subjects for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "Users can update their own subjects" on public.subjects;
create policy "Users can update their own subjects"
  on public.subjects for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "Users can delete their own subjects" on public.subjects;
create policy "Users can delete their own subjects"
  on public.subjects for delete to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "Users can view their own tags" on public.tags;
create policy "Users can view their own tags"
  on public.tags for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "Users can create their own tags" on public.tags;
create policy "Users can create their own tags"
  on public.tags for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "Users can update their own tags" on public.tags;
create policy "Users can update their own tags"
  on public.tags for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "Users can delete their own tags" on public.tags;
create policy "Users can delete their own tags"
  on public.tags for delete to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "Users can view tags on their own decks" on public.deck_tags;
create policy "Users can view tags on their own decks"
  on public.deck_tags for select to authenticated
  using (
    exists (
      select 1 from public.decks d
      where d.id = deck_tags.deck_id and d.user_id = (select auth.uid())
    )
    and exists (
      select 1 from public.tags t
      where t.id = deck_tags.tag_id and t.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can add tags to their own decks" on public.deck_tags;
create policy "Users can add tags to their own decks"
  on public.deck_tags for insert to authenticated
  with check (
    exists (
      select 1 from public.decks d
      where d.id = deck_tags.deck_id and d.user_id = (select auth.uid())
    )
    and exists (
      select 1 from public.tags t
      where t.id = deck_tags.tag_id and t.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can remove tags from their own decks" on public.deck_tags;
create policy "Users can remove tags from their own decks"
  on public.deck_tags for delete to authenticated
  using (
    exists (
      select 1 from public.decks d
      where d.id = deck_tags.deck_id and d.user_id = (select auth.uid())
    )
    and exists (
      select 1 from public.tags t
      where t.id = deck_tags.tag_id and t.user_id = (select auth.uid())
    )
  );

-- A deck can only be assigned a subject owned by the same signed-in user.
drop policy if exists "Users can create their own decks" on public.decks;
create policy "Users can create their own decks"
  on public.decks for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (
      subject_id is null
      or exists (
        select 1 from public.subjects s
        where s.id = decks.subject_id and s.user_id = (select auth.uid())
      )
    )
  );

drop policy if exists "Users can update their own decks" on public.decks;
create policy "Users can update their own decks"
  on public.decks for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and (
      subject_id is null
      or exists (
        select 1 from public.subjects s
        where s.id = decks.subject_id and s.user_id = (select auth.uid())
      )
    )
  );

create or replace function public.get_deck_recent_activity()
returns table (deck_id uuid, last_reviewed_at timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  select d.id, max(activity.activity_at)
  from public.decks d
  left join (
    select f.deck_id, events.reviewed_at as activity_at
    from public.flashcards f
    join public.review_events events on events.flashcard_id = f.id
    where events.user_id = (select auth.uid())
    union all
    select attempts.deck_id, attempts.completed_at
    from public.quiz_attempts attempts
    where attempts.user_id = (select auth.uid())
  ) activity on activity.deck_id = d.id
  where d.user_id = (select auth.uid())
  group by d.id
$$;

revoke all on function public.get_deck_recent_activity() from public, anon;
grant execute on function public.get_deck_recent_activity() to authenticated;
