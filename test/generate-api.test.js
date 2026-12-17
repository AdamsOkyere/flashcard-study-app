import test from "node:test";
import assert from "node:assert/strict";
import handler from "../api/generate.js";

function createResponse() {
  return {
    headers: {},
    statusCode: 0,
    body: null,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

async function withServerConfig(run) {
  const originalFetch = globalThis.fetch;
  const originalEnv = {
    supabaseUrl: process.env.SUPABASE_URL,
    supabaseKey: process.env.SUPABASE_ANON_KEY,
    geminiKey: process.env.GEMINI_API_KEY,
  };
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_ANON_KEY = "test-anon-key";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries({
      SUPABASE_URL: originalEnv.supabaseUrl,
      SUPABASE_ANON_KEY: originalEnv.supabaseKey,
      GEMINI_API_KEY: originalEnv.geminiKey,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("AI endpoint only accepts POST requests", async () => {
  const response = createResponse();
  await handler({ method: "GET" }, response);
  assert.equal(response.statusCode, 405);
  assert.equal(response.headers.Allow, "POST");
});

test("AI endpoint requires an authenticated request", async () => {
  await withServerConfig(async () => {
    const response = createResponse();
    await handler({ method: "POST", headers: {}, body: {} }, response);
    assert.equal(response.statusCode, 401);
  });
});

test("AI endpoint rejects out-of-range note sizes before calling Gemini", async () => {
  await withServerConfig(async () => {
    let geminiWasCalled = false;
    globalThis.fetch = async (url) => {
      if (String(url).includes("generativelanguage.googleapis.com")) geminiWasCalled = true;
      return { ok: true };
    };
    const response = createResponse();
    await handler({
      method: "POST",
      headers: { authorization: "Bearer valid-test-token" },
      body: { notes: "too short", count: 5 },
    }, response);
    assert.equal(response.statusCode, 400);
    assert.equal(geminiWasCalled, false);
  });
});

test("AI endpoint validates and trims structured generated cards", async () => {
  await withServerConfig(async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes("/auth/v1/user")) return { ok: true };
      return {
        ok: true,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{ text: JSON.stringify({ flashcards: [{ question: "  What?  ", answer: "  This.  " }] }) }],
            },
          }],
        }),
      };
    };
    const response = createResponse();
    await handler({
      method: "POST",
      headers: { authorization: "Bearer valid-test-token" },
      body: { notes: "These notes contain more than twenty characters.", count: 1 },
    }, response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { flashcards: [{ question: "What?", answer: "This." }] });
  });
});

test("study assistant returns trimmed, bounded summary text using the configured Gemini model", async () => {
  await withServerConfig(async () => {
    let geminiUrl = "";
    let geminiRequest;
    globalThis.fetch = async (url, options) => {
      if (String(url).includes("/auth/v1/user")) return { ok: true };
      geminiUrl = String(url);
      geminiRequest = JSON.parse(options.body);
      return {
        ok: true,
        json: async () => ({
          candidates: [{
            content: { parts: [{ text: JSON.stringify({ text: "  Main idea and key details.  " }) }] },
          }],
        }),
      };
    };
    const response = createResponse();
    await handler({
      method: "POST",
      headers: { authorization: "Bearer valid-test-token" },
      body: {
        mode: "assistant",
        task: "summarize",
        notes: "These notes contain more than twenty characters.",
      },
    }, response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { text: "Main idea and key details." });
    assert.match(geminiUrl, /models\/gemini-3\.5-flash-lite:generateContent$/);
    assert.equal(geminiRequest.generationConfig.responseSchema.properties.text.type, "STRING");
    assert.match(geminiRequest.contents[0].parts[0].text, /Summarize these study notes/);
  });
});

test("study assistant validates answer-explanation inputs before calling Gemini", async () => {
  await withServerConfig(async () => {
    let geminiWasCalled = false;
    globalThis.fetch = async (url) => {
      if (String(url).includes("/auth/v1/user")) return { ok: true };
      geminiWasCalled = true;
      return { ok: true };
    };
    const response = createResponse();
    await handler({
      method: "POST",
      headers: { authorization: "Bearer valid-test-token" },
      body: {
        mode: "assistant",
        task: "explain_answer",
        question: "Why?",
        studentAnswer: "",
        correctAnswer: "Because.",
      },
    }, response);
    assert.equal(response.statusCode, 400);
    assert.equal(geminiWasCalled, false);
  });
});

