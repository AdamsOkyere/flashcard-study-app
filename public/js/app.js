import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { getDueCards, getNextReviewDate, getProgress } from "./domain.js";

const $ = (id) => document.getElementById(id);
const authScreen = $("auth-screen");
const appScreen = $("app-screen");
const dashboardView = $("dashboard-view");
const deckView = $("deck-view");
const studyView = $("study-view");
const authStatus = $("auth-status");
const appStatus = $("app-status");
const aiStatus = $("ai-status");
const studyStatus = $("study-status");
const editStatus = $("edit-status");

let supabase;
let session = null;
let activeDeck = null;
let deckCards = [];
let reviewHistory = [];
let studyQueue = [];
let studyTotal = 0;
let studiedCount = 0;
let editingCardId = null;

function setStatus(element, message = "", isSuccess = false) {
  element.textContent = message;
  element.classList.toggle("is-success", isSuccess);
}

function errorText(error) {
  return typeof error?.message === "string" && error.message
    ? error.message
    : "Something went wrong. Please try again.";
}

function showAuth() {
  authScreen.hidden = false;
  appScreen.hidden = true;
}

function showApp() {
  authScreen.hidden = true;
  appScreen.hidden = false;
  $("user-email").textContent = session?.user?.email || "";
}

function clearPrivateState() {
  session = null;
  activeDeck = null;
  deckCards = [];
  reviewHistory = [];
  studyQueue = [];
  $("deck-list").replaceChildren();
  $("flashcard-list").replaceChildren();
  setStatus(appStatus);
  showAuth();
}

function selectAuthForm(view) {
  const isLogin = view === "login";
  $("login-form").hidden = !isLogin;
  $("signup-form").hidden = isLogin;
  $("show-login").classList.toggle("is-active", isLogin);
  $("show-signup").classList.toggle("is-active", !isLogin);
  $("show-login").setAttribute("aria-selected", String(isLogin));
  $("show-signup").setAttribute("aria-selected", String(!isLogin));
  setStatus(authStatus);
}

function showView(view) {
  dashboardView.hidden = view !== "dashboard";
  deckView.hidden = view !== "deck";
  studyView.hidden = view !== "study";
}

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

async function loadDashboard() {
  if (!session) return;
  const userId = session.user.id;
  setStatus(appStatus);
  showApp();
  showView("dashboard");

  const [deckResult, cardResult] = await Promise.all([
    supabase.from("decks").select("id, name, created_at").order("created_at", { ascending: false }),
    supabase.from("flashcards").select("id, deck_id, review_count, good_easy_count"),
  ]);
  if (deckResult.error) throw deckResult.error;
  if (cardResult.error) throw cardResult.error;
  if (!session || session.user.id !== userId) return;

  const decks = deckResult.data;
  const cards = cardResult.data;
  $("dashboard-deck-count").textContent = String(decks.length);
  $("dashboard-card-count").textContent = String(cards.length);
  $("deck-list").replaceChildren(...decks.map((deck) => {
    const deckCard = document.createElement("article");
    deckCard.className = "deck-card panel";

    const openButton = document.createElement("button");
    openButton.className = "deck-open-button";
    openButton.type = "button";
    openButton.setAttribute("aria-label", `Open ${deck.name}`);
    openButton.addEventListener("click", () => {
      void openDeck(deck.id).catch((error) => setStatus(appStatus, errorText(error)));
    });

    const top = document.createElement("div");
    top.className = "deck-card-top";
    const symbol = document.createElement("span");
    symbol.className = "deck-symbol";
    symbol.setAttribute("aria-hidden", "true");
    symbol.textContent = "▤";
    const arrow = document.createElement("span");
    arrow.className = "deck-arrow";
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = "↗";
    top.append(symbol, arrow);

    const title = document.createElement("h3");
    title.textContent = deck.name;
    const deckCardsCount = cards.filter((card) => card.deck_id === deck.id).length;
    const meta = document.createElement("div");
    meta.className = "deck-card-meta";
    const count = document.createElement("span");
    count.textContent = `${deckCardsCount} ${deckCardsCount === 1 ? "card" : "cards"}`;
    const date = document.createElement("span");
    date.textContent = new Date(deck.created_at).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    meta.append(count, date);
    openButton.append(top, title, meta);
    deckCard.append(openButton);
    return deckCard;
  }));
  $("empty-decks").hidden = decks.length !== 0;
}

