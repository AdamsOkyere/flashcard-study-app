-- Run this script in the Supabase SQL Editor for the project.
-- Supabase Auth owns user accounts; no separate public users table is needed.

create table if not exists public.decks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  created_at timestamptz not null default now()
);

create table if not exists public.flashcards (
  id uuid primary key default gen_random_uuid(),
  deck_id uuid not null references public.decks(id) on delete cascade,
  front_text text not null check (char_length(btrim(front_text)) between 1 and 1000),
  back_text text not null check (char_length(btrim(back_text)) between 1 and 3000),
  next_review_date date not null default current_date,
  ease_rating integer check (ease_rating between 1 and 4),
  review_count integer not null default 0 check (review_count >= 0),
  good_easy_count integer not null default 0 check (good_easy_count >= 0 and good_easy_count <= review_count),
  created_at timestamptz not null default now()
);

create table if not exists public.review_events (
  id uuid primary key default gen_random_uuid(),
  flashcard_id uuid not null references public.flashcards(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  rating integer not null check (rating between 1 and 4),
  reviewed_at timestamptz not null default now()
);

create index if not exists decks_user_id_idx on public.decks(user_id);
create index if not exists flashcards_deck_id_idx on public.flashcards(deck_id);
create index if not exists flashcards_due_idx on public.flashcards(deck_id, next_review_date);
create index if not exists review_events_user_reviewed_idx on public.review_events(user_id, reviewed_at desc);
create index if not exists review_events_card_idx on public.review_events(flashcard_id);

alter table public.decks enable row level security;
alter table public.flashcards enable row level security;
alter table public.review_events enable row level security;

-- SQL grants permit authenticated requests to reach the tables; RLS below still
-- limits which rows those requests can read or change.
grant usage on schema public to authenticated;
revoke all on table public.decks, public.flashcards, public.review_events from anon;
grant select, insert, update, delete on table public.decks to authenticated;
grant select, insert, delete on table public.flashcards to authenticated;
revoke update on table public.flashcards from authenticated;
revoke update (next_review_date, ease_rating, review_count, good_easy_count)
  on table public.flashcards from authenticated;
grant update (front_text, back_text) on table public.flashcards to authenticated;
grant select on table public.review_events to authenticated;
revoke insert, update, delete on table public.review_events from authenticated;

-- Deck policies: users can select, insert, update, and delete only their own decks.
drop policy if exists "Users can view their own decks" on public.decks;
create policy "Users can view their own decks"
  on public.decks for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "Users can create their own decks" on public.decks;
create policy "Users can create their own decks"
  on public.decks for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "Users can update their own decks" on public.decks;
create policy "Users can update their own decks"
  on public.decks for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "Users can delete their own decks" on public.decks;
create policy "Users can delete their own decks"
  on public.decks for delete to authenticated
  using (user_id = (select auth.uid()));

-- Card policies check ownership through the parent deck for every CRUD operation.
drop policy if exists "Users can view cards in their own decks" on public.flashcards;
create policy "Users can view cards in their own decks"
  on public.flashcards for select to authenticated
  using (exists (
    select 1 from public.decks d
    where d.id = flashcards.deck_id and d.user_id = (select auth.uid())
  ));

drop policy if exists "Users can create cards in their own decks" on public.flashcards;
create policy "Users can create cards in their own decks"
  on public.flashcards for insert to authenticated
  with check (exists (
    select 1 from public.decks d
    where d.id = flashcards.deck_id and d.user_id = (select auth.uid())
  ));

drop policy if exists "Users can update cards in their own decks" on public.flashcards;
create policy "Users can update cards in their own decks"
  on public.flashcards for update to authenticated
  using (exists (
    select 1 from public.decks d
    where d.id = flashcards.deck_id and d.user_id = (select auth.uid())
  ))
  with check (exists (
    select 1 from public.decks d
    where d.id = flashcards.deck_id and d.user_id = (select auth.uid())
  ));

drop policy if exists "Users can delete cards in their own decks" on public.flashcards;
create policy "Users can delete cards in their own decks"
  on public.flashcards for delete to authenticated
  using (exists (
    select 1 from public.decks d
    where d.id = flashcards.deck_id and d.user_id = (select auth.uid())
  ));

-- Review history is readable only by its owner and is written only by the review RPC below.
drop policy if exists "Users can view their own review history" on public.review_events;
create policy "Users can view their own review history"
  on public.review_events for select to authenticated
  using (user_id = (select auth.uid()));

revoke insert, update, delete on public.review_events from anon, authenticated;

-- This RPC atomically updates the card and appends its review event. Its explicit
-- ownership check is required because SECURITY DEFINER functions bypass table RLS.
drop function if exists public.submit_flashcard_review(uuid, integer);

create or replace function public.submit_flashcard_review(p_flashcard_id uuid, p_rating integer)
returns date
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_deck_user_id uuid;
  v_next_review_date date;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  if p_rating is null or p_rating not between 1 and 4 then
    raise exception 'Rating must be between 1 and 4';
  end if;

  select d.user_id
    into v_deck_user_id
    from public.flashcards f
    join public.decks d on d.id = f.deck_id
    where f.id = p_flashcard_id
    for update of f;

  if v_deck_user_id is distinct from v_user_id then
    raise exception 'Flashcard not found';
  end if;

  v_next_review_date := current_date + case p_rating
    when 1 then 0
    when 2 then 1
    when 3 then 3
    when 4 then 7
  end;

  update public.flashcards
    set next_review_date = v_next_review_date,
        ease_rating = p_rating,
        review_count = review_count + 1,
        good_easy_count = good_easy_count + case when p_rating >= 3 then 1 else 0 end
    where id = p_flashcard_id;

  insert into public.review_events (flashcard_id, user_id, rating)
    values (p_flashcard_id, v_user_id, p_rating);

  return v_next_review_date;
end;
$$;

revoke all on function public.submit_flashcard_review(uuid, integer) from public;
grant execute on function public.submit_flashcard_review(uuid, integer) to authenticated;