test("study assistant explains an answer without requiring extra notes", async () => {
  await withServerConfig(async () => {
    let geminiPrompt = "";
    globalThis.fetch = async (url, options) => {
      if (String(url).includes("/auth/v1/user")) return { ok: true };
      geminiPrompt = JSON.parse(options.body).contents[0].parts[0].text;
      return {
        ok: true,
        json: async () => ({
          candidates: [{
            content: { parts: [{ text: JSON.stringify({ text: "The correct answer follows from the definition." }) }] },
          }],
        }),
      };
    };
    const response = createResponse();
    await handler({
      method: "POST",
      headers: { authorization: "Bearer valid-test-token" },
      body: {
        mode: "assistant",
        task: "explain_answer",
        question: "What is a prime number?",
        studentAnswer: "A number divisible by two.",
        correctAnswer: "A number with exactly two factors.",
      },
    }, response);
    assert.equal(response.statusCode, 200);
    assert.match(geminiPrompt, /A number with exactly two factors/);
    assert.deepEqual(response.body, { text: "The correct answer follows from the definition." });
  });
});

test("study assistant rejects unsupported tasks before calling Gemini", async () => {
  await withServerConfig(async () => {
    let geminiWasCalled = false;
    globalThis.fetch = async (url) => {
      if (String(url).includes("/auth/v1/user")) return { ok: true };
      geminiWasCalled = true;
      return { ok: true };
    };
    const response = createResponse();
    await handler({
      method: "POST",
      headers: { authorization: "Bearer valid-test-token" },
      body: {
        mode: "assistant",
        task: "save_everything_automatically",
        notes: "These notes contain more than twenty characters.",
      },
    }, response);
    assert.equal(response.statusCode, 400);
    assert.deepEqual(response.body, { error: "Choose a supported study-assistant task." });
    assert.equal(geminiWasCalled, false);
  });
});

test("study assistant returns validated practice-exam question drafts", async () => {
  await withServerConfig(async () => {
    const questions = [{
      question_type: "true_false",
      question: "Water freezes at zero degrees Celsius.",
      options: ["True", "False"],
      correct_answer: "True",
      explanation: "This is the standard freezing point.",
    }];
    globalThis.fetch = async (url) => {
      if (String(url).includes("/auth/v1/user")) return { ok: true };
      return {
        ok: true,
        json: async () => ({
          candidates: [{
            content: { parts: [{ text: JSON.stringify({ questions }) }] },
          }],
        }),
      };
    };
    const response = createResponse();
    await handler({
      method: "POST",
      headers: { authorization: "Bearer valid-test-token" },
      body: {
        mode: "assistant",
        task: "practice_exam",
        notes: "These notes contain more than twenty characters.",
        count: 1,
        questionTypes: ["true_false"],
      },
    }, response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body.questions, questions);
  });
});

test("study assistant rejects oversized text results", async () => {
  await withServerConfig(async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes("/auth/v1/user")) return { ok: true };
      return {
        ok: true,
        json: async () => ({
          candidates: [{
            content: { parts: [{ text: JSON.stringify({ text: "x".repeat(8_001) }) }] },
          }],
        }),
      };
    };
    const response = createResponse();
    await handler({
      method: "POST",
      headers: { authorization: "Bearer valid-test-token" },
      body: {
        mode: "assistant",
        task: "explain_topic",
        notes: "These notes contain more than twenty characters.",
      },
    }, response);
    assert.equal(response.statusCode, 502);
    assert.deepEqual(response.body, { error: "The AI returned invalid study content. Please try again." });
  });
});