async function loadDeckData(deckId) {
  if (!session) throw new Error("Please sign in again to continue.");
  const userId = session.user.id;

  const deckResult = await supabase
    .from("decks")
    .select("id, name, created_at")
    .eq("id", deckId)
    .single();
  if (deckResult.error) throw deckResult.error;
  const deck = deckResult.data;

  const cardResult = await supabase
    .from("flashcards")
    .select("id, deck_id, front_text, back_text, next_review_date, ease_rating, review_count, good_easy_count, created_at")
    .eq("deck_id", deck.id)
    .order("created_at", { ascending: true });
  if (cardResult.error) throw cardResult.error;
  const cards = cardResult.data;
  if (!session || session.user.id !== userId) return;

  let events = [];
  if (cards.length > 0) {
    const since = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString();
    const eventResult = await supabase
      .from("review_events")
      .select("reviewed_at, rating, flashcard_id")
      .in("flashcard_id", cards.map((card) => card.id))
      .gte("reviewed_at", since);
    if (eventResult.error) throw eventResult.error;
    events = eventResult.data;
  }

  if (!session || session.user.id !== userId) return;
  activeDeck = deck;
  deckCards = cards;
  reviewHistory = events;
  $("deck-title").textContent = deck.name;
  $("deck-subtitle").textContent = `${cards.length} ${cards.length === 1 ? "flashcard" : "flashcards"}`;
  $("empty-cards").hidden = cards.length !== 0;
  renderDeckCards();
  renderDeckProgress();
}

