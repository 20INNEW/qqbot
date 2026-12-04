type ModelRuntime = { registerProvider(name: string, config: Record<string, unknown>): void };

export const DEEPSEEK_V41_MODEL = "deepseek-flash";
export const DEEPSEEK_OFFICIAL_PROVIDER = "deepseek-official";

/** QQ-only registration; never changes the main Pi model/provider or shared settings. */
export function registerDeepSeekOfficialProvider(rt: ModelRuntime): void {
  rt.registerProvider(DEEPSEEK_OFFICIAL_PROVIDER, {
    name: "DeepSeek Official",
    baseUrl: "https://api.deepseek.com",
    apiKey: "!cat $HOME/.config/deepseek/key",
    api: "openai-completions",
    models: [{
      id: DEEPSEEK_V41_MODEL,
      name: "DeepSeek V4.1 Flash",
      reasoning: true,
      input: ["text", "image"],
      // Preserve the application context budget; official GA supports 1M context / 384K output.
      // Reasoning counts toward max_tokens, so 8K truncated long answers; 32K matches the output
      // reserve of the pre-flight budget check (#76).
      contextWindow: 128000,
      maxTokens: 32768,
      // V4.1 Flash GA off-peak USD / 1M, verified 2026-09-10 against official pricing.
      // Peak pricing is 2x; these static estimates do not represent the actual bill.
      cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 },
      compat: {
        supportsStore: false,
        supportsDeveloperRole: false,
        maxTokensField: "max_tokens",
        requiresReasoningContentOnAssistantMessages: true,
        thinkingFormat: "deepseek",
      },
    }],
  });
}
