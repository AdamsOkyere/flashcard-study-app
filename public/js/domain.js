const REVIEW_INTERVAL_DAYS = Object.freeze({
  1: 0,
  2: 1,
  3: 3,
  4: 7,
});

export function getNextReviewDate(rating, today) {
  const interval = REVIEW_INTERVAL_DAYS[rating];
  if (interval === undefined) {
    throw new RangeError("Rating must be between 1 and 4.");
  }

  const date = new Date(`${today}T00:00:00.000Z`);
  if (Number.isNaN(date.valueOf())) {
    throw new RangeError("Today must be a valid YYYY-MM-DD date.");
  }
  date.setUTCDate(date.getUTCDate() + interval);
  return date.toISOString().slice(0, 10);
}

export function getProgress(cards) {
  const progress = { total: cards.length, new: 0, learning: 0, mastered: 0, percent: 0 };

  for (const card of cards) {
    if (card.review_count === 0) {
      progress.new += 1;
    } else if (card.good_easy_count >= 3) {
      progress.mastered += 1;
    } else {
      progress.learning += 1;
    }
  }

  progress.percent = progress.total === 0
    ? 0
    : Math.round((progress.mastered / progress.total) * 100);
  return progress;
}

export function getDueCards(cards, today) {
  return cards
    .filter((card) => card.next_review_date <= today)
    .sort((a, b) => a.next_review_date.localeCompare(b.next_review_date));
}
