-- Add account-scoped quiz questions and immutable quiz attempt records.
-- Existing decks, flashcards, and review history are left unchanged.

create table if not exists public.quiz_questions (
  id uuid primary key default gen_random_uuid(),
  deck_id uuid not null references public.decks(id) on delete cascade,
  question_type text not null
    check (question_type in ('multiple_choice', 'true_false', 'short_answer')),
  question_text text not null
    check (char_length(btrim(question_text)) between 1 and 1000),
  options jsonb not null default '[]'::jsonb
    check (jsonb_typeof(options) = 'array'),
  correct_answer text not null
    check (char_length(btrim(correct_answer)) between 1 and 3000),
  explanation text not null default ''
    check (char_length(explanation) <= 3000),
  created_at timestamptz not null default now(),
  check (
    (
      question_type = 'multiple_choice'
      and jsonb_array_length(options) between 2 and 5
      and options @> jsonb_build_array(correct_answer)
    )
    or (question_type = 'true_false' and options = '["True", "False"]'::jsonb)
    or (question_type = 'short_answer' and options = '[]'::jsonb)
  )
);

create table if not exists public.quiz_attempts (
  id uuid primary key default gen_random_uuid(),
  deck_id uuid not null references public.decks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  score integer not null check (score >= 0),
  total_questions integer not null check (total_questions > 0),
  responses jsonb not null
    check (jsonb_typeof(responses) = 'array' and jsonb_array_length(responses) = total_questions),
  completed_at timestamptz not null default now(),
  check (score <= total_questions)
);

create index if not exists quiz_questions_deck_created_idx
  on public.quiz_questions(deck_id, created_at desc);
create index if not exists quiz_attempts_user_deck_completed_idx
  on public.quiz_attempts(user_id, deck_id, completed_at desc);

alter table public.quiz_questions enable row level security;
alter table public.quiz_attempts enable row level security;

grant usage on schema public to authenticated;
grant select, insert, update, delete on table public.quiz_questions to authenticated;
grant select, insert on table public.quiz_attempts to authenticated;
revoke all on table public.quiz_questions, public.quiz_attempts from anon, public;
revoke update, delete on table public.quiz_attempts from authenticated;

drop policy if exists "Users can view quiz questions in their own decks" on public.quiz_questions;
create policy "Users can view quiz questions in their own decks"
  on public.quiz_questions for select to authenticated
  using (exists (
    select 1 from public.decks d
    where d.id = quiz_questions.deck_id and d.user_id = (select auth.uid())
  ));

drop policy if exists "Users can create quiz questions in their own decks" on public.quiz_questions;
create policy "Users can create quiz questions in their own decks"
  on public.quiz_questions for insert to authenticated
  with check (exists (
    select 1 from public.decks d
    where d.id = quiz_questions.deck_id and d.user_id = (select auth.uid())
  ));

drop policy if exists "Users can update quiz questions in their own decks" on public.quiz_questions;
create policy "Users can update quiz questions in their own decks"
  on public.quiz_questions for update to authenticated
  using (exists (
    select 1 from public.decks d
    where d.id = quiz_questions.deck_id and d.user_id = (select auth.uid())
  ))
  with check (exists (
    select 1 from public.decks d
    where d.id = quiz_questions.deck_id and d.user_id = (select auth.uid())
  ));

drop policy if exists "Users can delete quiz questions in their own decks" on public.quiz_questions;
create policy "Users can delete quiz questions in their own decks"
  on public.quiz_questions for delete to authenticated
  using (exists (
    select 1 from public.decks d
    where d.id = quiz_questions.deck_id and d.user_id = (select auth.uid())
  ));

drop policy if exists "Users can view their own quiz attempts" on public.quiz_attempts;
create policy "Users can view their own quiz attempts"
  on public.quiz_attempts for select to authenticated
  using (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.decks d
      where d.id = quiz_attempts.deck_id and d.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can create their own quiz attempts" on public.quiz_attempts;
create policy "Users can create their own quiz attempts"
  on public.quiz_attempts for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.decks d
      where d.id = quiz_attempts.deck_id and d.user_id = (select auth.uid())
    )
  );
