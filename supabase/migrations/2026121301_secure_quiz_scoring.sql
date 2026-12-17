-- Keep quiz answer keys server-side until each answer is submitted, and
-- calculate persisted scores in trusted database functions.

create table if not exists public.quiz_sessions (
  id uuid primary key default gen_random_uuid(),
  deck_id uuid not null references public.decks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  questions jsonb not null
    check (jsonb_typeof(questions) = 'array' and jsonb_array_length(questions) > 0),
  responses jsonb not null default '[]'::jsonb
    check (jsonb_typeof(responses) = 'array'),
  result jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '1 day'),
  completed_at timestamptz,
  check (
    (completed_at is null and result is null)
    or (completed_at is not null and result is not null)
  )
);

create index if not exists quiz_sessions_user_expires_idx
  on public.quiz_sessions(user_id, expires_at);

alter table public.quiz_sessions enable row level security;
revoke all on table public.quiz_sessions from public, anon, authenticated;

-- Answer keys cannot be selected through the client. Owners can still create,
-- edit, and remove their own questions; quiz reads go through start_quiz().
drop policy if exists "Users can view quiz questions in their own decks" on public.quiz_questions;
revoke all on table public.quiz_questions from public, anon, authenticated;
grant insert, update, delete on table public.quiz_questions to authenticated;

-- Attempts remain readable by their owner, but can only be created by
-- finish_quiz() after the database has scored the submitted answers.
drop policy if exists "Users can create their own quiz attempts" on public.quiz_attempts;
revoke all on table public.quiz_attempts from public, anon, authenticated;
grant select on table public.quiz_attempts to authenticated;

