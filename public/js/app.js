import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import {
  getDailyGoalPercent,
  getDueCards,
  filterAndSortDecks,
  filterFlashcards,
  getNextReviewDate,
  getProgress,
  getStudyStreaks,
  isQuizAnswerCorrect,
  parseCsv,
  parseFlashcardRows,
  stringifyCsv,
  shuffleQuizQuestions,
  validateFlashcardImport,
} from "./domain.js";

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
let dashboardDecks = [];
let dashboardCards = [];
let subjects = [];
let tags = [];
let deckTagIdsByDeck = new Map();
let deckLastActivity = new Map();
let reviewHistory = [];
let studyQueue = [];
let studyTotal = 0;
let studiedCount = 0;
let editingCardId = null;
let ratingInProgress = false;
let studyActivity = new Map();
let dailyGoalTarget = 10;
let goalAchievedInStudy = false;
let quizQuestionBank = [];
let quizSession = null;
let importPreviewRows = [];
let importPreviewRequestId = 0;
let xlsxLibraryPromise = null;
const initialMonth = new Date();
let displayedCalendarMonth = new Date(Date.UTC(initialMonth.getUTCFullYear(), initialMonth.getUTCMonth(), 1));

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
  dashboardDecks = [];
  dashboardCards = [];
  subjects = [];
  tags = [];
  deckTagIdsByDeck = new Map();
  deckLastActivity = new Map();
  reviewHistory = [];
  studyQueue = [];
  studyActivity = new Map();
  dailyGoalTarget = 10;
  goalAchievedInStudy = false;
  resetQuizState();
  clearImportPreview();
  $("deck-list").replaceChildren();
  $("flashcard-list").replaceChildren();
  $("deck-tags-list").replaceChildren();
  $("deck-search").value = "";
  $("subject-filter").value = "";
  $("tag-filter").value = "";
  $("difficulty-filter").value = "";
  $("deck-sort").value = "created";
  $("card-search").value = "";
  $("create-subject-form").reset();
  $("create-deck-form").reset();
  $("add-deck-tag-form").reset();
  setStatus($("organization-status"));
  setStatus(appStatus);
  showAuth();
}

function selectAuthForm(view) {
  const isLogin = view === "login";
  $("login-form").hidden = !isLogin;
  $("signup-form").hidden = isLogin;
  $("password-recovery-form").hidden = view !== "recovery";
  $("password-reset-form").hidden = view !== "reset";
  $("show-login").classList.toggle("is-active", isLogin);
  $("show-signup").classList.toggle("is-active", !isLogin);
  $("show-login").setAttribute("aria-selected", String(isLogin));
  $("show-signup").setAttribute("aria-selected", String(!isLogin));
  document.querySelector(".auth-switch").hidden = view === "reset";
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

function renderDailyStudyGoal() {
  const reviewCount = studyActivity.get(todayUtc()) || 0;
  const percent = getDailyGoalPercent(reviewCount, dailyGoalTarget);
  const goalReached = reviewCount >= dailyGoalTarget;
  const progressTrack = document.querySelector(".daily-goal-card .progress-track");

  $("daily-goal-target").value = String(dailyGoalTarget);
  $("daily-goal-progress-text").textContent =
    `${reviewCount} of ${dailyGoalTarget} ${dailyGoalTarget === 1 ? "review" : "reviews"} today`;
  $("daily-goal-percent").textContent = `${percent}%`;
  $("daily-goal-progress-bar").style.width = `${Math.min(100, percent)}%`;
  progressTrack.setAttribute("aria-valuenow", String(Math.min(100, percent)));
  progressTrack.setAttribute("aria-valuetext", `${percent}% of daily goal`);
  const message = $("daily-goal-message");
  message.textContent = goalReached
    ? "Congratulations! You reached your daily study goal."
    : `${dailyGoalTarget - reviewCount} ${dailyGoalTarget - reviewCount === 1 ? "more review" : "more reviews"} to reach your goal.`;
  message.classList.toggle("is-success", goalReached);

  const { currentStreak, longestStreak } = getStudyStreaks(
    [...studyActivity].map(([study_date, count]) => ({ study_date, review_count: count })),
    todayUtc(),
  );
  $("current-study-streak").textContent = `${currentStreak} ${currentStreak === 1 ? "day" : "days"}`;
  $("longest-study-streak").textContent = `${longestStreak} ${longestStreak === 1 ? "day" : "days"}`;
}

function renderStudyCalendar() {
  const grid = $("study-calendar-grid");
  const year = displayedCalendarMonth.getUTCFullYear();
  const month = displayedCalendarMonth.getUTCMonth();
  const monthStart = new Date(Date.UTC(year, month, 1));
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const currentMonth = new Date(`${todayUtc()}T00:00:00.000Z`);
  const isCurrentOrFutureMonth = monthStart >= new Date(Date.UTC(
    currentMonth.getUTCFullYear(),
    currentMonth.getUTCMonth(),
    1,
  ));
  const monthCounts = [];
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
    monthCounts.push(studyActivity.get(date) || 0);
  }
  const maxReviews = Math.max(1, ...monthCounts);
  const cells = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((weekday) => {
    const heading = document.createElement("span");
    heading.className = "calendar-weekday";
    heading.textContent = weekday;
    heading.setAttribute("aria-hidden", "true");
    return heading;
  });

  for (let blank = 0; blank < monthStart.getUTCDay(); blank += 1) {
    const empty = document.createElement("span");
    empty.className = "calendar-empty";
    empty.setAttribute("aria-hidden", "true");
    cells.push(empty);
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
    const count = studyActivity.get(date) || 0;
    const cell = document.createElement("span");
    cell.className = "calendar-day";
    cell.textContent = String(day);
    cell.setAttribute("role", "img");
    cell.setAttribute(
      "aria-label",
      `${new Date(`${date}T00:00:00.000Z`).toLocaleDateString(undefined, {
        month: "long",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      })}: ${count} ${count === 1 ? "review" : "reviews"}`,
    );
    if (count > 0) {
      cell.classList.add("has-activity");
      cell.dataset.level = String(Math.min(4, Math.ceil((count / maxReviews) * 4)));
    }
    if (date === todayUtc()) cell.classList.add("is-today");
    cells.push(cell);
  }

  grid.replaceChildren(...cells);
  $("calendar-month-label").textContent = monthStart.toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  $("calendar-next").disabled = isCurrentOrFutureMonth;
}

