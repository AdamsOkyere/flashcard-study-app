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
    assert.deepEqual(response.body, { error: "Flashcard generation is temporarily unavailable." });
    assert.deepEqual(loggedErrors[0], ["Gemini API error:", 429, '{"error":{"message":"quota exceeded"}}']);
  });
});
