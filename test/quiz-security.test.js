import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../public/js/app.js", import.meta.url), "utf8");
const migration = await readFile(
  new URL("../supabase/migrations/2026121301_secure_quiz_scoring.sql", import.meta.url),
  "utf8",
);
const permissions = await readFile(new URL("../supabase/repair_permissions.sql", import.meta.url), "utf8");

test("quiz start returns only server-approved prompt data to the client", () => {
  const startQuiz = app.slice(
    app.indexOf("async function startQuiz()"),
    app.indexOf("\nfunction createQuizDraftCard("),
  );
  assert.match(startQuiz, /supabase\.rpc\("start_quiz"/);
  assert.doesNotMatch(startQuiz, /correct_answer|explanation|back_text|\.from\("quiz_questions"\)/);
});

test("answer feedback and final scores come from server RPCs, not browser calculations or writes", () => {
  const answerHandler = app.slice(
    app.indexOf("async function submitQuizAnswer("),
    app.indexOf("\nasync function finishQuiz("),
  );
  const finishHandler = app.slice(
    app.indexOf("async function finishQuiz("),
    app.indexOf("\nfunction beginQuiz("),
  );

  assert.match(answerHandler, /supabase\.rpc\("submit_quiz_answer"/);
  assert.doesNotMatch(answerHandler, /isQuizAnswerCorrect/);
  assert.match(finishHandler, /supabase\.rpc\("finish_quiz"/);
  assert.doesNotMatch(finishHandler, /\.from\("quiz_attempts"\)\s*\.insert/);
  assert.doesNotMatch(finishHandler, /answers\.filter\(\(answer\) => answer\.is_correct\)/);
});

test("quiz migration restricts direct answer-key and attempt access", () => {
  assert.match(migration, /alter table public\.quiz_sessions enable row level security/i);
  assert.match(
    migration,
    /revoke all on table public\.quiz_sessions from public, anon, authenticated/i,
  );
  assert.match(
    migration,
    /revoke all on table public\.quiz_questions from public, anon, authenticated/i,
  );
  assert.match(
    migration,
    /grant insert, update, delete on table public\.quiz_questions to authenticated/i,
  );
  assert.match(
    migration,
    /revoke all on table public\.quiz_attempts from public, anon, authenticated/i,
  );
  assert.match(migration, /grant select on table public\.quiz_attempts to authenticated/i);
});

test("quiz RPCs enforce ownership, withhold keys at start, and compute persisted scores", () => {
  assert.match(migration, /v_user_id uuid := auth\.uid\(\)/i);
  assert.match(migration, /v_deck_user_id is distinct from v_user_id/i);
  assert.match(migration, /p_question_count not in \(5, 10, 20\)/i);
  assert.match(migration, /question - 'correct_answer' - 'explanation'/i);
  assert.match(migration, /v_is_correct := v_submitted <> '' and v_submitted = v_expected/i);
  assert.match(migration, /count\(\*\) filter \(where \(item\.response->>'is_correct'\)::boolean\)/i);
  assert.match(migration, /insert into public\.quiz_attempts/i);
  assert.match(migration, /grant execute on function public\.start_quiz\(uuid, integer\) to authenticated/i);
  assert.match(
    migration,
    /grant execute on function public\.submit_quiz_answer\(uuid, uuid, text, text\) to authenticated/i,
  );
  assert.match(migration, /grant execute on function public\.finish_quiz\(uuid\) to authenticated/i);
});

test("permission repair preserves the quiz least-privilege model", () => {
  assert.match(
    permissions,
    /revoke all on table public\.quiz_questions from anon, public, authenticated/i,
  );
  assert.match(
    permissions,
    /grant insert, update, delete on table public\.quiz_questions to authenticated/i,
  );
  assert.match(
    permissions,
    /revoke all on table public\.quiz_attempts from anon, public, authenticated/i,
  );
  assert.match(permissions, /grant select on table public\.quiz_attempts to authenticated/i);
  assert.match(
    permissions,
    /revoke all on table public\.quiz_sessions from anon, public, authenticated/i,
  );
});
