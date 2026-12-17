# Recall — Flashcard Study

A responsive flashcard app built with HTML, CSS, browser JavaScript modules, Supabase Auth/Postgres, Vercel Functions, and optional Google Gemini flashcard and quiz drafts. No frontend build step is required.

## Project structure

```text
.
├── api/
│   ├── config.js           # Serves public Supabase configuration
│   └── generate.js         # Authenticated, server-only Gemini endpoint
├── public/
│   ├── index.html          # Static app entry served by Vercel
│   ├── styles.css
│   └── js/
│       ├── app.js           # Authentication, deck, card, study, and progress UI
│       └── domain.js        # Study logic, CSV parsing, and import validation
├── supabase/
│   ├── schema.sql          # Tables, indexes, RLS policies, and review RPC
│   ├── repair_permissions.sql # Reapply grants and verify table permissions/RLS
│   └── migrations/
│       ├── 2026121201_daily_study_goals.sql # Daily goals and review activity aggregation
│       ├── 2026121202_quiz_mode.sql # Quiz question bank, attempts, and RLS
│       ├── 2026121203_deck_organization.sql # Subjects, deck tags, difficulty, and RLS
│       └── 2026121301_secure_quiz_scoring.sql # Server-checked quiz sessions and scores
├── test/
│   ├── domain.test.js       # Scheduling, progress, quiz, and CSV import/export tests
│   ├── generate-api.test.js # Gemini flashcard and quiz endpoint tests
│   └── quiz-security.test.js # Quiz answer secrecy and score-write safeguards
├── .env.example
├── .gitignore
├── package.json
└── vercel.json
```

## Set up Supabase

1. For a new Supabase project, open **SQL Editor** and run [`supabase/schema.sql`](./supabase/schema.sql).
2. For an existing project, inspect its current schema first. Do not rerun the bootstrap schema blindly; use the additive migrations below after confirming their prerequisites.
3. Run the migrations in order: [`2026121201_daily_study_goals.sql`](./supabase/migrations/2026121201_daily_study_goals.sql), [`2026121202_quiz_mode.sql`](./supabase/migrations/2026121202_quiz_mode.sql), [`2026121203_deck_organization.sql`](./supabase/migrations/2026121203_deck_organization.sql), then [`2026121301_secure_quiz_scoring.sql`](./supabase/migrations/2026121301_secure_quiz_scoring.sql). They preserve existing decks, flashcards, accounts, and review records.
4. In **Authentication → URL Configuration**, set the Site URL to your local or deployed app URL. Add any additional development/deployment URLs to the redirect allow list.
5. Configure the environment variables listed below.

### Tables and access policies

- `decks` stores each user's decks. Its SELECT policy filters by `user_id = auth.uid()`. INSERT checks that same ownership. UPDATE checks ownership both before and after the change, preventing ownership transfer. DELETE only matches the owner's rows.
- `flashcards` belongs to a deck and cascades away when its deck is deleted. Its SELECT, INSERT, UPDATE, and DELETE policies each verify that the referenced deck belongs to `auth.uid()`; UPDATE checks both the old and new deck.
- `review_events` records a rating and timestamp per study review. Its SELECT policy exposes only events with the signed-in user's `user_id`. Direct writes are revoked; the `submit_flashcard_review` RPC checks the authenticated owner, updates the card, and inserts the event atomically.
- `daily_study_goals` stores one daily review target per signed-in user and uses RLS to restrict reads and changes to that user. The `get_daily_study_activity` RPC groups existing review records by UTC date while respecting `review_events` RLS.
- `quiz_questions` belongs to a deck and applies owner checks through that deck for changes. Answer keys cannot be selected directly; `start_quiz` returns prompts and choices without answers.
- `quiz_sessions` stores private answer keys and server-checked responses, is inaccessible directly to authenticated clients, and expires after one day. `submit_quiz_answer` checks each response before returning immediate feedback; `finish_quiz` calculates and saves the score.
- `quiz_attempts` stores server-calculated scores and answer snapshots. Owners can read attempts for their own decks, but direct inserts, updates, and deletes are revoked.
- `subjects` and `tags` are account-owned. Decks can be assigned only to the owner's subjects; `deck_tags` checks ownership of both the deck and tag. Deleting a deck removes its tag links; deleting a subject unassigns it from decks.
- SQL table grants allow the authenticated role to issue the required requests; RLS policies remain responsible for restricting rows. Direct card updates are limited to `front_text` and `back_text`; review scheduling and counters are updated only by the owner-checking review RPC. The anonymous role receives no table grants.
- `good_easy_count` tracks how many individual reviews received Good or Easy; a card is mastered after three such reviews. `review_events` powers the seven-day study activity chart.

The client uses only the Supabase anon/publishable key. Row Level Security is the data-access boundary; hiding a page in the browser is not the security control.

### Manual two-user RLS check

After creating two test accounts (A and B) and signing in as each one in separate browser sessions:

1. As A, create a deck and a card. Copy their UUIDs from the Supabase dashboard or the network response.
2. As B, query `decks`, `flashcards`, `quiz_attempts`, `subjects`, `tags`, and `deck_tags` through the Supabase client using A's UUIDs. SELECT must return no rows. Direct SELECT from `quiz_questions` must be denied; quiz RPCs must reject A's deck or session. INSERT of a card, quiz question, quiz attempt, or tag link into A's deck must fail its RLS or privilege check. UPDATE/DELETE targeting A's records must not modify them.
3. As A, confirm the records remain intact. Delete A's deck and verify its cards, review events, quiz questions, quiz sessions, quiz attempts, and deck-tag links were cascade-deleted.
4. As B, repeat the normal create/read/update/delete flow on B's own records.