async function loadDashboard() {
  if (!session) return;
  const userId = session.user.id;
  setStatus(appStatus);
  showApp();
  showView("dashboard");

  const [
    deckResult,
    cardResult,
    goalResult,
    activityResult,
    subjectResult,
    tagResult,
    deckTagResult,
    recentActivityResult,
  ] = await Promise.all([
    supabase.from("decks").select("id, name, created_at, subject_id, difficulty").order("created_at", { ascending: false }),
    supabase.from("flashcards").select("id, deck_id, review_count, good_easy_count"),
    supabase.from("daily_study_goals").select("daily_target").maybeSingle(),
    supabase.rpc("get_daily_study_activity"),
    supabase.from("subjects").select("id, name").order("name"),
    supabase.from("tags").select("id, name").order("name"),
    supabase.from("deck_tags").select("deck_id, tag_id"),
    supabase.rpc("get_deck_recent_activity"),
  ]);
  if (deckResult.error) throw deckResult.error;
  if (cardResult.error) throw cardResult.error;
  if (goalResult.error) throw goalResult.error;
  if (activityResult.error) throw activityResult.error;
  if (subjectResult.error) throw subjectResult.error;
  if (tagResult.error) throw tagResult.error;
  if (deckTagResult.error) throw deckTagResult.error;
  if (recentActivityResult.error) throw recentActivityResult.error;
  if (!session || session.user.id !== userId) return;

  dashboardDecks = deckResult.data;
  dashboardCards = cardResult.data;
  subjects = subjectResult.data;
  tags = tagResult.data;
  deckTagIdsByDeck = new Map();
  for (const row of deckTagResult.data) {
    const tagIds = deckTagIdsByDeck.get(row.deck_id) || [];
    tagIds.push(row.tag_id);
    deckTagIdsByDeck.set(row.deck_id, tagIds);
  }
  deckLastActivity = new Map(
    recentActivityResult.data
      .filter((row) => row.last_reviewed_at)
      .map((row) => [row.deck_id, row.last_reviewed_at]),
  );
  dailyGoalTarget = goalResult.data?.daily_target ?? 10;
  studyActivity = new Map(activityResult.data.map((day) => [day.study_date, Number(day.review_count)]));
  $("dashboard-deck-count").textContent = String(dashboardDecks.length);
  $("dashboard-card-count").textContent = String(dashboardCards.length);
  renderDailyStudyGoal();
  renderStudyCalendar();
  renderOrganizationControls();
  renderDashboardDecks();
}

function populateSelect(element, placeholder, options, selectedValue = "") {
  const placeholderOption = document.createElement("option");
  placeholderOption.value = "";
  placeholderOption.textContent = placeholder;
  const optionElements = options.map((item) => {
    const option = document.createElement("option");
    option.value = item.id;
    option.textContent = item.name;
    return option;
  });
  element.replaceChildren(placeholderOption, ...optionElements);
  element.value = options.some((item) => item.id === selectedValue) ? selectedValue : "";
}

function renderOrganizationControls() {
  populateSelect($("subject-filter"), "All subjects", subjects, $("subject-filter").value);
  populateSelect($("tag-filter"), "All tags", tags, $("tag-filter").value);
  populateSelect($("new-deck-subject"), "No subject", subjects, $("new-deck-subject").value);
  populateSelect($("deck-subject"), "No subject", subjects, activeDeck?.subject_id || "");
  if (activeDeck) $("deck-difficulty").value = activeDeck.difficulty || "unspecified";
}

function renderDashboardDecks() {
  const decks = filterAndSortDecks(dashboardDecks, {
    search: $("deck-search").value,
    subjectId: $("subject-filter").value,
    tagId: $("tag-filter").value,
    difficulty: $("difficulty-filter").value,
    sort: $("deck-sort").value,
    deckTagIds: deckTagIdsByDeck,
    lastActivity: deckLastActivity,
  });
  const cardCounts = new Map();
  for (const card of dashboardCards) {
    cardCounts.set(card.deck_id, (cardCounts.get(card.deck_id) || 0) + 1);
  }
  const subjectNames = new Map(subjects.map((subject) => [subject.id, subject.name]));
  const tagNames = new Map(tags.map((tag) => [tag.id, tag.name]));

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
    const meta = document.createElement("div");
    meta.className = "deck-card-meta";
    const count = document.createElement("span");
    const deckCardsCount = cardCounts.get(deck.id) || 0;
    count.textContent = `${deckCardsCount} ${deckCardsCount === 1 ? "card" : "cards"}`;
    const date = document.createElement("span");
    date.textContent = new Date(deck.created_at).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    meta.append(count, date);

    const labels = document.createElement("div");
    labels.className = "deck-card-labels";
    const subjectLabel = document.createElement("span");
    subjectLabel.className = "deck-label";
    subjectLabel.textContent = subjectNames.get(deck.subject_id) || "No subject";
    labels.append(subjectLabel);
    const difficultyLabel = document.createElement("span");
    difficultyLabel.className = "deck-label deck-label-neutral";
    difficultyLabel.textContent = (deck.difficulty || "unspecified").replace(/^./, (letter) => letter.toUpperCase());
    labels.append(difficultyLabel);
    for (const tagId of deckTagIdsByDeck.get(deck.id) || []) {
      const tagLabel = document.createElement("span");
      tagLabel.className = "deck-label deck-label-neutral";
      tagLabel.textContent = tagNames.get(tagId) || "";
      if (tagLabel.textContent) labels.append(tagLabel);
    }

    openButton.append(top, title, meta, labels);
    deckCard.append(openButton);
    return deckCard;
  }));
  $("empty-decks").hidden = dashboardDecks.length !== 0;
  $("no-deck-results").hidden = decks.length !== 0 || dashboardDecks.length === 0;
}

async function loadDeckData(deckId) {
  if (!session) throw new Error("Please sign in again to continue.");
  const userId = session.user.id;

  const deckResult = await supabase
    .from("decks")
    .select("id, name, created_at, subject_id, difficulty")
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
  renderOrganizationControls();
  renderDeckOrganization();
  renderDeckCards();
  renderDeckProgress();
}

