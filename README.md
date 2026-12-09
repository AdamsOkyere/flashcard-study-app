# Recall — Flashcard Study

A responsive flashcard app built with HTML, CSS, browser JavaScript modules, Supabase Auth/Postgres, Vercel Functions, and optional Google Gemini flashcard drafts. No frontend build step is required.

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
│       └── domain.js        # Review scheduling and progress calculations
├── supabase/
│   └── schema.sql          # Tables, indexes, RLS policies, and review RPC
├── test/
│   ├── domain.test.js       # Scheduling and progress tests
│   └── generate-api.test.js # Gemini endpoint validation tests
├── .env.example
├── .gitignore
├── package.json
└── vercel.json
```

## Set up Supabase

1. Create a Supabase project.
2. Open **SQL Editor**, run [`supabase/schema.sql`](./supabase/schema.sql), and confirm it completes without errors.
3. In **Authentication → URL Configuration**, set the Site URL to your local or deployed app URL. Add any additional development/deployment URLs to the redirect allow list.
4. Configure the environment variables listed below.

### Tables and access policies

- `decks` stores each user's decks. Its SELECT policy filters by `user_id = auth.uid()`. INSERT checks that same ownership. UPDATE checks ownership both before and after the change, preventing ownership transfer. DELETE only matches the owner's rows.
- `flashcards` belongs to a deck and cascades away when its deck is deleted. Its SELECT, INSERT, UPDATE, and DELETE policies each verify that the referenced deck belongs to `auth.uid()`; UPDATE checks both the old and new deck.
- `review_events` records a rating and timestamp per study review. Its SELECT policy exposes only events with the signed-in user's `user_id`. Direct writes are revoked; the `submit_flashcard_review` RPC checks the authenticated owner, updates the card, and inserts the event atomically.
- SQL table grants allow the authenticated role to issue the required requests; RLS policies remain responsible for restricting rows. The anonymous role receives no table grants.
- `good_easy_count` tracks how many individual reviews received Good or Easy; a card is mastered after three such reviews. `review_events` powers the seven-day study activity chart.

The client uses only the Supabase anon/publishable key. Row Level Security is the data-access boundary; hiding a page in the browser is not the security control.

### Manual two-user RLS check

After creating two test accounts (A and B) and signing in as each one in separate browser sessions:

1. As A, create a deck and a card. Copy their UUIDs from the Supabase dashboard or the network response.
2. As B, query `decks` and `flashcards` through the Supabase client using A's UUIDs. SELECT must return no rows. INSERT of a card into A's deck must fail its RLS check. UPDATE/DELETE targeting A's records must not modify them.
3. As A, confirm the records remain intact. Delete A's deck and verify its cards (and review events) were cascade-deleted.
4. As B, repeat the normal create/read/update/delete flow on B's own records.

The SQL policies implement these restrictions, but this manual live-database check has not been run as part of this source-only setup.

## Run and test locally

Install Node.js 20 or newer. Copy `.env.example` to `.env.local` and fill in the values. The local launcher loads `.env.local` into the Vercel CLI process without displaying its values. The static app reads the two public Supabase settings from `/api/config`.

```sh
npm test
npm run dev
```

Open the local URL printed by Vercel. Supabase email-confirmation settings may require confirming a new account before its first login.

The current automated run passes all 9 tests: review intervals, due-card selection, invalid scheduling inputs, progress categories, empty-deck progress, AI method/auth/input validation, and structured generated-card output. The app requires a configured Supabase project for end-to-end authentication and database tests.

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
- Authenticated Gemini generation with bounded notes/card count, server-side response validation, and editable approve/reject drafts.
- Responsive layouts for small screens and larger viewports.

## Verification status and limitations

- Automated local checks are run with `npm test`; run them before deploying.
- Source review confirms the browser code contains no service-role or Gemini key, and `.env` files are ignored except the placeholder `.env.example`.
- Database RLS enforcement, live Supabase Auth, Gemini credentials/model availability, and Vercel deployment require configured external services and have not been independently exercised from this repository.
- Gemini requests are bounded per request (notes length and 1–20 cards); a per-user daily quota/rate limiter is not included.
- Email confirmation and password recovery behavior depend on Supabase Auth configuration; password reset UI is not included.