test("AI endpoint validates all requested quiz question formats", async () => {
  await withServerConfig(async () => {
    const questions = [
      {
        question_type: "multiple_choice",
        question: "  Which one? ",
        options: [" Alpha ", "Beta "],
        correct_answer: "alpha",
        explanation: "Alpha is correct.",
      },
      {
        question_type: "true_false",
        question: "This statement is true.",
        options: ["True", "False"],
        correct_answer: "true",
        explanation: "The notes confirm it.",
      },
      {
        question_type: "short_answer",
        question: "Name the process.",
        options: [],
        correct_answer: "  Photosynthesis ",
        explanation: "",
      },
    ];
    globalThis.fetch = async (url) => {
      if (String(url).includes("/auth/v1/user")) return { ok: true };
      return {
        ok: true,
        json: async () => ({
          candidates: [{
            content: { parts: [{ text: JSON.stringify({ questions }) }] },
          }],
        }),
      };
    };
    const response = createResponse();
    await handler({
      method: "POST",
      headers: { authorization: "Bearer valid-test-token" },
      body: {
        mode: "quiz",
        notes: "These notes contain more than twenty characters.",
        count: 3,
        questionTypes: ["multiple_choice", "true_false", "short_answer"],
      },
    }, response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body.questions.map((question) => question.question_type), [
      "multiple_choice",
      "true_false",
      "short_answer",
    ]);
    assert.deepEqual(response.body.questions[0].options, ["Alpha", "Beta"]);
    assert.equal(response.body.questions[0].correct_answer, "Alpha");
    assert.equal(response.body.questions[1].correct_answer, "True");
    assert.equal(response.body.questions[2].correct_answer, "Photosynthesis");
  });
});

test("AI endpoint rejects quiz output with an answer missing from its choices", async () => {
  await withServerConfig(async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes("/auth/v1/user")) return { ok: true };
      return {
        ok: true,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  questions: [{
                    question_type: "multiple_choice",
                    question: "Which answer?",
                    options: ["A", "B"],
                    correct_answer: "C",
                    explanation: "",
                  }],
                }),
              }],
            },
          }],
        }),
      };
    };
    const response = createResponse();
    await handler({
      method: "POST",
      headers: { authorization: "Bearer valid-test-token" },
      body: {
        mode: "quiz",
        notes: "These notes contain more than twenty characters.",
        count: 1,
        questionTypes: ["multiple_choice"],
      },
    }, response);
    assert.equal(response.statusCode, 502);
    assert.deepEqual(response.body, { error: "The AI returned invalid quiz data. Please try again." });
  });
});

test("AI endpoint rejects unknown quiz types before calling Gemini", async () => {
  await withServerConfig(async () => {
    let geminiWasCalled = false;
    globalThis.fetch = async (url) => {
      if (String(url).includes("generativelanguage.googleapis.com")) geminiWasCalled = true;
      return { ok: true };
    };
    const response = createResponse();
    await handler({
      method: "POST",
      headers: { authorization: "Bearer valid-test-token" },
      body: {
        mode: "quiz",
        notes: "These notes contain more than twenty characters.",
        count: 1,
        questionTypes: ["essay"],
      },
    }, response);
    assert.equal(response.statusCode, 400);
    assert.equal(geminiWasCalled, false);
  });
});

test("AI endpoint logs Gemini errors and returns a generic unavailable response", async () => {
  await withServerConfig(async () => {
    const originalConsoleError = console.error;
    const loggedErrors = [];
    console.error = (...args) => loggedErrors.push(args);
    globalThis.fetch = async (url) => {
      if (String(url).includes("/auth/v1/user")) return { ok: true };
      return {
        ok: false,
        status: 429,
        text: async () => '{"error":{"message":"quota exceeded"}}',
      };
    };
    const response = createResponse();
    try {
      await handler({
        method: "POST",
        headers: { authorization: "Bearer valid-test-token" },
        body: { notes: "These notes contain more than twenty characters.", count: 1 },
      }, response);
    } finally {
      console.error = originalConsoleError;
    }

    assert.equal(response.statusCode, 502);
    assert.deepEqual(response.body, { error: "AI generation is temporarily unavailable." });
    assert.deepEqual(loggedErrors[0], ["Gemini API error:", 429, '{"error":{"message":"quota exceeded"}}']);
  });
});