async function openDeck(deckId) {
  setStatus(appStatus);
  await loadDeckData(deckId);
  showView("deck");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function renderDeckCards() {
  const list = $("flashcard-list");
  list.replaceChildren(...deckCards.map((card) => {
    const row = document.createElement("article");
    row.className = "flashcard-row panel";
    const copy = document.createElement("div");
    copy.className = "flashcard-copy";
    const front = document.createElement("p");
    front.className = "flashcard-front";
    front.textContent = card.front_text;
    const back = document.createElement("p");
    back.className = "flashcard-back";
    back.textContent = card.back_text;
    copy.append(front, back);

    const actions = document.createElement("div");
    actions.className = "flashcard-actions";
    const editButton = document.createElement("button");
    editButton.className = "button button-quiet small-button";
    editButton.type = "button";
    editButton.textContent = "Edit";
    editButton.setAttribute("aria-label", `Edit card: ${card.front_text}`);
    editButton.addEventListener("click", () => openEditDialog(card));
    const deleteButton = document.createElement("button");
    deleteButton.className = "button button-danger-quiet small-button";
    deleteButton.type = "button";
    deleteButton.textContent = "Delete";
    deleteButton.setAttribute("aria-label", `Delete card: ${card.front_text}`);
    deleteButton.addEventListener("click", () => {
      void deleteCard(card).catch((error) => setStatus(appStatus, errorText(error)));
    });
    actions.append(editButton, deleteButton);
    row.append(copy, actions);
    return row;
  }));
}

function renderDeckProgress() {
  const progress = getProgress(deckCards);
  $("progress-total").textContent = String(progress.total);
  $("progress-new").textContent = String(progress.new);
  $("progress-learning").textContent = String(progress.learning);
  $("progress-mastered").textContent = String(progress.mastered);
  $("progress-percent").textContent = `${progress.percent}%`;
  $("progress-bar").style.width = `${progress.percent}%`;
  document.querySelector(".progress-track").setAttribute("aria-valuenow", String(progress.percent));

  const activity = new Map();
  const dates = [];
  const endDate = new Date(`${todayUtc()}T00:00:00.000Z`);
  for (let offset = 6; offset >= 0; offset -= 1) {
    const date = new Date(endDate);
    date.setUTCDate(date.getUTCDate() - offset);
    const key = date.toISOString().slice(0, 10);
    dates.push(key);
    activity.set(key, 0);
  }
  for (const event of reviewHistory) {
    const key = event.reviewed_at.slice(0, 10);
    if (activity.has(key)) activity.set(key, activity.get(key) + 1);
  }
  const maxReviews = Math.max(1, ...activity.values());
  $("activity-chart").replaceChildren(...dates.map((date) => {
    const day = document.createElement("div");
    day.className = "activity-day";
    const track = document.createElement("span");
    track.className = "activity-bar-track";
    track.setAttribute("aria-hidden", "true");
    const bar = document.createElement("span");
    bar.className = "activity-bar";
    const count = activity.get(date);
    bar.style.height = `${count === 0 ? 3 : Math.max(8, (count / maxReviews) * 48)}px`;
    track.append(bar);
    const label = document.createElement("span");
    label.textContent = new Date(`${date}T00:00:00.000Z`).toLocaleDateString(undefined, {
      weekday: "short",
      timeZone: "UTC",
    });
    day.setAttribute("aria-label", `${date}: ${count} ${count === 1 ? "review" : "reviews"}`);
    day.append(track, label);
    return day;
  }));
}

function openEditDialog(card) {
  editingCardId = card.id;
  $("edit-front").value = card.front_text;
  $("edit-back").value = card.back_text;
  setStatus(editStatus);
  $("edit-dialog").showModal();
  $("edit-front").focus();
}

async function deleteCard(card) {
  if (!window.confirm("Delete this flashcard? Its review history will also be removed.")) return;
  const { error } = await supabase
    .from("flashcards")
    .delete()
    .eq("id", card.id)
    .eq("deck_id", activeDeck.id);
  if (error) throw error;
  await loadDeckData(activeDeck.id);
}

function setStudyCard() {
  const currentCard = studyQueue[0];
  if (!currentCard) {
    $("study-card").hidden = true;
    $("rating-controls").hidden = true;
    $("study-complete").hidden = false;
    $("study-title").textContent = "Session complete";
    $("study-progress").textContent = `You studied ${studiedCount} of ${studyTotal} due ${studyTotal === 1 ? "card" : "cards"}.`;
    $("study-complete-count").textContent = `${studiedCount} ${studiedCount === 1 ? "card" : "cards"} reviewed this session.`;
    renderDeckProgress();
    return;
  }

  $("study-card").hidden = false;
  $("rating-controls").hidden = false;
  $("study-complete").hidden = true;
  $("study-front").hidden = false;
  $("study-back").hidden = true;
  $("study-front").textContent = currentCard.front_text;
  $("study-back").textContent = currentCard.back_text;
  $("study-face-label").textContent = "QUESTION";
  $("study-hint").hidden = false;
  $("study-card").setAttribute("aria-label", "Reveal answer");
  $("study-progress").textContent = `Studied ${studiedCount} of ${studyTotal} due ${studyTotal === 1 ? "card" : "cards"}`;
  $("rating-controls").querySelectorAll("button").forEach((button) => { button.disabled = true; });
  setStatus(studyStatus);
}

function startStudySession() {
  const today = todayUtc();
  studyQueue = getDueCards(deckCards, today);
  if (studyQueue.length === 0) {
    setStatus(appStatus, "You’re all caught up! There are no cards due today.");
    return;
  }
  studiedCount = 0;
  studyTotal = studyQueue.length;
  $("study-deck-name").textContent = activeDeck.name;
  setStatus(appStatus);
  showView("study");
  setStudyCard();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function rateCurrentCard(rating) {
  const card = studyQueue[0];
  if (!card || $("study-back").hidden) return;
  const { data: nextReviewDate, error } = await supabase.rpc("submit_flashcard_review", {
    p_flashcard_id: card.id,
    p_rating: rating,
  });
  if (error) throw error;

  const reviewedAt = new Date().toISOString();
  card.review_count += 1;
  card.ease_rating = rating;
  card.good_easy_count += rating >= 3 ? 1 : 0;
  card.next_review_date = typeof nextReviewDate === "string"
    ? nextReviewDate
    : getNextReviewDate(rating, todayUtc());
  reviewHistory.push({ reviewed_at: reviewedAt, rating, flashcard_id: card.id });
  studiedCount += 1;
  studyQueue.shift();
  setStudyCard();
}

function createDraftCard(draft, index) {
  const card = document.createElement("article");
  card.className = "draft-card";
  const fields = document.createElement("div");
  fields.className = "draft-card-fields";
  const questionLabel = document.createElement("label");
  questionLabel.textContent = "Question";
  const question = document.createElement("textarea");
  question.value = draft.question;
  question.maxLength = 1000;
  question.required = true;
  question.setAttribute("aria-label", `Draft ${index + 1} question`);
  questionLabel.append(question);
  const answerLabel = document.createElement("label");
  answerLabel.textContent = "Answer";
  const answer = document.createElement("textarea");
  answer.value = draft.answer;
  answer.maxLength = 3000;
  answer.required = true;
  answer.setAttribute("aria-label", `Draft ${index + 1} answer`);
  answerLabel.append(answer);
  fields.append(questionLabel, answerLabel);

  const actions = document.createElement("div");
  actions.className = "draft-actions";
  const reject = document.createElement("button");
  reject.className = "button draft-reject small-button";
  reject.type = "button";
  reject.textContent = "Reject";
  reject.addEventListener("click", () => {
    card.remove();
    if ($("ai-drafts").childElementCount === 0) $("ai-drafts").hidden = true;
  });
  const approve = document.createElement("button");
  approve.className = "button button-primary small-button";
  approve.type = "button";
  approve.textContent = "Approve and save";
  approve.addEventListener("click", () => {
    void approveDraft(card, question, answer, approve).catch((error) => setStatus(aiStatus, errorText(error)));
  });
  actions.append(reject, approve);
  card.append(fields, actions);
  return card;
}

async function approveDraft(draftElement, question, answer, button) {
  const frontText = question.value.trim();
  const backText = answer.value.trim();
  if (!frontText || !backText) {
    setStatus(aiStatus, "Add both a question and an answer before approving.");
    return;
  }
  button.disabled = true;
  const { error } = await supabase.from("flashcards").insert({
    deck_id: activeDeck.id,
    front_text: frontText,
    back_text: backText,
  });
  if (error) {
    button.disabled = false;
    throw error;
  }
  draftElement.remove();
  setStatus(aiStatus, "Approved card saved to this deck.", true);
  if ($("ai-drafts").childElementCount === 0) $("ai-drafts").hidden = true;
  await loadDeckData(activeDeck.id);
}

async function generateDrafts(event) {
  event.preventDefault();
  setStatus(aiStatus);
  const button = $("generate-button");
  button.disabled = true;
  button.textContent = "Generating...";
  try {
    const response = await fetch("/api/generate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({
        notes: $("study-notes").value,
        count: Number($("ai-count").value),
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not generate flashcards.");
    if (!Array.isArray(result.flashcards)) throw new Error("The AI returned invalid flashcard data.");

    const draftList = $("ai-drafts");
    draftList.replaceChildren(...result.flashcards.map(createDraftCard));
    draftList.hidden = result.flashcards.length === 0;
    setStatus(aiStatus, `${result.flashcards.length} drafts ready. Edit each one, then approve or reject it.`, true);
  } catch (error) {
    setStatus(aiStatus, errorText(error));
  } finally {
    button.disabled = false;
    button.textContent = "Generate drafts";
  }
}

function attachEventHandlers() {
  $("show-login").addEventListener("click", () => selectAuthForm("login"));
  $("show-signup").addEventListener("click", () => selectAuthForm("signup"));

  $("login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    setStatus(authStatus);
    const form = new FormData(event.currentTarget);
    const { error } = await supabase.auth.signInWithPassword({
      email: String(form.get("email")).trim(),
      password: String(form.get("password")),
    });
    if (error) setStatus(authStatus, error.message);
  });

  $("signup-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    setStatus(authStatus);
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password"));
    if (password.length < 8) {
      setStatus(authStatus, "Your password must be at least 8 characters long.");
      return;
    }
    const { data, error } = await supabase.auth.signUp({
      email: String(form.get("email")).trim(),
      password,
    });
    if (error) {
      setStatus(authStatus, error.message);
    } else if (!data.session) {
      setStatus(authStatus, "Account created. Check your email to confirm your address.", true);
    }
  });

  $("sign-out-button").addEventListener("click", async () => {
    setStatus(appStatus);
    const { error } = await supabase.auth.signOut();
    if (error) setStatus(appStatus, error.message);
  });

  $("create-deck-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    setStatus(appStatus);
    const name = $("deck-name").value.trim();
    if (!name) {
      setStatus(appStatus, "Enter a name for your deck.");
      return;
    }
    const { error } = await supabase.from("decks").insert({
      name,
      user_id: session.user.id,
    });
    if (error) {
      setStatus(appStatus, errorText(error));
      return;
    }
    event.currentTarget.reset();
    await loadDashboard();
  });

  $("deck-back-button").addEventListener("click", () => {
    void loadDashboard().catch((error) => setStatus(appStatus, errorText(error)));
  });

  $("deck-delete-button").addEventListener("click", async () => {
    if (!activeDeck || !window.confirm(`Delete “${activeDeck.name}” and all its flashcards?`)) return;
    const { error } = await supabase.from("decks").delete().eq("id", activeDeck.id);
    if (error) {
      setStatus(appStatus, errorText(error));
      return;
    }
    activeDeck = null;
    await loadDashboard();
  });

  $("new-card-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    setStatus(appStatus);
    const frontText = $("new-front").value.trim();
    const backText = $("new-back").value.trim();
    if (!frontText || !backText) {
      setStatus(appStatus, "Enter both a front and a back for the flashcard.");
      return;
    }
    const { error } = await supabase.from("flashcards").insert({
      deck_id: activeDeck.id,
      front_text: frontText,
      back_text: backText,
    });
    if (error) {
      setStatus(appStatus, errorText(error));
      return;
    }
    event.currentTarget.reset();
    await loadDeckData(activeDeck.id);
  });

  $("edit-card-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!activeDeck || !editingCardId) return;
    setStatus(editStatus);
    const frontText = $("edit-front").value.trim();
    const backText = $("edit-back").value.trim();
    if (!frontText || !backText) {
      setStatus(editStatus, "Enter both a front and a back for the flashcard.");
      return;
    }
    const { error } = await supabase
      .from("flashcards")
      .update({ front_text: frontText, back_text: backText })
      .eq("id", editingCardId)
      .eq("deck_id", activeDeck.id);
    if (error) {
      setStatus(editStatus, errorText(error));
      return;
    }
    $("edit-dialog").close();
    editingCardId = null;
    await loadDeckData(activeDeck.id);
  });

  $("cancel-edit-button").addEventListener("click", () => $("edit-dialog").close());
  $("ai-generation-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void generateDrafts(event);
  });

  $("study-start-button").addEventListener("click", startStudySession);
  $("study-card").addEventListener("click", () => {
    if (!studyQueue[0]) return;
    const showingAnswer = !$("study-back").hidden;
    $("study-front").hidden = !showingAnswer;
    $("study-back").hidden = showingAnswer;
    $("study-face-label").textContent = showingAnswer ? "QUESTION" : "ANSWER";
    $("study-hint").hidden = !showingAnswer;
    $("study-card").setAttribute("aria-label", showingAnswer ? "Show question" : "Reveal answer");
    $("rating-controls").querySelectorAll("button").forEach((button) => { button.disabled = showingAnswer; });
  });
  $("rating-controls").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-rating]");
    if (!button) return;
    void rateCurrentCard(Number(button.dataset.rating)).catch((error) => setStatus(studyStatus, errorText(error)));
  });
  $("study-exit-button").addEventListener("click", () => {
    void loadDeckData(activeDeck.id)
      .then(() => showView("deck"))
      .catch((error) => setStatus(appStatus, errorText(error)));
  });
  $("study-done-button").addEventListener("click", () => {
    void loadDeckData(activeDeck.id)
      .then(() => showView("deck"))
      .catch((error) => setStatus(appStatus, errorText(error)));
  });
}

async function startApp() {
  attachEventHandlers();
  try {
    const response = await fetch("/api/config");
    const config = await response.json();
    if (!response.ok) throw new Error(config.error || "Could not load application configuration.");
    if (!config.supabaseUrl || !config.supabaseAnonKey) {
      throw new Error("Supabase public configuration is incomplete.");
    }

    supabase = createClient(config.supabaseUrl, config.supabaseAnonKey);
    $("login-form").querySelector('button[type="submit"]').disabled = false;
    $("signup-form").querySelector('button[type="submit"]').disabled = false;
    supabase.auth.onAuthStateChange((event, nextSession) => {
      const previousUserId = session?.user?.id;
      session = nextSession;
      if (!session) {
        clearPrivateState();
      } else {
        showApp();
        if (event === "INITIAL_SESSION" || event === "SIGNED_IN" || previousUserId !== session.user.id) {
          queueMicrotask(() => {
            void loadDashboard().catch((error) => setStatus(appStatus, errorText(error)));
          });
        }
      }
    });
  } catch (error) {
    showAuth();
    setStatus(authStatus, errorText(error));
  }
}

startApp();
