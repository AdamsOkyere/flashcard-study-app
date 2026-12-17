import test from "node:test";
import assert from "node:assert/strict";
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
  normalizeQuizAnswer,
  shuffleQuizQuestions,
  validateFlashcardImport,
} from "../public/js/domain.js";

test("review ratings schedule cards on the requested calendar days", () => {
  const today = "2026-12-07";
  assert.equal(getNextReviewDate(1, today), "2026-12-07");
  assert.equal(getNextReviewDate(2, today), "2026-12-08");
  assert.equal(getNextReviewDate(3, today), "2026-12-10");
  assert.equal(getNextReviewDate(4, today), "2026-12-14");
});

test("review scheduling rejects unknown ratings and malformed dates", () => {
  assert.throws(() => getNextReviewDate(0, "2026-12-07"), RangeError);
  assert.throws(() => getNextReviewDate(2, "not-a-date"), RangeError);
});

test("progress categorizes new, learning, and repeatedly successful cards", () => {
  assert.deepEqual(getProgress([
    { review_count: 0, good_easy_count: 0 },
    { review_count: 3, good_easy_count: 2 },
    { review_count: 5, good_easy_count: 3 },
  ]), { total: 3, new: 1, learning: 1, mastered: 1, percent: 33 });
});

test("empty decks have zero completion", () => {
  assert.deepEqual(getProgress([]), { total: 0, new: 0, learning: 0, mastered: 0, percent: 0 });
});

test("study streaks use activity dates and preserve an active streak through yesterday", () => {
  const activity = [
    { study_date: "2026-12-08", review_count: 2 },
    { study_date: "2026-12-09", review_count: 1 },
    { study_date: "2026-12-10", review_count: 3 },
    { study_date: "2026-12-12", review_count: 1 },
  ];
  assert.deepEqual(getStudyStreaks(activity, "2026-12-12"), {
    currentStreak: 1,
    longestStreak: 3,
  });
  assert.deepEqual(getStudyStreaks(activity.slice(0, 3), "2026-12-11"), {
    currentStreak: 3,
    longestStreak: 3,
  });
});

test("study streaks end after a missed day and reject invalid dates", () => {
  assert.deepEqual(getStudyStreaks([
    { study_date: "2026-12-09", review_count: 1 },
  ], "2026-12-12"), { currentStreak: 0, longestStreak: 1 });
  assert.throws(() => getStudyStreaks([], "not-a-date"), RangeError);
});

test("daily goal percentage reflects progress beyond the target", () => {
  assert.equal(getDailyGoalPercent(3, 10), 30);
  assert.equal(getDailyGoalPercent(12, 10), 120);
  assert.throws(() => getDailyGoalPercent(-1, 10), RangeError);
});

test("quiz answer comparison ignores case and repeated whitespace but not empty answers", () => {
  assert.equal(normalizeQuizAnswer("  Mitochondria \n "), "mitochondria");
  assert.equal(isQuizAnswerCorrect("The cell's energy source", "  THE CELL'S   ENERGY SOURCE "), true);
  assert.equal(isQuizAnswerCorrect("True", "False"), false);
  assert.equal(isQuizAnswerCorrect("answer", "   "), false);
});

test("quiz questions are shuffled without changing the source and reject invalid randomness", () => {
  const questions = ["first", "second", "third"];
  assert.deepEqual(shuffleQuizQuestions(questions, () => 0), ["second", "third", "first"]);
  assert.deepEqual(questions, ["first", "second", "third"]);
  assert.throws(() => shuffleQuizQuestions(questions, () => 1), RangeError);
});

test("deck filters combine subject, tag, difficulty, and text criteria", () => {
  const decks = [
    { id: "biology", name: "Biology", subject_id: "science", difficulty: "beginner", created_at: "2026-01-01" },
    { id: "chemistry", name: "Chemistry", subject_id: "science", difficulty: "advanced", created_at: "2026-02-01" },
    { id: "history", name: "History", subject_id: "humanities", difficulty: "beginner", created_at: "2026-03-01" },
  ];
  const filtered = filterAndSortDecks(decks, {
    search: "BIO",
    subjectId: "science",
    tagId: "cells",
    difficulty: "beginner",
    deckTagIds: new Map([["biology", ["cells"]], ["chemistry", ["reactions"]]]),
  });
  assert.deepEqual(filtered.map((deck) => deck.id), ["biology"]);
});