create or replace function public.start_quiz(p_deck_id uuid, p_question_count integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_deck_user_id uuid;
  v_questions jsonb;
  v_safe_questions jsonb;
  v_session_id uuid;
  v_used_flashcards boolean := false;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;
  if p_question_count is null or p_question_count not in (5, 10, 20) then
    raise exception 'Question count must be 5, 10, or 20';
  end if;

  select d.user_id
    into v_deck_user_id
    from public.decks as d
    where d.id = p_deck_id;
  if v_deck_user_id is distinct from v_user_id then
    raise exception 'Deck not found';
  end if;

  if exists (
    select 1 from public.quiz_questions as q
    where q.deck_id = p_deck_id
  ) then
    select coalesce(jsonb_agg(selected.question), '[]'::jsonb)
      into v_questions
      from (
        select jsonb_build_object(
          'id', q.id,
          'source', 'quiz_question',
          'question_type', q.question_type,
          'question_text', q.question_text,
          'options', q.options,
          'correct_answer', q.correct_answer,
          'explanation', q.explanation
        ) as question
        from public.quiz_questions as q
        where q.deck_id = p_deck_id
        order by random()
        limit p_question_count
      ) as selected;
  else
    v_used_flashcards := true;
    select coalesce(jsonb_agg(selected.question), '[]'::jsonb)
      into v_questions
      from (
        select jsonb_build_object(
          'id', f.id,
          'source', 'flashcard',
          'question_type', 'short_answer',
          'question_text', f.front_text,
          'options', '[]'::jsonb,
          'correct_answer', f.back_text,
          'explanation', ''
        ) as question
        from public.flashcards as f
        where f.deck_id = p_deck_id
        order by random()
        limit p_question_count
      ) as selected;
  end if;

  if jsonb_array_length(v_questions) = 0 then
    return jsonb_build_object(
      'session_id', null,
      'questions', '[]'::jsonb,
      'used_flashcards', v_used_flashcards
    );
  end if;

  select coalesce(
    jsonb_agg(question - 'correct_answer' - 'explanation'),
    '[]'::jsonb
  )
    into v_safe_questions
    from jsonb_array_elements(v_questions) as items(question);

  insert into public.quiz_sessions (deck_id, user_id, questions)
    values (p_deck_id, v_user_id, v_questions)
    returning id into v_session_id;

  return jsonb_build_object(
    'session_id', v_session_id,
    'questions', v_safe_questions,
    'used_flashcards', v_used_flashcards
  );
end;
$$;

create or replace function public.submit_quiz_answer(
  p_session_id uuid,
  p_question_id uuid,
  p_question_source text,
  p_answer text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_questions jsonb;
  v_responses jsonb;
  v_completed_at timestamptz;
  v_expires_at timestamptz;
  v_question jsonb;
  v_response jsonb;
  v_previous_response jsonb;
  v_expected text;
  v_submitted text;
  v_is_correct boolean;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;
  if p_answer is null or char_length(p_answer) > 3000 then
    raise exception 'Answer must be at most 3000 characters';
  end if;

  select s.questions, s.responses, s.completed_at, s.expires_at
    into v_questions, v_responses, v_completed_at, v_expires_at
    from public.quiz_sessions as s
    where s.id = p_session_id and s.user_id = v_user_id
    for update;
  if not found then
    raise exception 'Quiz session not found';
  end if;
  if v_completed_at is not null or v_expires_at <= now() then
    raise exception 'Quiz session is no longer active';
  end if;

  select item.question
    into v_question
    from jsonb_array_elements(v_questions) as item(question)
    where item.question->>'id' = p_question_id::text
      and item.question->>'source' = p_question_source
    limit 1;
  if v_question is null then
    raise exception 'Question not found in quiz session';
  end if;

  select item.response
    into v_previous_response
    from jsonb_array_elements(v_responses) as item(response)
    where item.response->>'question_id' = p_question_id::text
      and item.response->>'source' = p_question_source
    limit 1;
  if v_previous_response is not null then
    return jsonb_build_object(
      'is_correct', (v_previous_response->>'is_correct')::boolean,
      'answer', v_previous_response->>'answer',
      'correct_answer', v_previous_response->>'correct_answer',
      'explanation', v_previous_response->>'explanation'
    );
  end if;

  v_expected := lower(btrim(regexp_replace(
    coalesce(v_question->>'correct_answer', ''),
    '[[:space:]]+',
    ' ',
    'g'
  )));
  v_submitted := lower(btrim(regexp_replace(p_answer, '[[:space:]]+', ' ', 'g')));
  v_is_correct := v_submitted <> '' and v_submitted = v_expected;

  v_response := jsonb_build_object(
    'question_id', p_question_id,
    'source', p_question_source,
    'question_type', v_question->>'question_type',
    'question', v_question->>'question_text',
    'answer', p_answer,
    'correct_answer', v_question->>'correct_answer',
    'explanation', v_question->>'explanation',
    'is_correct', v_is_correct
  );

  update public.quiz_sessions
    set responses = v_responses || jsonb_build_array(v_response)
    where id = p_session_id;

  return jsonb_build_object(
    'is_correct', v_is_correct,
    'answer', p_answer,
    'correct_answer', v_question->>'correct_answer',
    'explanation', v_question->>'explanation'
  );
end;
$$;

create or replace function public.finish_quiz(p_session_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_deck_id uuid;
  v_questions jsonb;
  v_responses jsonb;
  v_result jsonb;
  v_expires_at timestamptz;
  v_score integer;
  v_total_questions integer;
  v_attempt_id uuid;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select s.deck_id, s.questions, s.responses, s.result, s.expires_at
    into v_deck_id, v_questions, v_responses, v_result, v_expires_at
    from public.quiz_sessions as s
    where s.id = p_session_id and s.user_id = v_user_id
    for update;
  if not found then
    raise exception 'Quiz session not found';
  end if;
  if v_result is not null then
    return v_result;
  end if;
  if v_expires_at <= now() then
    raise exception 'Quiz session has expired';
  end if;

  v_total_questions := jsonb_array_length(v_questions);
  if jsonb_array_length(v_responses) <> v_total_questions then
    raise exception 'Every quiz question must be answered before finishing';
  end if;

  select count(*) filter (where (item.response->>'is_correct')::boolean)
    into v_score
    from jsonb_array_elements(v_responses) as item(response);

  insert into public.quiz_attempts (
    deck_id,
    user_id,
    score,
    total_questions,
    responses
  )
  values (
    v_deck_id,
    v_user_id,
    v_score,
    v_total_questions,
    v_responses
  )
  returning id into v_attempt_id;

  v_result := jsonb_build_object(
    'attempt_id', v_attempt_id,
    'score', v_score,
    'total_questions', v_total_questions,
    'responses', v_responses
  );

  update public.quiz_sessions
    set result = v_result, completed_at = now()
    where id = p_session_id;

  return v_result;
end;
$$;

revoke all on function public.start_quiz(uuid, integer) from public, anon;
revoke all on function public.submit_quiz_answer(uuid, uuid, text, text) from public, anon;
revoke all on function public.finish_quiz(uuid) from public, anon;
grant execute on function public.start_quiz(uuid, integer) to authenticated;
grant execute on function public.submit_quiz_answer(uuid, uuid, text, text) to authenticated;
grant execute on function public.finish_quiz(uuid) to authenticated;
