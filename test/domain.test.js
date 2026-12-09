import test from "node:test";
import assert from "node:assert/strict";
import { getDueCards, getNextReviewDate, getProgress } from "../public/js/domain.js";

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