test("deck sorting handles names, creation dates, and actual review activity", () => {
  const decks = [
    { id: "older", name: "Zoology", created_at: "2026-01-01" },
    { id: "newer", name: "anatomy", created_at: "2026-03-01" },
    { id: "inactive", name: "Botany", created_at: "2026-02-01" },
  ];
  const activity = new Map([
    ["older", "2026-12-10T00:00:00Z"],
    ["newer", "2026-12-11T00:00:00Z"],
  ]);
  assert.deepEqual(filterAndSortDecks(decks, { sort: "name" }).map((deck) => deck.id), [
    "newer",
    "inactive",
    "older",
  ]);
  assert.deepEqual(filterAndSortDecks(decks, { sort: "created" }).map((deck) => deck.id), [
    "newer",
    "inactive",
    "older",
  ]);
  assert.deepEqual(filterAndSortDecks(decks, { sort: "recent", lastActivity: activity }).map((deck) => deck.id), [
    "newer",
    "older",
    "inactive",
  ]);
});

test("flashcard search matches front and back text without case sensitivity", () => {
  const cards = [
    { id: "front", front_text: "Cell Wall", back_text: "Protects the cell" },
    { id: "back", front_text: "Mitosis", back_text: "Creates two daughter cells" },
  ];
  assert.deepEqual(filterFlashcards(cards, "CELL").map((card) => card.id), ["front", "back"]);
  assert.deepEqual(filterFlashcards(cards, "mitosis").map((card) => card.id), ["back"]);
});

test("CSV parsing handles BOMs, escaped quotes, commas, and quoted newlines", () => {
  const parsed = parseCsv('\uFEFFQuestion,Answer\r\n"What, now?","She said ""hello""\nagain"\r\n');
  assert.deepEqual(parsed, [
    ["Question", "Answer"],
    ["What, now?", 'She said "hello"\nagain'],
  ]);
  assert.throws(() => parseCsv('Question,Answer\n"unfinished,answer'), SyntaxError);
});

test("flashcard import accepts question/answer and front/back headers", () => {
  assert.deepEqual(parseFlashcardRows([
    [" Question ", "Answer", "Ignored"],
    ["What is 2 + 2?", "4", "extra"],
    ["", "", ""],
  ]), [{ sourceRow: 2, front_text: "What is 2 + 2?", back_text: "4" }]);
  assert.deepEqual(parseFlashcardRows([
    ["Front", "Back"],
    ["Prompt", "Response"],
  ]), [{ sourceRow: 2, front_text: "Prompt", back_text: "Response" }]);
  assert.throws(() => parseFlashcardRows([["Question"], ["Only one column"]]), RangeError);
});

test("flashcard import reports missing fields and duplicates before saving", () => {
  const validated = validateFlashcardImport([
    { sourceRow: 2, front_text: "New question", back_text: "New answer" },
    { sourceRow: 3, front_text: " Existing ", back_text: "Different answer" },
    { sourceRow: 4, front_text: "new QUESTION", back_text: "Another answer" },
    { sourceRow: 5, front_text: "", back_text: "Answer without a question" },
    { sourceRow: 6, front_text: "Question without an answer", back_text: "" },
  ], [{ front_text: "Existing" }]);
  assert.deepEqual(validated.map((row) => row.status), [
    "valid",
    "duplicate",
    "duplicate",
    "invalid",
    "invalid",
  ]);
  assert.deepEqual(validated.map((row) => row.selected), [true, false, false, false, false]);
});

test("CSV export escapes commas, quotes, and line breaks for round-trip parsing", () => {
  const csv = stringifyCsv([
    ["Question", "Answer"],
    ["What, now?", 'She said "hello"\nagain'],
    ["=1+1", "@unsafe"],
  ]);
  assert.deepEqual(parseCsv(csv), [
    ["Question", "Answer"],
    ["What, now?", 'She said "hello"\nagain'],
    ["'=1+1", "'@unsafe"],
  ]);
});

test("study selection includes today and overdue cards only", () => {
  const cards = [
    { id: "future", next_review_date: "2026-12-09" },
    { id: "overdue", next_review_date: "2026-12-06" },
    { id: "today", next_review_date: "2026-12-07" },
  ];
  assert.deepEqual(
    getDueCards(cards, "2026-12-07").map((card) => card.id),
    ["overdue", "today"],
  );
});
