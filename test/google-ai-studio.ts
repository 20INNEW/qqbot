import assert from "node:assert/strict";
import test from "node:test";
import { normalizeContext, type Model } from "@earendil-works/pi-ai";
import { GEMINI4_HYDROGEN_LIMITS, GEMINI4_HYDROGEN_MODEL, GOOGLE_AI_STUDIO_BASE_URL, GOOGLE_AI_STUDIO_PROVIDER, geminiThinkingLevel, useThinkingLevel } from "../src/google-ai-studio.js";
import { geminiStream } from "../src/google-ai-studio-stream.js";

const model: Model<"google-generative-ai"> = {
  id: GEMINI4_HYDROGEN_MODEL, name: "Gemini 4 Hydrogen", api: "google-generative-ai", provider: GOOGLE_AI_STUDIO_PROVIDER,
  baseUrl: GOOGLE_AI_STUDIO_BASE_URL, reasoning: true, input: ["text", "image"], ...GEMINI4_HYDROGEN_LIMITS,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

/** The native request as pi-ai builds it, captured in onPayload; throwing there stops before any network call. */
async function payloadFor(reasoning?: "low" | "high" | "xhigh"): Promise<any> {
  let seen: unknown;
  const context = normalizeContext({ systemPrompt: "S", messages: [{ role: "user", content: "U", timestamp: 0 }] });
  const out = await geminiStream(model, context, {
    apiKey: "synthetic-gemini-key", ...(reasoning ? { reasoning } : {}),
    onPayload: (payload) => { seen = structuredClone(payload); throw new Error("stop before network"); },
  }).result();
  assert.match(out.errorMessage ?? "", /stop before network/);
  return seen;
}

test("geminiThinkingLevel: Hydrogen has xhigh but no minimal; unknown levels are not guessed", () => {
  assert.equal(geminiThinkingLevel("xhigh"), "xhigh");
  assert.equal(geminiThinkingLevel("minimal"), "low");
  assert.equal(geminiThinkingLevel("low"), "low");
  assert.equal(geminiThinkingLevel(undefined), undefined);
  assert.equal(geminiThinkingLevel("off"), undefined);
});

test("useThinkingLevel replaces pi-ai's token budget with thinkingLevel and leaves thinking-off alone", () => {
  const on = { config: { thinkingConfig: { includeThoughts: true, thinkingBudget: -1 } } };
  useThinkingLevel(on, "low");
  assert.deepEqual(on.config.thinkingConfig, { includeThoughts: true, thinkingLevel: "LOW" });
  const off = { config: { thinkingConfig: { thinkingBudget: 0 } } };
  useThinkingLevel(off, "low");
  assert.deepEqual(off.config.thinkingConfig, { thinkingBudget: 0 });
});

test("geminiStream sends Hydrogen thinkingLevel: low by default, the asked level otherwise", async () => {
  for (const [asked, level] of [[undefined, "LOW"], ["low", "LOW"], ["high", "HIGH"], ["xhigh", "XHIGH"]] as const) {
    const payload = await payloadFor(asked);
    assert.equal(payload.model, GEMINI4_HYDROGEN_MODEL);
    assert.deepEqual(payload.config.thinkingConfig, { includeThoughts: true, thinkingLevel: level }, String(asked));
  }
});
