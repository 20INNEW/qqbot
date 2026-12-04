type ModelRuntime = { registerProvider(name: string, config: Record<string, unknown>): void };

export const VERCEL_GATEWAY_PROVIDER = "vercel-gateway";
export const GEMINI4_ARGON_MODEL = "google/gemini-4-argon";

/**
 * QQ-only registration of Gemini 4 Argon through Vercel AI Gateway (OpenAI-compatible endpoint).
 * Never changes the main Pi model/provider or shared settings. The key is a dedicated, budget-capped
 * gateway key in a private 0600 file; a missing file only fails requests that select this model.
 */
export function registerVercelGatewayProvider(rt: ModelRuntime): void {
  rt.registerProvider(VERCEL_GATEWAY_PROVIDER, {
    name: "Vercel AI Gateway",
    baseUrl: "https://ai-gateway.vercel.sh/v1",
    apiKey: "!cat $HOME/.config/qqbot/vercel-gateway-key",
    api: "openai-completions",
    models: [{
      id: GEMINI4_ARGON_MODEL,
      name: "Gemini 4 Argon",
      reasoning: true,
      input: ["text", "image"],
      // Application budget, not the model limit (1M context).
      contextWindow: 256000,
      maxTokens: 32768,
      // Introductory price USD / 1M, 2026-10-14 (list price $4 / $20 after the promotion). Static estimate only.
      cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 0 },
      // The gateway uses OpenRouter's `reasoning` request field and `reasoning_details` replay
      // metadata; Gemini needs the encrypted thought signatures echoed back across tool calls.
      compat: { supportsStore: false, supportsDeveloperRole: false, maxTokensField: "max_tokens", thinkingFormat: "openrouter" },
    }],
  });
}
