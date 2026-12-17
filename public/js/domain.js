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

function dateTimestamp(date) {
  const timestamp = Date.parse(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) {
    throw new RangeError("Study dates must be valid YYYY-MM-DD dates.");
  }
  return timestamp;
}

export function getStudyStreaks(activity, today) {
  const studiedDates = new Set();
  for (const day of activity) {
    if (day.review_count > 0) studiedDates.add(day.study_date);
  }

  const todayTimestamp = dateTimestamp(today);
  const sortedDates = [...studiedDates].sort();
  let longestStreak = 0;
  let runLength = 0;
  let previousTimestamp = null;

  for (const date of sortedDates) {
    const timestamp = dateTimestamp(date);
    runLength = previousTimestamp !== null && timestamp - previousTimestamp === 86_400_000
      ? runLength + 1
      : 1;
    longestStreak = Math.max(longestStreak, runLength);
    previousTimestamp = timestamp;
  }

  let currentDate = studiedDates.has(today)
    ? today
    : new Date(todayTimestamp - 86_400_000).toISOString().slice(0, 10);
  let currentStreak = 0;
  while (studiedDates.has(currentDate)) {
    currentStreak += 1;
    currentDate = new Date(dateTimestamp(currentDate) - 86_400_000).toISOString().slice(0, 10);
  }

  return { currentStreak, longestStreak };
}

export function getDailyGoalPercent(reviewCount, dailyTarget) {
  if (
    !Number.isInteger(reviewCount) ||
    reviewCount < 0 ||
    !Number.isInteger(dailyTarget) ||
    dailyTarget < 1
  ) {
    throw new RangeError("Review count must be non-negative and the daily target must be positive.");
  }
  return Math.round((reviewCount / dailyTarget) * 100);
}

export function normalizeQuizAnswer(answer) {
  return typeof answer === "string"
    ? answer.trim().replace(/\s+/g, " ").toLowerCase()
    : "";
}

export function isQuizAnswerCorrect(expected, answer) {
  const normalizedAnswer = normalizeQuizAnswer(answer);
  return normalizedAnswer.length > 0 && normalizedAnswer === normalizeQuizAnswer(expected);
}

export function shuffleQuizQuestions(questions, random = Math.random) {
  const shuffled = [...questions];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const value = random();
    if (!Number.isFinite(value) || value < 0 || value >= 1) {
      throw new RangeError("The random source must return a number from 0 up to, but not including, 1.");
    }
    const otherIndex = Math.floor(value * (index + 1));
    [shuffled[index], shuffled[otherIndex]] = [shuffled[otherIndex], shuffled[index]];
  }
  return shuffled;
}

export function filterAndSortDecks(
  decks,
  {
    search = "",
    subjectId = "",
    tagId = "",
    difficulty = "",
    sort = "created",
    deckTagIds = new Map(),
    lastActivity = new Map(),
  } = {},
) {
  const searchTerm = search.trim().toLowerCase();
  const filtered = decks.filter((deck) => {
    const matchesSearch = !searchTerm || deck.name.toLowerCase().includes(searchTerm);
    const matchesSubject = !subjectId || deck.subject_id === subjectId;
    const matchesTag = !tagId || (deckTagIds.get(deck.id) || []).includes(tagId);
    const matchesDifficulty = !difficulty || deck.difficulty === difficulty;
    return matchesSearch && matchesSubject && matchesTag && matchesDifficulty;
  });

  return filtered.sort((left, right) => {
    if (sort === "name") return left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
    if (sort === "recent") {
      const leftActivity = lastActivity.get(left.id);
      const rightActivity = lastActivity.get(right.id);
      if (leftActivity && rightActivity) return rightActivity.localeCompare(leftActivity);
      if (leftActivity) return -1;
      if (rightActivity) return 1;
    }
    return right.created_at.localeCompare(left.created_at);
  });
}

export function filterFlashcards(cards, search = "") {
  const searchTerm = search.trim().toLowerCase();
  if (!searchTerm) return [...cards];
  return cards.filter((card) =>
    card.front_text.toLowerCase().includes(searchTerm) ||
    card.back_text.toLowerCase().includes(searchTerm)
  );
}