async function openDeck(deckId) {
  resetQuizState();
  clearImportPreview();
  $("card-search").value = "";
  setStatus(appStatus);
  await loadDeckData(deckId);
  showView("deck");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function resetQuizState() {
  quizQuestionBank = [];
  quizSession = null;
  importPreviewRows = [];
  $("ai-drafts").replaceChildren();
  $("ai-drafts").hidden = true;
  setStatus(aiStatus);
  $("ai-assistant-results").replaceChildren();
  $("ai-assistant-results").hidden = true;
  setStatus($("ai-assistant-status"));
  $("ai-assistant-form").reset();
  updateStudyAssistantTaskFields();
  $("quiz-drafts").replaceChildren();
  $("quiz-drafts").hidden = true;
  $("quiz-notes").value = "";
  $("quiz-workspace").hidden = true;
  $("quiz-results").hidden = true;
  $("quiz-start-button").hidden = false;
  $("quiz-start-button").disabled = false;
  $("quiz-start-button").textContent = "Start quiz";
  setStatus($("quiz-status"));
  setStatus($("quiz-generation-status"));
}

function renderDeckOrganization() {
  if (!activeDeck) return;
  const tagsById = new Map(tags.map((tag) => [tag.id, tag]));
  const tagIds = deckTagIdsByDeck.get(activeDeck.id) || [];
  const list = $("deck-tags-list");
  if (tagIds.length === 0) {
    const empty = document.createElement("span");
    empty.className = "muted";
    empty.textContent = "No topic tags yet.";
    list.replaceChildren(empty);
    return;
  }

  list.replaceChildren(...tagIds.filter((tagId) => tagsById.has(tagId)).map((tagId) => {
    const tag = tagsById.get(tagId);
    const chip = document.createElement("span");
    chip.className = "deck-tag-chip";
    const label = document.createElement("span");
    label.textContent = tag.name;
    const remove = document.createElement("button");
    remove.className = "deck-tag-remove";
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove ${tag.name} tag`);
    remove.addEventListener("click", () => {
      void removeDeckTag(tagId, remove);
    });
    chip.append(label, remove);
    return chip;
  }));
}

async function removeDeckTag(tagId, button) {
  if (!activeDeck || !session) return;
  const deckId = activeDeck.id;
  const userId = session.user.id;
  button.disabled = true;
  try {
    const { error } = await supabase
      .from("deck_tags")
      .delete()
      .eq("deck_id", deckId)
      .eq("tag_id", tagId);
    if (error) throw error;
    if (session?.user?.id !== userId) return;
    deckTagIdsByDeck.set(
      deckId,
      (deckTagIdsByDeck.get(deckId) || []).filter((id) => id !== tagId),
    );
    renderDashboardDecks();
    if (activeDeck?.id === deckId && session?.user?.id === userId) {
      renderDeckOrganization();
      setStatus($("organization-status"), "Topic tag removed.", true);
    }
  } catch (error) {
    if (activeDeck?.id === deckId && session?.user?.id === userId) {
      setStatus($("organization-status"), errorText(error));
    }
  } finally {
    button.disabled = false;
  }
}

function renderDeckCards() {
  const list = $("flashcard-list");
  const visibleCards = filterFlashcards(deckCards, $("card-search").value);
  list.replaceChildren(...visibleCards.map((card) => {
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
  $("empty-cards").hidden = deckCards.length !== 0;
  $("no-card-results").hidden = visibleCards.length !== 0 || deckCards.length === 0;
}

function clearImportPreview() {
  importPreviewRequestId += 1;
  importPreviewRows = [];
  $("import-preview-rows").replaceChildren();
  $("import-preview-summary").textContent = "";
  $("import-preview").hidden = true;
  $("import-selected-button").disabled = true;
  $("import-selected-button").textContent = "Import selected rows";
  $("import-cards-form").reset();
  setStatus($("import-status"));
}

function updateImportSelectionButton() {
  const selectedCount = importPreviewRows.filter((row) => row.importable && row.selected).length;
  const button = $("import-selected-button");
  button.disabled = selectedCount === 0;
  button.textContent = `Import selected (${selectedCount})`;
}

function renderImportPreview() {
  const body = $("import-preview-rows");
  body.replaceChildren(...importPreviewRows.map((row, index) => {
    const tableRow = document.createElement("tr");
    tableRow.dataset.state = row.status;
    const selectionCell = document.createElement("td");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = row.importable && row.selected;
    checkbox.disabled = !row.importable;
    checkbox.setAttribute("aria-label", `Include row ${row.sourceRow}`);
    checkbox.addEventListener("change", () => {
      importPreviewRows[index].selected = checkbox.checked;
      updateImportSelectionButton();
    });
    selectionCell.append(checkbox);

    const rowNumber = document.createElement("td");
    rowNumber.textContent = String(row.sourceRow);
    const question = document.createElement("td");
    question.textContent = row.front_text || "—";
    const answer = document.createElement("td");
    answer.textContent = row.back_text || "—";
    const validation = document.createElement("td");
    validation.textContent = row.status === "valid" ? "Ready to import" : row.message;
    tableRow.append(selectionCell, rowNumber, question, answer, validation);
    return tableRow;
  }));
  const readyCount = importPreviewRows.filter((row) => row.importable).length;
  const duplicateCount = importPreviewRows.filter((row) => row.status === "duplicate").length;
  const invalidCount = importPreviewRows.filter((row) => row.status === "invalid").length;
  $("import-preview-summary").textContent =
    `${importPreviewRows.length} rows: ${readyCount} ready, ${duplicateCount} duplicate, ${invalidCount} invalid.`;
  $("import-preview").hidden = false;
  updateImportSelectionButton();
}

async function loadXlsxLibrary() {
  if (window.XLSX?.read && window.XLSX?.utils) return window.XLSX;
  if (!xlsxLibraryPromise) {
    xlsxLibraryPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js";
      script.async = true;
      script.onload = () => {
        if (window.XLSX?.read && window.XLSX?.utils) resolve(window.XLSX);
        else reject(new Error("The spreadsheet library loaded without its expected API."));
      };
      script.onerror = () => reject(new Error("Could not load XLSX support. Check your internet connection and try again."));
      document.head.append(script);
    });
  }
  try {
    return await xlsxLibraryPromise;
  } catch (error) {
    xlsxLibraryPromise = null;
    throw error;
  }
}

function downloadFile(filename, contents, contentType) {
  const url = URL.createObjectURL(new Blob([contents], { type: contentType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function deckExportBaseName() {
  const slug = activeDeck?.name
    ?.toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug ? `${slug}-flashcards` : "flashcards";
}

function csvRowsForCards(cards) {
  return [
    ["Question", "Answer"],
    ...cards.map((card) => [card.front_text, card.back_text]),
  ];
}

function downloadCsv(filename, rows) {
  downloadFile(filename, `\uFEFF${stringifyCsv(rows)}`, "text/csv;charset=utf-8");
}

async function downloadXlsx(filename, rows) {
  const XLSX = await loadXlsxLibrary();
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  XLSX.utils.book_append_sheet(workbook, sheet, "Flashcards");
  const file = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
  downloadFile(
    filename,
    file,
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
}

async function readFlashcardFile(file) {
  if (file.size > 5 * 1024 * 1024) {
    throw new RangeError("Choose a file smaller than 5 MB.");
  }

  let matrix;
  if (file.name.toLowerCase().endsWith(".csv")) {
    matrix = parseCsv(await file.text());
  } else if (file.name.toLowerCase().endsWith(".xlsx")) {
    const XLSX = await loadXlsxLibrary();
    const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", sheetRows: 1_002 });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) throw new RangeError("The workbook does not contain a worksheet.");
    matrix = XLSX.utils.sheet_to_json(workbook.Sheets[firstSheetName], {
      header: 1,
      defval: "",
      raw: false,
      blankrows: false,
    });
  } else {
    throw new RangeError("Choose a .csv or .xlsx file.");
  }
  if (matrix.length > 1_001) throw new RangeError("Import files can contain up to 1,000 data rows.");
  const rows = parseFlashcardRows(matrix);
  if (rows.length === 0) throw new RangeError("The file has a header but no flashcard rows.");
  return rows;
}

async function loadDeckFrontTexts(deckId) {
  const pageSize = 500;
  const cards = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase
      .from("flashcards")
      .select("id, front_text")
      .eq("deck_id", deckId)
      .order("id")
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    cards.push(...data);
    if (data.length < pageSize) return cards;
  }
}

async function previewFlashcardImport(event) {
  event.preventDefault();
  const requestId = ++importPreviewRequestId;
  importPreviewRows = [];
  $("import-preview-rows").replaceChildren();
  $("import-preview").hidden = true;
  setStatus($("import-status"));
  if (!activeDeck || !session) {
    setStatus($("import-status"), "Open a deck and sign in before importing flashcards.");
    return;
  }
  const file = $("import-cards-file").files[0];
  if (!file) {
    setStatus($("import-status"), "Choose a CSV or XLSX file first.");
    return;
  }
  const deckId = activeDeck.id;
  const userId = session.user.id;
  const button = $("preview-import-button");
  button.disabled = true;
  button.textContent = "Preparing preview...";
  try {
    const rows = await readFlashcardFile(file);
    if (requestId !== importPreviewRequestId || activeDeck?.id !== deckId || session?.user?.id !== userId) return;
    const existingCards = await loadDeckFrontTexts(deckId);
    if (requestId !== importPreviewRequestId || activeDeck?.id !== deckId || session?.user?.id !== userId) return;

    importPreviewRows = validateFlashcardImport(rows, existingCards);
    renderImportPreview();
    setStatus($("import-status"), "Review the preview. Invalid and duplicate rows cannot be selected.");
  } catch (error) {
    if (requestId === importPreviewRequestId && activeDeck?.id === deckId && session?.user?.id === userId) {
      setStatus($("import-status"), errorText(error));
    }
  } finally {
    button.disabled = false;
    button.textContent = "Preview import";
  }
}

async function importSelectedFlashcards() {
  if (!activeDeck || !session) return;
  const deckId = activeDeck.id;
  const userId = session.user.id;
  const requestId = importPreviewRequestId;
  const button = $("import-selected-button");
  const selectedBeforeRefresh = new Map(
    importPreviewRows.map((row) => [row.sourceRow, row.importable && row.selected]),
  );
  button.disabled = true;
  button.textContent = "Checking duplicates...";
  try {
    const existingCards = await loadDeckFrontTexts(deckId);
    if (requestId !== importPreviewRequestId || activeDeck?.id !== deckId || session?.user?.id !== userId) return;

    const refreshedRows = validateFlashcardImport(importPreviewRows, existingCards)
      .map((row) => ({
        ...row,
        selected: row.importable && selectedBeforeRefresh.get(row.sourceRow) === true,
      }));
    const becameDuplicates = refreshedRows.some((row) =>
      selectedBeforeRefresh.get(row.sourceRow) === true && !row.importable
    );
    importPreviewRows = refreshedRows;
    renderImportPreview();
    if (becameDuplicates) {
      setStatus($("import-status"), "Some selected rows are now duplicates. Review the updated preview before importing.");
      return;
    }

    const selectedRows = importPreviewRows.filter((row) => row.importable && row.selected);
    if (selectedRows.length === 0) {
      setStatus($("import-status"), "Select at least one valid row to import.");
      return;
    }
    button.disabled = true;
    button.textContent = "Importing...";
    const { error } = await supabase.from("flashcards").insert(selectedRows.map((row) => ({
      deck_id: deckId,
      front_text: row.front_text,
      back_text: row.back_text,
    })));
    if (error) throw error;
    if (activeDeck?.id !== deckId || session?.user?.id !== userId) return;

    const importedCount = selectedRows.length;
    clearImportPreview();
    setStatus($("import-status"), `${importedCount} flashcards imported.`, true);
    try {
      await loadDeckData(deckId);
    } catch (error) {
      setStatus(appStatus, `Flashcards were imported, but the deck could not refresh: ${errorText(error)}`);
    }
  } catch (error) {
    if (activeDeck?.id === deckId && session?.user?.id === userId) {
      setStatus($("import-status"), errorText(error));
    }
  } finally {
    if (requestId === importPreviewRequestId) {
      if (importPreviewRows.length > 0) updateImportSelectionButton();
      else button.disabled = true;
    }
  }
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
    const congratulations = $("study-goal-congratulations");
    congratulations.hidden = !goalAchievedInStudy;
    congratulations.textContent = goalAchievedInStudy
      ? "Congratulations! You reached your daily study goal."
      : "";
    renderDeckProgress();
    return;
  }

  $("study-card").hidden = false;
  $("rating-controls").hidden = false;
  $("study-complete").hidden = true;
  $("study-goal-congratulations").hidden = true;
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
  goalAchievedInStudy = false;
  $("study-deck-name").textContent = activeDeck.name;
  setStatus(appStatus);
  showView("study");
  setStudyCard();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function rateCurrentCard(rating) {
  const card = studyQueue[0];
  if (!card || $("study-back").hidden || ratingInProgress) return;
  ratingInProgress = true;
  const ratingButtons = $("rating-controls").querySelectorAll("button");
  ratingButtons.forEach((button) => { button.disabled = true; });
  try {
    const { data: nextReviewDate, error } = await supabase.rpc("submit_flashcard_review", {
      p_flashcard_id: card.id,
      p_rating: rating,
    });
    if (error) throw error;

    const reviewedAt = new Date().toISOString();
    const todayReviewCount = studyActivity.get(todayUtc()) || 0;
    studyActivity.set(todayUtc(), todayReviewCount + 1);
    if (todayReviewCount < dailyGoalTarget && todayReviewCount + 1 >= dailyGoalTarget) {
      goalAchievedInStudy = true;
    }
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
    if (goalAchievedInStudy) {
      setStatus(studyStatus, "Congratulations! You reached your daily study goal.", true);
    }
  } catch (error) {
    ratingButtons.forEach((button) => { button.disabled = false; });
    throw error;
  } finally {
    ratingInProgress = false;
  }
}

function createDraftCard(draft, index) {
  const deckId = activeDeck?.id;
  const userId = session?.user?.id;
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
    void approveDraft(card, question, answer, approve, deckId, userId)
      .catch((error) => setStatus(aiStatus, errorText(error)));
  });
  actions.append(reject, approve);
  card.append(fields, actions);
  return card;
}

async function approveDraft(draftElement, question, answer, button, deckId, userId) {
  if (!deckId || !userId || activeDeck?.id !== deckId || session?.user?.id !== userId) {
    setStatus(aiStatus, "Open the original deck and sign in before approving this draft.");
    return;
  }
  const frontText = question.value.trim();
  const backText = answer.value.trim();
  if (!frontText || !backText || frontText.length > 1_000 || backText.length > 3_000) {
    setStatus(aiStatus, "Add a question and answer within the length limits before approving.");
    return;
  }
  button.disabled = true;
  try {
    const { error } = await supabase.from("flashcards").insert({
      deck_id: deckId,
      front_text: frontText,
      back_text: backText,
    });
    if (error) throw error;
    draftElement.remove();
    if ($("ai-drafts").childElementCount === 0) $("ai-drafts").hidden = true;
    if (activeDeck?.id === deckId && session?.user?.id === userId) {
      setStatus(aiStatus, "Approved card saved to this deck.", true);
      await loadDeckData(deckId);
    }
  } catch (error) {
    button.disabled = false;
    throw error;
  }
}

async function generateDrafts(event) {
  event.preventDefault();
  setStatus(aiStatus);
  if (!activeDeck || !session) {
    setStatus(aiStatus, "Open a deck and sign in before generating flashcards.");
    return;
  }
  const deckId = activeDeck.id;
  const userId = session.user.id;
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
    if (activeDeck?.id !== deckId || session?.user?.id !== userId) return;
    if (!response.ok) throw new Error(result.error || "Could not generate flashcards.");
    if (!Array.isArray(result.flashcards)) throw new Error("The AI returned invalid flashcard data.");

    const draftList = $("ai-drafts");
    draftList.replaceChildren(...result.flashcards.map(createDraftCard));
    draftList.hidden = result.flashcards.length === 0;
    setStatus(aiStatus, `${result.flashcards.length} drafts ready. Edit each one, then approve or reject it.`, true);
  } catch (error) {
    if (activeDeck?.id === deckId && session?.user?.id === userId) {
      setStatus(aiStatus, errorText(error));
    }
  } finally {
    button.disabled = false;
    button.textContent = "Generate drafts";
  }
}

function quizTypeLabel(type) {
  return {
    multiple_choice: "Multiple choice",
    true_false: "True or false",
    short_answer: "Short answer",
  }[type] || "Quiz question";
}

function renderQuizQuestion() {
  const question = quizSession.questions[quizSession.index];
  $("quiz-question-count").textContent =
    `Question ${quizSession.index + 1} of ${quizSession.questions.length}`;
  $("quiz-question-type").textContent = quizTypeLabel(question.question_type);
  $("quiz-question").textContent = question.question_text;
  $("quiz-feedback").textContent = "";
  $("quiz-feedback").classList.remove("is-success");
  $("quiz-next-button").hidden = true;
  $("quiz-next-button").disabled = false;
  $("quiz-next-button").textContent =
    quizSession.index === quizSession.questions.length - 1 ? "See results" : "Next question";

  const choices = $("quiz-choice-options");
  choices.replaceChildren();
  const shortAnswerForm = $("quiz-short-answer-form");
  if (question.question_type === "short_answer") {
    shortAnswerForm.hidden = false;
    $("quiz-short-answer").value = "";
    $("quiz-short-answer").disabled = false;
    shortAnswerForm.querySelector('button[type="submit"]').disabled = false;
    choices.hidden = true;
    return;
  }

  shortAnswerForm.hidden = true;
  choices.hidden = false;
  for (const option of question.options) {
    const button = document.createElement("button");
    button.className = "quiz-choice-button";
    button.type = "button";
    button.textContent = option;
    button.addEventListener("click", () => submitQuizAnswer(option));
    choices.append(button);
  }
}

async function submitQuizAnswer(answer) {
  if (!quizSession || quizSession.answered || quizSession.submitting) return;
  const activeSession = quizSession;
  const question = activeSession.questions[activeSession.index];
  activeSession.submitting = true;
  $("quiz-short-answer").disabled = true;
  $("quiz-short-answer-form").querySelector('button[type="submit"]').disabled = true;
  $("quiz-choice-options").querySelectorAll("button").forEach((button) => { button.disabled = true; });

  try {
    const { data: result, error } = await supabase.rpc("submit_quiz_answer", {
      p_session_id: activeSession.id,
      p_question_id: question.id,
      p_question_source: question.source,
      p_answer: answer,
    });
    if (error) throw error;
    if (quizSession !== activeSession) return;
    if (
      !result ||
      typeof result.is_correct !== "boolean" ||
      typeof result.answer !== "string" ||
      typeof result.correct_answer !== "string"
    ) {
      throw new Error("The quiz answer could not be checked. Please try again.");
    }

    activeSession.answered = true;
    activeSession.answers.push({
      question_type: question.question_type,
      question: question.question_text,
      answer: result.answer,
      correct_answer: result.correct_answer,
      explanation: typeof result.explanation === "string" ? result.explanation : "",
      is_correct: result.is_correct,
    });

    const feedback = $("quiz-feedback");
    feedback.textContent = result.is_correct
      ? `Correct!${result.explanation ? ` ${result.explanation}` : ""}`
      : `Not quite. The correct answer is: ${result.correct_answer}.${result.explanation ? ` ${result.explanation}` : ""}`;
    feedback.classList.toggle("is-success", result.is_correct);
    $("quiz-next-button").hidden = false;
  } catch (error) {
    if (quizSession === activeSession) {
      setStatus($("quiz-status"), errorText(error));
      $("quiz-short-answer").disabled = false;
      $("quiz-short-answer-form").querySelector('button[type="submit"]').disabled = false;
      $("quiz-choice-options").querySelectorAll("button").forEach((button) => { button.disabled = false; });
    }
  } finally {
    activeSession.submitting = false;
  }
}

async function finishQuiz() {
  if (!quizSession || quizSession.finishing) return;
  const activeSession = quizSession;
  activeSession.finishing = true;
  $("quiz-next-button").disabled = true;
  let result;
  try {
    const response = await supabase.rpc("finish_quiz", { p_session_id: activeSession.id });
    if (response.error) throw response.error;
    result = response.data;
    if (quizSession !== activeSession) return;
    if (
      !result ||
      !Number.isInteger(result.score) ||
      !Number.isInteger(result.total_questions) ||
      !Array.isArray(result.responses)
    ) {
      throw new Error("The quiz result could not be loaded. Please try again.");
    }
  } catch (error) {
    if (quizSession === activeSession) {
      setStatus($("quiz-status"), `The quiz attempt could not be saved: ${errorText(error)}`);
      $("quiz-next-button").disabled = false;
    }
    activeSession.finishing = false;
    return;
  }

  const answers = result.responses;
  const correctCount = result.score;
  const totalQuestions = result.total_questions;
  const accuracy = Math.round((correctCount / totalQuestions) * 100);
  $("quiz-workspace").hidden = true;
  $("quiz-results").hidden = false;
  $("quiz-start-button").hidden = false;
  $("quiz-score").textContent =
    `You got ${correctCount} of ${totalQuestions} correct (${accuracy}% accuracy).`;

  const incorrectAnswers = answers.filter((answer) => !answer.is_correct);
  const incorrectList = $("quiz-incorrect-list");
  incorrectList.replaceChildren(...incorrectAnswers.map((answer) => {
    const item = document.createElement("li");
    const prompt = document.createElement("p");
    prompt.textContent = answer.question;
    const response = document.createElement("p");
    response.className = "quiz-answer-label";
    response.textContent = `Your answer: ${answer.answer}`;
    const correct = document.createElement("p");
    correct.className = "quiz-answer-label";
    correct.textContent = `Correct answer: ${answer.correct_answer}`;
    item.append(prompt, response, correct);
    if (answer.explanation) {
      const explanation = document.createElement("p");
      explanation.className = "quiz-answer-label";
      explanation.textContent = answer.explanation;
      item.append(explanation);
    }
    return item;
  }));
  $("quiz-incorrect-section").hidden = incorrectAnswers.length === 0;
  setStatus($("quiz-status"), "Quiz attempt saved.", true);
}

function beginQuiz(sessionId) {
  const shuffled = shuffleQuizQuestions(quizQuestionBank);
  const questions = shuffled;
  if (questions.length === 0) {
    setStatus($("quiz-status"), "Add flashcards or approve quiz questions before starting a quiz.");
    return;
  }

  quizSession = {
    id: sessionId,
    questions,
    answers: [],
    index: 0,
    answered: false,
    submitting: false,
    finishing: false,
  };
  $("quiz-results").hidden = true;
  $("quiz-workspace").hidden = false;
  $("quiz-start-button").hidden = true;
  renderQuizQuestion();
}

async function startQuiz() {
  if (!activeDeck || !session) return;
  const deckId = activeDeck.id;
  const userId = session.user.id;
  const button = $("quiz-start-button");
  button.disabled = true;
  button.textContent = "Loading quiz...";
  $("quiz-workspace").hidden = true;
  $("quiz-results").hidden = true;
  quizQuestionBank = [];
  quizSession = null;
  setStatus($("quiz-status"));
  try {
    const { data, error } = await supabase.rpc("start_quiz", {
      p_deck_id: deckId,
      p_question_count: Number($("quiz-count").value),
    });
    if (error) throw error;
    if (!activeDeck || activeDeck.id !== deckId || session?.user?.id !== userId) return;
    if (!data || !Array.isArray(data.questions)) {
      throw new Error("The quiz questions could not be loaded. Please try again.");
    }
    if (data.questions.length === 0 || !data.session_id) {
      setStatus($("quiz-status"), "Add flashcards or approve quiz questions before starting a quiz.");
      return;
    }
    quizQuestionBank = data.questions;
    if (data.used_flashcards) {
      setStatus($("quiz-status"), "No saved quiz questions yet; using this deck's flashcards for short-answer practice.");
    }
    beginQuiz(data.session_id);
  } catch (error) {
    setStatus($("quiz-status"), errorText(error));
  } finally {
    button.disabled = false;
    button.textContent = "Start quiz";
  }
}

function createQuizDraftCard(
  draft,
  index,
  targetList = $("quiz-drafts"),
  statusElement = $("quiz-generation-status"),
) {
  const deckId = activeDeck?.id;
  const userId = session?.user?.id;
  const card = document.createElement("article");
  card.className = "quiz-draft-card";
  const type = document.createElement("p");
  type.className = "quiz-draft-type";
  type.textContent = `Draft ${index + 1} · ${quizTypeLabel(draft.question_type)}`;

  const fields = document.createElement("div");
  fields.className = "quiz-draft-fields";
  const addField = (labelText, value, maxLength, className = "") => {
    const label = document.createElement("label");
    label.textContent = labelText;
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.maxLength = maxLength;
    textarea.required = labelText !== "Explanation";
    textarea.setAttribute("aria-label", `Draft ${index + 1} ${labelText.toLowerCase()}`);
    if (className) textarea.className = className;
    label.append(textarea);
    fields.append(label);
    return textarea;
  };
  const question = addField("Question", draft.question, 1_000);
  const answer = addField("Correct answer", draft.correct_answer, 3_000);
  const options = draft.question_type === "multiple_choice"
    ? addField("Answer choices (one per line)", draft.options.join("\n"), 2_500)
    : null;
  const explanation = addField("Explanation", draft.explanation, 3_000);

  const actions = document.createElement("div");
  actions.className = "quiz-draft-actions";
  const reject = document.createElement("button");
  reject.className = "button draft-reject small-button";
  reject.type = "button";
  reject.textContent = "Reject";
  reject.addEventListener("click", () => {
    card.remove();
    if (targetList.childElementCount === 0) targetList.hidden = true;
  });
  const approve = document.createElement("button");
  approve.className = "button button-primary small-button";
  approve.type = "button";
  approve.textContent = "Approve and save";
  approve.addEventListener("click", () => {
    void approveQuizDraft(card, {
      question,
      answer,
      options,
      explanation,
      questionType: draft.question_type,
    }, approve, statusElement, deckId, userId, targetList);
  });
  actions.append(reject, approve);
  card.append(type, fields, actions);
  return card;
}

async function approveQuizDraft(card, fields, button, statusElement, deckId, userId, targetList) {
  if (!deckId || !userId || activeDeck?.id !== deckId || session?.user?.id !== userId) {
    setStatus(statusElement, "Open the original deck and sign in before approving this draft.");
    return;
  }
  const questionText = fields.question.value.trim();
  const correctAnswer = fields.answer.value.trim();
  const explanation = fields.explanation.value.trim();
  const options = fields.options
    ? fields.options.value.split(/\r?\n/).map((option) => option.trim()).filter(Boolean)
    : fields.questionType === "true_false" ? ["True", "False"] : [];
  if (!questionText || !correctAnswer || questionText.length > 1_000 || correctAnswer.length > 3_000 || explanation.length > 3_000) {
    setStatus(statusElement, "Questions and answers are required, and all fields must fit the length limits.");
    return;
  }
  if (
    (fields.questionType === "multiple_choice" && (
      options.length < 2 ||
      options.length > 5 ||
      options.some((option) => option.length > 500) ||
      new Set(options.map((option) => option.toLowerCase())).size !== options.length ||
      !options.some((option) => isQuizAnswerCorrect(option, correctAnswer))
    )) ||
    (fields.questionType === "true_false" && !["true", "false"].includes(correctAnswer.toLowerCase()))
  ) {
    setStatus(statusElement, "Check the answer choices and correct answer before saving.");
    return;
  }

  const savedAnswer = fields.questionType === "true_false"
    ? correctAnswer.toLowerCase() === "true" ? "True" : "False"
    : fields.questionType === "multiple_choice"
      ? options.find((option) => isQuizAnswerCorrect(option, correctAnswer))
      : correctAnswer;
  button.disabled = true;
  try {
    const { error } = await supabase.from("quiz_questions").insert({
      deck_id: deckId,
      question_type: fields.questionType,
      question_text: questionText,
      options,
      correct_answer: savedAnswer,
      explanation,
    });
    if (error) throw error;
    card.remove();
    if (targetList.childElementCount === 0) targetList.hidden = true;
    if (activeDeck?.id === deckId && session?.user?.id === userId) {
      setStatus(statusElement, "Approved quiz question saved.", true);
    }
  } catch (error) {
    if (activeDeck?.id === deckId && session?.user?.id === userId) {
      setStatus(statusElement, errorText(error));
    }
  } finally {
    button.disabled = false;
  }
}

async function generateQuizDrafts(event) {
  event.preventDefault();
  setStatus($("quiz-generation-status"));
  if (!activeDeck || !session) {
    setStatus($("quiz-generation-status"), "Open a deck and sign in before generating quiz questions.");
    return;
  }
  const deckId = activeDeck.id;
  const userId = session.user.id;
  const button = $("quiz-generate-button");
  const questionTypes = [...document.querySelectorAll('input[name="quiz-type"]:checked')]
    .map((input) => input.value);
  if (questionTypes.length === 0) {
    setStatus($("quiz-generation-status"), "Select at least one question type.");
    return;
  }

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
        mode: "quiz",
        notes: $("quiz-notes").value,
        count: Number($("quiz-generation-count").value),
        questionTypes,
      }),
    });
    const result = await response.json();
    if (!activeDeck || activeDeck.id !== deckId || session?.user?.id !== userId) return;
    if (!response.ok) throw new Error(result.error || "Could not generate quiz questions.");
    if (!Array.isArray(result.questions)) throw new Error("The AI returned invalid quiz data.");

    const draftList = $("quiz-drafts");
    draftList.replaceChildren(...result.questions.map((draft, index) =>
      createQuizDraftCard(draft, index, draftList, $("quiz-generation-status"))
    ));
    draftList.hidden = result.questions.length === 0;
    setStatus(
      $("quiz-generation-status"),
      `${result.questions.length} quiz drafts ready. Edit each one, then approve or reject it.`,
      true,
    );
  } catch (error) {
    setStatus($("quiz-generation-status"), errorText(error));
  } finally {
    button.disabled = false;
    button.textContent = "Generate quiz drafts";
  }
}

function updateStudyAssistantTaskFields() {
  const task = $("ai-assistant-task").value;
  const isAnswerExplanation = task === "explain_answer";
  const isQuestionTask = task === "practice_exam" || task === "revision_questions";
  const answerFields = $("ai-assistant-answer-fields");
  const questionOptions = $("ai-assistant-question-options");
  const notes = $("ai-assistant-notes");

  answerFields.hidden = !isAnswerExplanation;
  answerFields.disabled = !isAnswerExplanation;
  questionOptions.hidden = !isQuestionTask;
  questionOptions.disabled = !isQuestionTask;
  notes.required = !isAnswerExplanation;
  notes.minLength = isAnswerExplanation ? 0 : 20;
  $("ai-assistant-notes").placeholder = isAnswerExplanation
    ? "Optional: add study notes that provide context for the explanation."
    : "Paste at least 20 characters of study notes...";
  $("ai-assistant-submit").textContent = isQuestionTask
    ? "Generate question drafts"
    : "Generate response";
}

function createAssistantTextDraft(text) {
  const draft = document.createElement("article");
  draft.className = "ai-assistant-text-draft";
  const editor = document.createElement("textarea");
  editor.value = text;
  editor.maxLength = 8_000;
  editor.setAttribute("aria-label", "Edit AI response draft");

  const actions = document.createElement("div");
  actions.className = "ai-assistant-draft-actions";
  const reject = document.createElement("button");
  reject.className = "button draft-reject small-button";
  reject.type = "button";
  reject.textContent = "Reject";
  reject.addEventListener("click", () => {
    draft.remove();
    if ($("ai-assistant-results").childElementCount === 0) {
      $("ai-assistant-results").hidden = true;
    }
  });
  const approve = document.createElement("button");
  approve.className = "button button-primary small-button";
  approve.type = "button";
  approve.textContent = "Approve and keep";
  approve.addEventListener("click", () => {
    const approvedText = editor.value.trim();
    if (!approvedText) {
      setStatus($("ai-assistant-status"), "Add some response text before approving.");
      return;
    }
    editor.value = approvedText;
    editor.disabled = true;
    approve.disabled = true;
    approve.textContent = "Approved";
    const copy = document.createElement("button");
    copy.className = "button button-quiet small-button";
    copy.type = "button";
    copy.textContent = "Copy approved text";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(approvedText);
        setStatus($("ai-assistant-status"), "Approved response copied.", true);
      } catch (error) {
        setStatus($("ai-assistant-status"), `Could not copy the response: ${errorText(error)}`);
      }
    });
    actions.prepend(copy);
    setStatus(
      $("ai-assistant-status"),
      "Response approved for this session. It is not saved to your account.",
      true,
    );
  });
  actions.append(reject, approve);
  draft.append(editor, actions);
  return draft;
}

async function generateStudyAssistantResponse(event) {
  event.preventDefault();
  const status = $("ai-assistant-status");
  setStatus(status);
  if (!activeDeck || !session) {
    setStatus(status, "Open a deck and sign in before using the study assistant.");
    return;
  }
  const deckId = activeDeck.id;
  const userId = session.user.id;
  const task = $("ai-assistant-task").value;
  const questionTypes = [...document.querySelectorAll('input[name="assistant-question-type"]:checked')]
    .map((input) => input.value);
  const isQuestionTask = task === "practice_exam" || task === "revision_questions";
  if (isQuestionTask && questionTypes.length === 0) {
    setStatus(status, "Select at least one question type.");
    return;
  }

  const button = $("ai-assistant-submit");
  button.disabled = true;
  button.textContent = "Generating...";
  const requestBody = {
    mode: "assistant",
    task,
    notes: $("ai-assistant-notes").value,
    count: isQuestionTask ? Number($("ai-assistant-count").value) : 1,
  };
  if (isQuestionTask) requestBody.questionTypes = questionTypes;
  if (task === "explain_answer") {
    requestBody.question = $("ai-assistant-question").value;
    requestBody.studentAnswer = $("ai-assistant-student-answer").value;
    requestBody.correctAnswer = $("ai-assistant-correct-answer").value;
  }

  try {
    const response = await fetch("/api/generate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify(requestBody),
    });
    const result = await response.json();
    if (activeDeck?.id !== deckId || session?.user?.id !== userId) return;
    if (!response.ok) throw new Error(result.error || "Could not generate study content.");

    const results = $("ai-assistant-results");
    results.replaceChildren();
    if (isQuestionTask) {
      if (!Array.isArray(result.questions)) throw new Error("The AI returned invalid question data.");
      results.classList.add("quiz-draft-list");
      results.replaceChildren(...result.questions.map((draft, index) =>
        createQuizDraftCard(draft, index, results, status)
      ));
      setStatus(
        status,
        `${result.questions.length} question drafts ready. Edit each one, then approve and save it to this deck or reject it.`,
        true,
      );
    } else {
      if (typeof result.text !== "string" || !result.text.trim()) {
        throw new Error("The AI returned invalid study content.");
      }
      results.classList.remove("quiz-draft-list");
      results.append(createAssistantTextDraft(result.text));
      setStatus(status, "Review and edit the response. It will not be saved unless you explicitly approve it.", true);
    }
    results.hidden = false;
  } catch (error) {
    if (activeDeck?.id === deckId && session?.user?.id === userId) {
      setStatus(status, errorText(error));
    }
  } finally {
    button.disabled = false;
    updateStudyAssistantTaskFields();
  }
}

function attachEventHandlers() {
  $("show-login").addEventListener("click", () => selectAuthForm("login"));
  $("show-signup").addEventListener("click", () => selectAuthForm("signup"));
  $("show-password-recovery").addEventListener("click", () => selectAuthForm("recovery"));
  $("back-to-login").addEventListener("click", () => selectAuthForm("login"));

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

  $("password-recovery-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    setStatus(authStatus);
    const button = event.currentTarget.querySelector('button[type="submit"]');
    button.disabled = true;
    const email = String(new FormData(event.currentTarget).get("email")).trim();
    const redirectUrl = `${window.location.origin}/?mode=reset`;
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: redirectUrl,
    });
    button.disabled = false;
    if (error) {
      setStatus(authStatus, error.message);
    } else {
      setStatus(authStatus, "If an account exists for that email, a password reset link has been sent.", true);
    }
  });

  $("password-reset-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    setStatus(authStatus);
    const password = String(new FormData(event.currentTarget).get("password"));
    if (password.length < 8) {
      setStatus(authStatus, "Your password must be at least 8 characters long.");
      return;
    }
    const button = event.currentTarget.querySelector('button[type="submit"]');
    button.disabled = true;
    const { error } = await supabase.auth.updateUser({ password });
    button.disabled = false;
    if (error) {
      setStatus(authStatus, error.message);
    } else {
      event.currentTarget.reset();
      setStatus(authStatus, "Password updated. You can now log in.", true);
      window.history.replaceState({}, "", "/");
      await supabase.auth.signOut();
      selectAuthForm("login");
    }
  });

  $("sign-out-button").addEventListener("click", async () => {
    setStatus(appStatus);
    const { error } = await supabase.auth.signOut();
    if (error) setStatus(appStatus, error.message);
  });

  $("create-subject-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!session) return;
    const userId = session.user.id;
    const name = $("subject-name").value.trim();
    if (!name) return;
    if (subjects.some((subject) => subject.name.toLowerCase() === name.toLowerCase())) {
      setStatus(appStatus, "A subject with that name already exists.");
      return;
    }

    const button = event.currentTarget.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const { data, error } = await supabase
        .from("subjects")
        .insert({ user_id: userId, name })
        .select("id, name")
        .single();
      if (error) throw error;
      if (session?.user?.id !== userId) return;
      subjects = [...subjects, data].sort((left, right) => left.name.localeCompare(right.name));
      form.reset();
      renderOrganizationControls();
      setStatus(appStatus, "Subject created.", true);
    } catch (error) {
      if (session?.user?.id === userId) setStatus(appStatus, errorText(error));
    } finally {
      button.disabled = false;
    }
  });

  $("deck-metadata-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!activeDeck || !session) return;
    const button = event.currentTarget.querySelector('button[type="submit"]');
    const deckId = activeDeck.id;
    const userId = session.user.id;
    const subjectId = $("deck-subject").value || null;
    const difficulty = $("deck-difficulty").value;
    button.disabled = true;
    try {
      const { error } = await supabase
        .from("decks")
        .update({ subject_id: subjectId, difficulty })
        .eq("id", deckId);
      if (error) throw error;
      if (activeDeck?.id !== deckId || session?.user?.id !== userId) return;
      activeDeck = { ...activeDeck, subject_id: subjectId, difficulty };
      dashboardDecks = dashboardDecks.map((deck) =>
        deck.id === deckId ? { ...deck, subject_id: subjectId, difficulty } : deck
      );
      renderOrganizationControls();
      renderDashboardDecks();
      setStatus($("organization-status"), "Deck organization saved.", true);
    } catch (error) {
      if (activeDeck?.id === deckId && session?.user?.id === userId) {
        setStatus($("organization-status"), errorText(error));
      }
    } finally {
      button.disabled = false;
    }
  });

  $("add-deck-tag-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!activeDeck || !session) return;
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const deckId = activeDeck.id;
    const userId = session.user.id;
    const name = $("deck-tag-name").value.trim();
    if (!name) return;
    const currentTagIds = deckTagIdsByDeck.get(deckId) || [];
    const existingTag = tags.find((tag) => tag.name.toLowerCase() === name.toLowerCase());
    if (existingTag && currentTagIds.includes(existingTag.id)) {
      setStatus($("organization-status"), "That tag is already on this deck.");
      return;
    }

    button.disabled = true;
    try {
      let tag = existingTag;
      if (!tag) {
        const { data, error } = await supabase
          .from("tags")
          .insert({ user_id: userId, name })
          .select("id, name")
          .single();
        if (error) throw error;
        if (activeDeck?.id !== deckId || session?.user?.id !== userId) return;
        tag = data;
        tags = [...tags, tag].sort((left, right) => left.name.localeCompare(right.name));
      }

      const { error } = await supabase
        .from("deck_tags")
        .insert({ deck_id: deckId, tag_id: tag.id });
      if (error) throw error;
      if (activeDeck?.id !== deckId || session?.user?.id !== userId) return;

      deckTagIdsByDeck.set(deckId, [...currentTagIds, tag.id]);
      form.reset();
      renderOrganizationControls();
      renderDeckOrganization();
      renderDashboardDecks();
      if (activeDeck?.id === deckId && session?.user?.id === userId) {
        setStatus($("organization-status"), "Topic tag added.", true);
      }
    } catch (error) {
      if (activeDeck?.id === deckId && session?.user?.id === userId) {
        setStatus($("organization-status"), errorText(error));
      }
    } finally {
      button.disabled = false;
    }
  });

  for (const id of ["deck-search", "subject-filter", "tag-filter", "difficulty-filter", "deck-sort"]) {
    const eventName = id === "deck-search" ? "input" : "change";
    $(id).addEventListener(eventName, renderDashboardDecks);
  }
  $("card-search").addEventListener("input", renderDeckCards);
  $("export-csv-button").addEventListener("click", () => {
    try {
      downloadCsv(`${deckExportBaseName()}.csv`, csvRowsForCards(deckCards));
      setStatus($("import-status"), "CSV export downloaded.", true);
    } catch (error) {
      setStatus($("import-status"), errorText(error));
    }
  });
  $("export-xlsx-button").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await downloadXlsx(`${deckExportBaseName()}.xlsx`, csvRowsForCards(deckCards));
      setStatus($("import-status"), "XLSX export downloaded.", true);
    } catch (error) {
      setStatus($("import-status"), errorText(error));
    } finally {
      button.disabled = false;
    }
  });
  $("csv-template-button").addEventListener("click", () => {
    try {
      downloadCsv("flashcard-template.csv", [["Question", "Answer"], ["", ""]]);
      setStatus($("import-status"), "CSV template downloaded.", true);
    } catch (error) {
      setStatus($("import-status"), errorText(error));
    }
  });
  $("xlsx-template-button").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await downloadXlsx("flashcard-template.xlsx", [["Question", "Answer"], ["", ""]]);
      setStatus($("import-status"), "XLSX template downloaded.", true);
    } catch (error) {
      setStatus($("import-status"), errorText(error));
    } finally {
      button.disabled = false;
    }
  });
  $("import-cards-form").addEventListener("submit", (event) => {
    void previewFlashcardImport(event);
  });
  $("import-selected-button").addEventListener("click", () => {
    void importSelectedFlashcards();
  });
  $("clear-import-preview-button").addEventListener("click", clearImportPreview);

  $("create-deck-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    setStatus(appStatus);
    const name = $("deck-name").value.trim();
    if (!name) {
      setStatus(appStatus, "Enter a name for your deck.");
      return;
    }
    const { error } = await supabase.from("decks").insert({
      name,
      user_id: session.user.id,
      subject_id: $("new-deck-subject").value || null,
      difficulty: $("new-deck-difficulty").value,
    });
    if (error) {
      setStatus(appStatus, errorText(error));
      return;
    }
    form.reset();
    await loadDashboard();
  });

  $("daily-goal-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    setStatus($("daily-goal-status"));
    const target = Number($("daily-goal-target").value);
    if (!Number.isInteger(target) || target < 1 || target > 500) {
      setStatus($("daily-goal-status"), "Choose a whole number from 1 to 500.");
      return;
    }

    const button = event.currentTarget.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const { error } = await supabase.from("daily_study_goals").upsert({
        user_id: session.user.id,
        daily_target: target,
      }, { onConflict: "user_id" });
      if (error) throw error;
      dailyGoalTarget = target;
      renderDailyStudyGoal();
      setStatus($("daily-goal-status"), "Daily goal saved.", true);
    } catch (error) {
      setStatus($("daily-goal-status"), errorText(error));
    } finally {
      button.disabled = false;
    }
  });

  $("calendar-previous").addEventListener("click", () => {
    displayedCalendarMonth.setUTCMonth(displayedCalendarMonth.getUTCMonth() - 1);
    renderStudyCalendar();
  });
  $("calendar-next").addEventListener("click", () => {
    displayedCalendarMonth.setUTCMonth(displayedCalendarMonth.getUTCMonth() + 1);
    renderStudyCalendar();
  });

  $("deck-back-button").addEventListener("click", () => {
    resetQuizState();
    clearImportPreview();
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
  $("ai-assistant-task").addEventListener("change", updateStudyAssistantTaskFields);
  updateStudyAssistantTaskFields();
  $("ai-assistant-form").addEventListener("submit", (event) => {
    void generateStudyAssistantResponse(event);
  });
  $("quiz-generation-form").addEventListener("submit", (event) => {
    void generateQuizDrafts(event);
  });
  $("quiz-start-button").addEventListener("click", () => {
    void startQuiz();
  });
  $("quiz-short-answer-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void submitQuizAnswer($("quiz-short-answer").value);
  });
  $("quiz-next-button").addEventListener("click", () => {
    if (!quizSession || !quizSession.answered) return;
    if (quizSession.index === quizSession.questions.length - 1) {
      void finishQuiz();
      return;
    }
    quizSession.index += 1;
    quizSession.answered = false;
    renderQuizQuestion();
  });
  $("quiz-retry-button").addEventListener("click", () => {
    setStatus($("quiz-status"));
    void startQuiz();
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
    $("password-recovery-form").querySelector('button[type="submit"]').disabled = false;
    $("password-reset-form").querySelector('button[type="submit"]').disabled = false;
    supabase.auth.onAuthStateChange((event, nextSession) => {
      const previousUserId = session?.user?.id;
      session = nextSession;
      if (event === "PASSWORD_RECOVERY") {
        showAuth();
        selectAuthForm("reset");
        return;
      }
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