The SQL policies implement these restrictions, but this manual live-database check has not been run as part of this source-only setup.

## Run and test locally

Install Node.js 20 or newer. Copy `.env.example` to `.env.local` and fill in the values. The local launcher loads `.env.local` into the Vercel CLI process without displaying its values. The static app reads the two public Supabase settings from `/api/config`.

```sh
npm test
npm run dev
```

Open the local URL printed by Vercel. Supabase email-confirmation settings may require confirming a new account before its first login.

The automated suite covers review intervals, due-card selection, invalid scheduling inputs, progress categories, empty-deck progress, study streaks, daily goal percentages, quiz answer checking and shuffling, quiz answer-key access and score-write safeguards, deck filtering/sorting, flashcard search, CSV parsing/import validation/export escaping, and AI method/auth/input validation and structured flashcard/quiz/assistant output. The app requires a configured Supabase project for end-to-end authentication and database tests.

## Environment variables

| Variable | Location | Purpose |
| --- | --- | --- |
| `SUPABASE_URL` | Vercel/local server environment | Supabase project URL, read by `/api/config` and the AI auth check |
| `SUPABASE_ANON_KEY` | Vercel/local server environment | Public Supabase anon/publishable key, returned to the browser and used for AI session verification |
| `GEMINI_API_KEY` | **Server only** | Google Gemini key used only by `/api/generate` |

`NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are also accepted as alternatives for the first two variables. This is a static site, so it does not require the Next.js `NEXT_PUBLIC_*` convention. Never set `GEMINI_API_KEY` with a `NEXT_PUBLIC_` prefix, put it in a browser file, or expose a Supabase `service_role` key.

## Deploy to Vercel

1. Import this repository into Vercel (the project root is the repository root; the app has no build command).
2. Add `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `GEMINI_API_KEY` under **Project Settings → Environment Variables** for the environments where you want them.
3. Redeploy after setting or changing environment variables.
4. Set the Supabase Auth Site URL and redirect allow list to the deployed URL.
5. Test sign-up/login, log out/in session persistence, deck and card CRUD, study ratings and next-review dates, progress/activity, and AI draft generation/approval on the deployment.
6. Repeat the two-user RLS checks above against the deployed project.

## Included features

- Email/password sign-up and login with Supabase Auth session persistence and logout.
- Private deck and flashcard CRUD, with delete confirmation and cascade behavior.
- Safe text rendering through DOM `textContent`/form values (no user text is inserted with `innerHTML`).
- Due-card study sessions with Again (today), Hard (tomorrow), Good (three days), and Easy (seven days) ratings.
- Database-side atomic review updates and recorded review history.
- Deck progress for New, Learning, and Mastered cards, mastery completion percentage, and seven-day study activity.
- Configurable daily review goals, goal completion percentage and message, current/longest review-based streaks, and a browsable UTC study calendar.
- Multiple-choice, true-or-false, and short-answer quizzes with randomized questions, immediate feedback, saved scores, incorrect-answer review, and retry.
- Authenticated Gemini flashcard, quiz, and study-assistant generation with bounded inputs, server-side response validation, and editable approve/reject drafts.
- AI summaries, beginner-friendly explanations, answer feedback, practice-exam questions, and revision questions. Question drafts are saved only after explicit approval; text responses remain in the page unless copied.
- Subject organization, deck topic tags and difficulty, dashboard filters and sorting, deck-name search, and flashcard search within a deck.
- Per-deck CSV and XLSX import/export, downloadable templates, import preview, row validation, and duplicate checks before saving.
- Responsive layouts for small screens and larger viewports.

### Import and export

In a deck, use **Export CSV** or **Export XLSX** to download its flashcards. The template buttons provide files with the accepted headers. Imports must include `Question` and `Answer` columns; `Front` and `Back` are accepted alternatives. XLSX imports read the first worksheet.

Imports are limited to 5 MB and 1,000 data rows. The preview identifies missing questions/answers, overlong fields, and duplicate questions. Invalid and duplicate rows cannot be selected, and the app checks against the deck again before inserting selected rows. Nothing is saved until **Import selected** is pressed. CSV exports prefix spreadsheet-formula-looking values with an apostrophe to reduce formula execution risk when opened in spreadsheet software.

XLSX support uses SheetJS 0.20.3, loaded from its official CDN only when an XLSX import/export or template is requested. CSV features do not require this download. XLSX features require an internet connection; no new environment variables or database migration are needed for import/export.

## Verification status and limitations

- Automated local checks are run with `npm test`; the source-level suite currently covers import parsing/validation and CSV export escaping. The browser import/export flows have not been tested against a live Supabase project or in a real browser.
- Source review confirms the browser code contains no service-role or Gemini key, and `.env` files are ignored except the placeholder `.env.example`.
- Database RLS enforcement, live Supabase Auth, Gemini credentials/model access, and Vercel deployment require configured external services and have not been independently exercised from this repository. Automated Gemini tests stub the external network.
- The server uses `gemini-3.5-flash-lite`, which was verified as a stable model in the official Gemini model documentation. Live credentials, quota, and API responses were not tested.
- Gemini requests are bounded per request (notes up to 15,000 characters, generated text up to 8,000 characters, and 1–20 cards or questions); a per-user daily quota/rate limiter is not included.
- Email confirmation and password recovery behavior depend on Supabase Auth configuration. The app includes password-reset request and update forms using Supabase Auth; live email delivery and redirect behavior require a configured Supabase project.