export function parseCsv(text) {
  if (typeof text !== "string") throw new TypeError("CSV content must be text.");
  const source = text.replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  let quoteClosed = false;

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (inQuotes) {
      if (character === '"') {
        if (source[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          inQuotes = false;
          quoteClosed = true;
        }
      } else {
        cell += character;
      }
      continue;
    }

    if (quoteClosed && character !== "," && character !== "\r" && character !== "\n") {
      if (/\s/.test(character)) continue;
      throw new SyntaxError("CSV contains text after a closing quote.");
    }
    if (character === '"') {
      if (cell.length !== 0 || quoteClosed) throw new SyntaxError("CSV contains an unexpected quote.");
      inQuotes = true;
    } else if (character === ",") {
      row.push(cell);
      cell = "";
      quoteClosed = false;
    } else if (character === "\r" || character === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      quoteClosed = false;
      if (character === "\r" && source[index + 1] === "\n") index += 1;
    } else {
      cell += character;
    }
  }

  if (inQuotes) throw new SyntaxError("CSV contains an unclosed quoted field.");
  if (cell.length > 0 || row.length > 0 || quoteClosed) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export function parseFlashcardRows(matrix) {
  if (!Array.isArray(matrix) || matrix.length === 0) {
    throw new RangeError("The file does not contain a header row.");
  }
  const headers = matrix[0].map((value) => String(value ?? "").trim().toLowerCase());
  const questionIndex = headers.findIndex((header) => ["question", "front", "prompt"].includes(header));
  const answerIndex = headers.findIndex((header) => ["answer", "back"].includes(header));
  if (questionIndex === -1 || answerIndex === -1 || questionIndex === answerIndex) {
    throw new RangeError("The first row must have separate Question and Answer columns (Front and Back also work).");
  }

  return matrix.slice(1)
    .map((values, index) => {
      const frontText = String(values[questionIndex] ?? "").trim();
      const backText = String(values[answerIndex] ?? "").trim();
      return { sourceRow: index + 2, front_text: frontText, back_text: backText };
    })
    .filter((row) => row.front_text || row.back_text);
}

export function validateFlashcardImport(rows, existingCards = []) {
  const seenQuestions = new Set(
    existingCards
      .map((card) => normalizeQuizAnswer(card.front_text))
      .filter(Boolean),
  );

  return rows.map((row) => {
    const frontText = String(row.front_text ?? "").trim();
    const backText = String(row.back_text ?? "").trim();
    let message = "";
    let status = "valid";
    if (!frontText) {
      status = "invalid";
      message = "Question is missing.";
    } else if (!backText) {
      status = "invalid";
      message = "Answer is missing.";
    } else if (frontText.length > 1_000) {
      status = "invalid";
      message = "Question is longer than 1,000 characters.";
    } else if (backText.length > 3_000) {
      status = "invalid";
      message = "Answer is longer than 3,000 characters.";
    } else if (seenQuestions.has(normalizeQuizAnswer(frontText))) {
      status = "duplicate";
      message = "A card with this question already exists or appears earlier in the file.";
    } else {
      seenQuestions.add(normalizeQuizAnswer(frontText));
    }

    return {
      ...row,
      front_text: frontText,
      back_text: backText,
      status,
      message,
      importable: status === "valid",
      selected: status === "valid",
    };
  });
}

export function stringifyCsv(rows) {
  if (!Array.isArray(rows)) throw new TypeError("CSV rows must be an array.");
  return rows.map((row) => {
    if (!Array.isArray(row)) throw new TypeError("Each CSV row must be an array.");
    return row.map((value) => {
      const rawCell = String(value ?? "");
      const cell = /^[\t\r\n ]*[=+\-@]/.test(rawCell) ? `'${rawCell}` : rawCell;
      return /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
    }).join(",");
  }).join("\r\n");
}

export function getDueCards(cards, today) {
  return cards
    .filter((card) => card.next_review_date <= today)
    .sort((a, b) => a.next_review_date.localeCompare(b.next_review_date));
}
