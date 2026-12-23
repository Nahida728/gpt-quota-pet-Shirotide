// USD / million text tokens, Standard/global API equivalents.
// No gateway markup, subscription charge, tool fee or cache-storage time is inferred.
(function exposeCatalog(root) {
const PRICING_DATE = "2026-12-14";
const SOURCES = Object.freeze({
  OpenAI: "https://developers.openai.com/api/docs/pricing",
  Astra63: "https://developers.openai.com/api/docs/models/gpt-6.3-astra",
  Anthropic: "https://platform.claude.com/docs/en/about-claude/pricing",
  Google: "https://aistudio.google.com/docs/pricing",
  xAI: "https://docs.x.ai/developers/pricing",
  DeepSeek: "https://api-docs.deepseek.com/quick_start/pricing/",
  "Z.AI": "https://docs.z.ai/guides/overview/pricing",
  MiniMax: "https://platform.minimax.io/docs/pricing/overview",
  Kimi: "https://platform.kimi.ai/docs/pricing/chat",
  Qwen: "https://docs.qwencloud.com/developer-guides/getting-started/model-prices",
  Alibaba: "https://www.alibabacloud.com/help/en/model-studio/model-pricing",
  Vertex: "https://cloud.google.com/model-garden/pricing",
  Mistral: "https://docs.mistral.ai/inference/pricing",
  StepFun: "https://platform.stepfun.ai/docs/en/guides/pricing/details",
  Cohere: "https://cohere.com/pricing",
  Meta: "https://dev.meta.ai/docs/pricing-rate-limits",
  AI21: "https://www.ai21.com/pricing/",
  Perplexity: "https://docs.perplexity.ai/docs/getting-started/pricing"
});
const catalog = {};
function add(names, vendor, input, cachedInput, output, options = {}) {
  for (const model of names.split(" ")) catalog[model] = Object.freeze({
    input, cachedInput, output, cacheWrite: input, vendor, source: SOURCES[vendor], ...options
  });
}
const context = (threshold, input = 2, output = 1.5, inclusive = false) => ({
  contextThreshold: threshold, contextInputMultiplier: input, contextOutputMultiplier: output, contextInclusive: inclusive
});

add("gpt-6.1-terra", "OpenAI", 1, .05, 5, { cacheWrite: 1.25, cacheWriteLong: 2.5, ...context(272000) });
add("gpt-6.3-astra", "OpenAI", 8, .4, 40, { cacheWrite: 10, cacheWriteLong: 20, ...context(272000),
  source: SOURCES.Astra63 });
add("gpt-6.2-astra", "OpenAI", 8, .4, 40, { cacheWrite: 10, cacheWriteLong: 20, ...context(272000) });
add("gpt-6.2-sol", "OpenAI", 2, .1, 10, { cacheWrite: 2.5, cacheWriteLong: 5, ...context(272000) });
add("gpt-5.4-nano", "OpenAI", .2, .02, 1.25);
add("gpt-5.5-pro gpt-5.4-pro", "OpenAI", 30, null, 180, { cacheWrite: null, ...context(272000) });
add("gpt-5.2-pro", "OpenAI", 21, null, 168, { cacheWrite: null });
add("gpt-5-pro", "OpenAI", 15, null, 120, { cacheWrite: null });
add("gpt-5-mini", "OpenAI", .25, .025, 2);
add("gpt-5-nano", "OpenAI", .05, .005, .4);
add("gpt-4.1", "OpenAI", 2, .5, 8);
add("gpt-4.1-mini", "OpenAI", .4, .1, 1.6);
add("gpt-4.1-nano", "OpenAI", .1, .025, .4);
add("gpt-4o", "OpenAI", 2.5, 1.25, 10);
add("gpt-4o-2024-05-13", "OpenAI", 5, null, 15);
add("gpt-4o-mini", "OpenAI", .15, .075, .6);
add("o1", "OpenAI", 15, 7.5, 60);
add("o1-pro", "OpenAI", 150, null, 600);
add("o3-pro", "OpenAI", 20, null, 80);
add("o3", "OpenAI", 2, .5, 8);
add("o3-mini", "OpenAI", 1.1, .55, 4.4);
add("o4-mini", "OpenAI", 1.1, .275, 4.4);
add("gpt-4-turbo-2024-04-09", "OpenAI", 10, null, 30);
add("gpt-4-0613", "OpenAI", 30, null, 60);
add("gpt-3.5-turbo gpt-3.5-turbo-0125", "OpenAI", .5, null, 1.5);
add("gpt-5.6-cyber", "OpenAI", 12.5, 1.25, 75, { cacheWrite: 15.625, cacheWriteLong: 31.25,
  shortOnly: true, ...context(272000, 1, 1) });
add("gpt-rosalind-research gpt-rosalind-discovery", "OpenAI", 5, .5, 25);
add("chat-latest", "OpenAI", 5, .5, 30);
add("gpt-6.2-cyber", "OpenAI", 40, 2, 200, { cacheWrite: 50, cacheWriteLong: 100, ...context(272000) });
add("gpt-6-cyber", "OpenAI", 20, 2, 100, { cacheWrite: 25, cacheWriteLong: 50, ...context(272000) });
add("gpt-5.5-cyber-preview", "OpenAI", 12.5, 1.25, 75, { cacheWrite: null, shortOnly: true, ...context(272000, 1, 1) });
add("gpt-6-rosalind", "OpenAI", 10, 1, 50, { cacheWrite: 12.5, cacheWriteLong: 25, ...context(272000) });
add("gpt-6.3-astra-law gpt-6.3-astra-healthcare gpt-6.2-astra-law gpt-6.2-astra-healthcare",
  "OpenAI", 8, .4, 40, { cacheWrite: 10, cacheWriteLong: 20, ...context(272000) });
add("gpt-6-astra-law gpt-6-astra-healthcare", "OpenAI", 10, 1, 50, { cacheWrite: null, ...context(272000) });
add("gpt-6.2-sol-healthcare", "OpenAI", 2, .1, 10, { cacheWrite: 2.5, cacheWriteLong: 5, ...context(272000) });
add("gpt-6.1-sol-healthcare", "OpenAI", 2, .1, 10, { cacheWrite: null, ...context(272000) });
add("gpt-6.1-terra-healthcare", "OpenAI", 1, .05, 5, { cacheWrite: 1.25, cacheWriteLong: 2.5, ...context(272000) });
add("gpt-6-luna-healthcare", "OpenAI", .1, .01, .5, { cacheWrite: .125, cacheWriteLong: .25, ...context(272000) });
add("gpt-5-search-api", "OpenAI", 1.25, .125, 10, { cacheWrite: null });
add("gpt-realtime-2.1 gpt-realtime-2", "OpenAI", 4, .4, 24, { cacheWrite: null });
add("gpt-realtime-2.1-mini gpt-realtime-mini", "OpenAI", .6, .06, 2.4, { cacheWrite: null });
add("gpt-realtime-1.5 gpt-realtime", "OpenAI", 4, .4, 16, { cacheWrite: null });
add("gpt-audio-1.5 gpt-audio", "OpenAI", 2.5, null, 10, { cacheWrite: null });
add("gpt-audio-mini", "OpenAI", .6, null, 2.4, { cacheWrite: null });

function claude(names, input, cached, output, options = {}) {
  add(names, "Anthropic", input, cached, output, { cacheWrite: input * 1.25, cacheWriteLong: input * 2, ...options });
}
claude("claude-fable-5-2 claude-mythos-5-2", 8, .2, 40);
claude("claude-opus-5-6", 4, .2, 20);
claude("claude-opus-5-6-fast", 8, .4, 40);
claude("claude-sonnet-5-6", 2, .1, 10);
claude("claude-fable-5-1 claude-mythos-5-1", 10, .25, 50);
claude("claude-fable-5 claude-mythos-5", 10, 1, 50);
claude("claude-opus-5-5", 4, .2, 20);
claude("claude-opus-5-5-fast", 8, .4, 40);
claude("claude-sonnet-5-5", 2, .1, 10);
claude("claude-haiku-5-5", .1, .01, .5, context(100000, 5, 5));
claude("claude-opus-5 claude-opus-4-8 claude-opus-4-7 claude-opus-4-6 claude-opus-4-5", 5, .5, 25);
claude("claude-opus-5-fast claude-opus-4-8-fast", 10, 1, 50);
claude("claude-opus-4-1 claude-opus-4", 15, 1.5, 75);
claude("claude-sonnet-5", 2, .2, 10);
claude("claude-sonnet-4-6 claude-sonnet-4-5 claude-sonnet-4", 3, .3, 15);
claude("claude-haiku-4-5", 1, .1, 5);
claude("claude-3-5-haiku", .8, .08, 4);
// Historical Sonnet text rates: https://www.anthropic.com/news/claude-3-7-sonnet
claude("claude-3-7-sonnet claude-3-5-sonnet", 3, .3, 15);

add("gemini-4-carbon", "Google", 4, .2, 20, { cacheWrite: null });
add("gemini-4-neon", "Google", 3, .15, 15, { cacheWrite: null });
add("gemini-4-hydrogen", "Google", 1.5, .075, 7.5, { cacheWrite: null });
add("gemini-4-argon", "Google", 2, .1, 10, { scheduledRates: { startsAt: "2026-12-01", input: 4, cachedInput: .2, cacheWrite: 4, output: 20 }, note: "promotion" });
add("gemini-3.8-flash gemini-3.6-flash", "Google", .75, .075, 3.75, { cacheWrite: null, scheduledRates: { startsAt: "2027-01-01", input: 1.5, cachedInput: .15, cacheWrite: null, output: 7.5 }, note: "promotion" });
add("gemini-3.5-flash-lite", "Google", .3, .03, 2.5, { cacheWrite: null });
add("gemini-3.1-flash-lite", "Google", .25, .025, 1.5, { cacheWrite: null });
add("gemini-3.1-pro-preview gemini-3.1-pro-preview-customtools", "Google", 2, .2, 12, context(200000));
add("gemini-helium", "Google", 1.5, .075, 7.5, { cacheWrite: null });
add("gemini-live-1", "Google", .75, .0375, 4.50, { cacheWrite: null });
add("gemini-4-live gemini-3.8-live gemini-3.8-live-extended-thinking gemini-3.1-flash-live-preview",
  "Google", .75, null, 4.50, { cacheWrite: null });
add("gemini-omni-1.2-flash", "Google", 1.5, null, 9, { cacheWrite: null });
add("gemini-3.5-flash", "Google", 1.5, .15, 9, { cacheWrite: null });
add("gemini-3-flash-preview", "Google", .5, .05, 3, { cacheWrite: null });
add("gemini-2.5-pro", "Google", 1.25, .125, 10, { source: SOURCES.Vertex, cacheWrite: null, ...context(200000) });
add("gemini-2.5-flash", "Google", .3, .03, 2.5, { source: SOURCES.Vertex, cacheWrite: null });
add("gemini-2.5-flash-lite", "Google", .1, .01, .4, { source: SOURCES.Vertex, cacheWrite: null });
add("gemini-2.0-flash", "Google", .15, null, .6, { source: SOURCES.Vertex, cacheWrite: null });
add("gemini-2.0-flash-lite", "Google", .075, null, .3, { source: SOURCES.Vertex, cacheWrite: null });

add("grok-4.7 grok-4.6", "xAI", 2, .5, 6, context(200000, 2, 2, true));
add("grok-4.7-fast", "xAI", 4, 1, 12, context(200000, 1.5, 1.5));
add("grok-4.5", "xAI", 2, .3, 6, context(200000, 2, 2, true));
add("grok-4.3 grok-4.20-multi-agent-0309 grok-4.20-0309-reasoning grok-4.20-0309-non-reasoning", "xAI", 1.25, .2, 2.5, context(200000, 2, 2, true));
add("grok-build-0.1", "xAI", 1, .2, 2, context(200000, 2, 2, true));

// The directory shows list prices; the meter selects peak/off-peak by UTC.
add("deepseek-v4-pro", "DeepSeek", 1.32, .044, 3.96, { note: "peak" });
add("deepseek-flash deepseek-v4.1-flash", "DeepSeek", .3, .006, 1.2, { note: "peak" });
add("deepseek-v4-flash", "DeepSeek", .3, .006, 1.2, { note: "peak" });
add("deepseek-v4-flash-vision-exp", "DeepSeek", .3, .006, 1.2, { note: "peak" });
add("glm-5.4", "Z.AI", 1.4, .26, 4.4, { cacheWrite: null });
add("glm-5.3-flashx glm-5.3-flashx-legal", "Z.AI", .37, .075, 1.25);
add("glm-5.1", "Z.AI", 1.4, .26, 4.4);
add("glm-5", "Z.AI", 1, .2, 3.2);
add("glm-4.7 glm-4.6", "Z.AI", .6, .11, 2.2);
add("glm-4.7-flashx", "Z.AI", .07, .01, .4, { cacheWrite: null });
add("glm-4.5", "Z.AI", .6, .11, 2.2, { cacheWrite: null });
add("glm-4.5-x", "Z.AI", 2.2, .45, 8.9, { cacheWrite: null });
add("glm-4.5-air", "Z.AI", .2, .03, 1.1, { cacheWrite: null });
add("glm-4.5-airx", "Z.AI", 1.1, .22, 4.5, { cacheWrite: null });
add("glm-4-32b-0414-128k", "Z.AI", .1, null, .1, { cacheWrite: null });
add("glm-4.7-flash glm-4.5-flash glm-4.6v-flash", "Z.AI", 0, 0, 0, { cacheWrite: null });
add("glm-4.6v", "Z.AI", .3, .05, .9, { cacheWrite: null });
add("glm-4.6v-flashx", "Z.AI", .04, .004, .4, { cacheWrite: null });
add("glm-4.5v", "Z.AI", .6, .11, 1.8, { cacheWrite: null });
add("glm-ocr", "Z.AI", .03, null, .03, { cacheWrite: null });
add("minimax-m4", "MiniMax", .8, .05, 3.1, { cacheWrite: null });
add("minimax-m4-highspeed", "MiniMax", 1.6, .1, 6.2, { cacheWrite: null });
add("minimax-m3", "MiniMax", .3, .06, 1.2, context(512000, 2, 2));
add("minimax-m3.1-flash", "MiniMax", .15, .015, .6);
// Global Qwen USD basis; regional and reseller prices can differ.
add("qwen3.8-flash", "Qwen", .113, null, .382, { cacheWrite: null, note: "global" });

// Global deployment only. An entry is [exclusive lower bound, input, output].
// Published prices are rounded independently, so keep the actual tier prices.
function qwen(name, input, output, levels = [], cachedInput = null) {
  const tiers = levels.map(([over, input, output]) => ({ over, input, output }));
  add(name, "Qwen", input, cachedInput, output, { source: SOURCES.Alibaba, note: "global", cacheWrite: null,
    ...(tiers.length ? { contextThreshold: tiers[0].over, contextTiers: tiers } : {}) });
}
qwen("qwen4-max", 1.413, 4.24);
qwen("qwen4-35b-a3b", .057, .339);
qwen("qwen3.8-omni-flash", .113, .382, [], .014);
qwen("qwen3.7-max", 1.65, 4.951);
qwen("qwen3.7-plus", .276, 1.101, [[256000, .826, 3.301]]);
qwen("qwen3.7-flash", .028, .110, [[32000, .083, .330], [256000, .165, .660]]);
qwen("qwen3.6-plus", .276, 1.651, [[256000, 1.101, 6.602]]);
qwen("qwen3.6-flash", .165, .99, [[256000, .66, 3.961]]);
qwen("qwen3.6-35b-a3b", .248, 1.485);
qwen("qwen3.5-plus", .115, .688, [[128000, .287, 1.72], [256000, .573, 3.44]]);
qwen("qwen3.5-flash", .029, .287, [[128000, .115, 1.147], [256000, .172, 1.72]]);
qwen("qwen3.5-397b-a17b", .172, 1.032, [[128000, .43, 2.58]]);
qwen("qwen3.5-122b-a10b", .115, .917, [[128000, .287, 2.294]]);
qwen("qwen3.5-27b", .086, .688, [[128000, .258, 2.064]]);
qwen("qwen3.5-35b-a3b", .057, .459, [[128000, .229, 1.835]]);
qwen("qwen3-vl-plus", .143, 1.434, [[32000, .215, 2.15], [128000, .43, 4.301]]);
qwen("qwen3-coder-flash", .144, .574, [[32000, .216, .861], [128000, .359, 1.434], [256000, .717, 3.584]]);
qwen("qwen-flash", .022, .216, [[128000, .087, .861], [256000, .173, 1.721]]);
qwen("qwen-vl-ocr", .043, .072);
qwen("qwen-mt-plus", .259, .775);
qwen("qwen-mt-flash", .101, .280);
qwen("qwen-mt-lite", .086, .229);

add("mistral-5-flash", "Mistral", .21, .025, .6, { cacheWrite: null });
add("mistral-5-nano", "Mistral", .105, .0125, .30, { cacheWrite: null });
add("mistral-large-4-0", "Mistral", .70, .07, 2.10, { cacheWrite: null });
add("mistral-medium-3-5", "Mistral", 1.5, .75, 7.5, { cacheWrite: null });
add("mistral-small-2603", "Mistral", .15, null, .6, { cacheWrite: null });
add("ministral-14b-2512", "Mistral", .2, null, .2, { cacheWrite: null });
add("ministral-8b-2512", "Mistral", .15, null, .15, { cacheWrite: null });
add("ministral-3b-2512", "Mistral", .1, null, .1, { cacheWrite: null });
add("mistral-7b", "Mistral", .25, null, .25, { cacheWrite: null });
add("magistral-small", "Mistral", .5, null, 1.5, { cacheWrite: null });
add("magistral-medium", "Mistral", 2, null, 5, { cacheWrite: null });
add("kimi-k3.2-flash", "Kimi", .30, .006, 1.20, { cacheWrite: .30, cacheWriteLong: .60 });
add("kimi-k3.1-pro", "Kimi", 2, .20, 10, { cacheWrite: 2, cacheWriteLong: 4 });
add("kimi-k3.1-pro-highspeed", "Kimi", 4, .20, 20, { cacheWrite: 4, cacheWriteLong: 8 });
add("kimi-k2.7-code-highspeed", "Kimi", 1.9, .38, 8, { cacheWrite: null });
add("step-5 step-5-preview", "StepFun", 1, .10, 2.70);
add("step-3.7-flash", "StepFun", .2, .04, 1.15, { cacheWrite: null });
add("step-1o-turbo-vision", "StepFun", .36, .07, 1.15, { cacheWrite: null });
add("step-3.5-flash", "StepFun", .1, .02, .3, { cacheWrite: null });
add("step-3.5-flash-2603", "StepFun", .1, .02, .3, { cacheWrite: null });
add("command-r-03-2024", "Cohere", .5, null, 1.5, { cacheWrite: null });
add("command-r-plus-08-2024", "Cohere", 2.50, null, 10, { cacheWrite: null });
add("command-r-plus-04-2024", "Cohere", 3, null, 15, { cacheWrite: null });
add("command", "Cohere", 1, null, 2, { cacheWrite: null });
add("jamba-mini", "AI21", .2, null, .4, { cacheWrite: null });
add("jamba-large", "AI21", 2, null, 8, { cacheWrite: null });
add("command-r7b-12-2024", "Cohere", .0375, null, .15, { cacheWrite: null });
add("sonar", "Perplexity", 1, null, 1, { cacheWrite: null });
add("sonar-pro", "Perplexity", 3, null, 15, { cacheWrite: null });
add("sonar-reasoning-pro", "Perplexity", 2, null, 8, { cacheWrite: null });
add("muse-wonder-1.0", "Meta", 4, .20, 20, { cacheWrite: null });
add("muse-spark-1.3 muse-spark-1.2 muse-spark-1.1", "Meta", 1.25, .15, 4.25, { cacheWrite: null });
add("muse-ember-1.1", "Meta", .07, .002, .35, { cacheWrite: null });
add("muse-ember-1.0", "Meta", .1, .004, .50, { cacheWrite: null, ...context(200000, 3, 3) });

add("codex-mini-latest", "OpenAI", 1.5, .375, 6);
add("gpt-5 gpt-5-codex gpt-5.1 gpt-5.1-codex gpt-5.1-codex-max", "OpenAI", 1.25, .125, 10);
add("gpt-5-codex-mini gpt-5.1-codex-mini", "OpenAI", .25, .025, 2);
add("gpt-5.2 gpt-5.2-codex gpt-5.3-codex", "OpenAI", 1.75, .175, 14);
add("gpt-5.4", "OpenAI", 2.5, .25, 15, context(272000));
add("gpt-5.4-mini", "OpenAI", .75, .075, 4.5);
add("gpt-5.5", "OpenAI", 5, .5, 30, context(272000));
add("gpt-5.6-sol", "OpenAI", 5, .5, 30, { cacheWrite: 6.25, cacheWriteLong: 12.5, ...context(272000) });
add("gpt-5.6-terra", "OpenAI", 2, .2, 12, { cacheWrite: 2.5, cacheWriteLong: 5, ...context(272000) });
add("gpt-5.6-luna gpt-reserve", "OpenAI", .2, .02, 1.2, { cacheWrite: .25, cacheWriteLong: .5, ...context(272000) });
add("gpt-6-astra", "OpenAI", 10, 1, 50, { cacheWrite: 12.5, cacheWriteLong: 25, ...context(272000) });
add("gpt-6-sol", "OpenAI", 2, .2, 10, { cacheWrite: 2.5, cacheWriteLong: 5, ...context(272000) });
add("gpt-6.1-sol", "OpenAI", 2, .1, 10, { cacheWrite: 2.5, cacheWriteLong: 5, ...context(272000) });
add("gpt-6-luna", "OpenAI", .1, .01, .5, { cacheWrite: .125, cacheWriteLong: .25, ...context(272000) });
add("deepseek-reasoner", "DeepSeek", .55, .14, 2.19);
add("deepseek-chat", "DeepSeek", .27, .07, 1.1);
add("glm-5.3 glm-5.2", "Z.AI", 1.4, .26, 4.4);
add("glm-5.3-flash", "Z.AI", .15, .03, .5);
add("qwen3.8-max", "Qwen", 1.65, .206, 4.951, { cacheWrite: 2.063 });
add("minimax-m2.7", "MiniMax", .3, .06, 1.2, { cacheWrite: .375 });
add("minimax-m2.7-highspeed", "MiniMax", .6, .06, 2.4, { cacheWrite: .375 });
add("minimax-m2.5", "MiniMax", .3, .03, 1.2, { cacheWrite: .375 });
add("minimax-m2.5-highspeed", "MiniMax", .6, .03, 2.4, { cacheWrite: .375 });
add("kimi-k3", "Kimi", 3, .3, 15, { cacheWrite: 3, cacheWriteLong: 6 });
add("kimi-k2.7-code", "Kimi", .95, .19, 4, { cacheWrite: null });
add("kimi-k2.6", "Kimi", .95, .16, 4, { cacheWrite: null });
add("kimi-k2.5", "Kimi", .6, .1, 3, { cacheWrite: null });

const MODEL_PRICING = Object.freeze(catalog);
const suffix = "(?:-(?:latest|thinking|free|preview|\\d{8}|\\d{4}-\\d{2}-\\d{2}|\\d{4}))*(?:-v\\d+:\\d+)?";
const routed = Object.keys(catalog).filter(key => catalog[key].vendor !== "OpenAI").sort((a,b) => b.length-a.length)
  .map(key => [new RegExp("^(?:.*[/_.:-])?" + key.replace(/[.\-]/g, "[-_.]") + suffix + "$"), key]);
function catalogModelName(value) {
  for (const [pattern, key] of routed) if (pattern.test(value)) return key;
  return null;
}
function pricingShape(pricing) {
  if (pricing.contextTiers) return JSON.stringify(pricing.contextTiers.map(tier =>
    [tier.over, tier.input / pricing.input, tier.output / pricing.output]));
  return JSON.stringify([pricing.contextThreshold ?? (pricing.longContext ? 272000 : null),
    pricing.contextInputMultiplier ?? 2, pricing.contextOutputMultiplier ?? 1.5, Boolean(pricing.contextInclusive)]);
}
// Only dated, manufacturer-wide price changes belong here. Boundaries without
// a published hour use the UTC usage day. Windows are [from, until).
// https://developers.openai.com/api/docs/changelog
// https://community.openai.com/t/1391726
const historical = new Map();
function period(models, id, from, until, input, cachedInput, output, cacheWrite, cacheWriteLong = null) {
  for (const model of models.split(" ")) {
    const list = historical.get(model) || [];
    list.push({ id, from, until, rates: { input, cachedInput, output, cacheWrite, cacheWriteLong } });
    historical.set(model, list);
  }
}
period("gpt-5.6-sol", "summer", "2026-08-21", "2026-11-30", 4, .4, 20, 5, 10);
period("gpt-5.6-terra", "launch", null, "2026-07-30", 2.5, .25, 15, 3.125, 6.25);
period("gpt-5.6-luna gpt-reserve", "launch", null, "2026-07-30", 1, .1, 6, 1.25, 2.5);
// https://api-docs.deepseek.com/news/news260813/
// https://api-docs.deepseek.com/news/news260910/
const PEAK_START = "2026-08-16T16:00:00Z";
const FLASH_DROP = "2026-09-10T04:00:00Z";
const WEEKDAY_START = Date.parse(FLASH_DROP);
period("deepseek-v4-pro", "preview", null, PEAK_START, .435, .003625, .87, .435);
period("deepseek-v4-flash", "preview", null, PEAK_START, .14, .0028, .28, .14);
const FLASH_V4 = "deepseek-v4-flash deepseek-v4-flash-vision-exp";
period(FLASH_V4, "summer-peak", PEAK_START, FLASH_DROP, .44, .014, 1.32, .44);
period(FLASH_V4, "summer-offpeak", PEAK_START, FLASH_DROP, .22, .007, .66, .22);
const calendars = new Map();
for (const [model, pricing] of Object.entries(MODEL_PRICING)) {
  const windows = historical.get(model) || [];
  if (pricing.scheduledRates) {
    const { startsAt, ...rates } = pricing.scheduledRates;
    windows.push({ id: "scheduled", from: startsAt, until: null, rates });
  }
  if (pricing.note === "peak") {
    const { input, cachedInput, output, cacheWrite } = pricing;
    windows.push({ id: "offpeak", from: model === "deepseek-v4-pro" ? PEAK_START : FLASH_DROP, until: null, rates: {
      input: input / 2, cachedInput: cachedInput / 2, output: output / 2, cacheWrite: cacheWrite / 2
    } });
  }
  if (!windows.length) continue;
  calendars.set(pricing, windows.map(window => ({ ...window,
    start: window.from ? Date.parse(window.from) : -Infinity,
    end: window.until ? Date.parse(window.until) : Infinity
  })));
}

// Mainland statutory breaks. Weekend make-up workdays are still weekends
// under the vendor's Monday-Friday rule. Peak hours are in UTC.
const holidays = [
  ["2026-09-25", "2026-09-27"], ["2026-10-01", "2026-10-07"],
  ["2027-01-01", "2027-01-03"], ["2027-02-05", "2027-02-13"], ["2027-04-03", "2027-04-05"],
  ["2027-05-01", "2027-05-05"], ["2027-06-09", "2027-06-09"], ["2027-09-15", "2027-09-15"],
  ["2027-10-01", "2027-10-07"]
];
function deepSeekPeak(at) {
  const date = new Date(at), hour = date.getUTCHours(), weekday = date.getUTCDay();
  if (!((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10))) return false;
  if (at < WEEKDAY_START) return true;
  if (weekday === 0 || weekday === 6) return false;
  // Both peak windows fall on the same date in UTC and China.
  const day = date.toISOString().slice(0, 10);
  return !holidays.some(([start, end]) => day >= start && day <= end);
}

function effectivePricing(pricing, at) {
  const windows = calendars.get(pricing);
  if (!windows) return pricing;
  const time = Number.isFinite(at) ? at : Date.now();
  const window = windows.find(w => time >= w.start && time < w.end &&
    (w.id === "summer-peak" ? deepSeekPeak(time) : !w.id.endsWith("offpeak") || Number.isFinite(at) && !deepSeekPeak(time)));
  return { ...pricing, ...window?.rates, ratePeriod: window?.id || "standard" };
}

function pricingCalendar(model) {
  const base = MODEL_PRICING[canonicalModelName(model)];
  const windows = calendars.get(base);
  return windows && { base, windows };
}

const FAST_FACTORS = Object.freeze({ "gpt-5.5": 2.5, "gpt-4.1": 1.75, "gpt-4.1-mini": 1.75,
  "gpt-4o": 1.7, "gpt-4o-mini": 5 / 3 });
const ULTRA_PROMOTION_END = Date.UTC(2027, 2, 1, 8);
function hasTierChange(model) {
  const key = canonicalModelName(model);
  return key === "gpt-6.2-sol" || key === "gpt-6.2-astra";
}
function tierMultiplier(model, tier, at = Date.now()) {
  if (tier !== "UltraFast" && tier !== "Fast") return 1;
  const key = canonicalModelName(model);
  if (tier === "Fast") return Object.hasOwn(FAST_FACTORS, key) ? FAST_FACTORS[key] : 2;
  // March 1 midnight in Pacific standard time.
  if (!hasTierChange(key)) return 6;
  return !Number.isFinite(at) ? null : at < ULTRA_PROMOTION_END ? 3 : 6;
}
const UNIT_KEYS = ["input", "cached", "write", "writeLong", "output"];
function normalizePricingUnits(value) {
  if (!value || !UNIT_KEYS.every(key => Number.isFinite(value[key]) && value[key] >= 0 && value[key] <= Number.MAX_SAFE_INTEGER)) return null;
  return Object.fromEntries(UNIT_KEYS.map(key => [key, value[key]]));
}
function priceUnits(pricing, units, longRequests = 0) {
  if (pricing.shortOnly && longRequests > 0) return null;
  const rates = { input: pricing.input, cached: pricing.cachedInput, write: pricing.cacheWrite,
    writeLong: Object.hasOwn(pricing, "cacheWriteLong") ? pricing.cacheWriteLong : pricing.cacheWrite, output: pricing.output };
  if (UNIT_KEYS.some(key => units[key] > 0 && !Number.isFinite(rates[key]))) return null;
  return UNIT_KEYS.reduce((sum, key) => sum + units[key] * (rates[key] || 0), 0) / 1e6;
}
function usagePricingUnits(pricing, usage) {
  const threshold = pricing.contextThreshold ?? (pricing.longContext ? 272000 : null);
  const long = threshold !== null && (pricing.contextInclusive ? usage.inputTokens >= threshold : usage.inputTokens > threshold);
  const tier = pricing.contextTiers?.findLast(level => usage.inputTokens > level.over);
  const inputMultiplier = tier ? tier.input / pricing.input : long ? pricing.contextInputMultiplier ?? 2 : 1;
  const outputMultiplier = tier ? tier.output / pricing.output : long ? pricing.contextOutputMultiplier ?? 1.5 : 1;
  const units = { input: Math.max(0, usage.inputTokens - usage.cachedInputTokens - usage.cacheWriteInputTokens) * inputMultiplier,
    cached: usage.cachedInputTokens * inputMultiplier,
    write: (usage.cacheWriteInputTokens - (usage.cacheWriteLongInputTokens || 0)) * inputMultiplier,
    writeLong: (usage.cacheWriteLongInputTokens || 0) * inputMultiplier, output: usage.outputTokens * outputMultiplier };
  return { units, isLongContext: long };
}
// Codex++ gateways commonly add provider names, routing tiers, or availability
// suffixes. Match a bounded family/version token inside those decorated slugs,
// with the most specific variants first.
const THIRD_PARTY_MODEL_RULES = Object.freeze([
  [/^(?:.*[/_.:-])?deepseek[-_.:/]*v?4[-_.:/]*pro(?:$|[-_.:/])/, "deepseek-v4-pro"],
  [/^(?:.*[/_.:-])?deepseek[-_.:/]*v?4[-_.:/]*flash(?:$|[-_.:/])/, "deepseek-v4-flash"],
  [/^(?:.*[/_.:-])?deepseek[-_.:/]*(?:r1|reasoner)(?:$|[-_.:/])/, "deepseek-reasoner"],
  [/^(?:.*[/_.:-])?deepseek[-_.:/]*(?:v?3(?:\.\d+)?|chat)(?:$|[-_.:/])/, "deepseek-chat"],
  [/^(?:.*[/_.:-])?(?:z-ai[-_.:/]*)?glm[-_.:/]*5\.3[-_.:/]*flash(?:$|[-_.:/])/, "glm-5.3-flash"],
  [/^(?:.*[/_.:-])?(?:z-ai[-_.:/]*)?glm[-_.:/]*5\.3(?:$|[-_.:/])/, "glm-5.3"],
  [/^(?:.*[/_.:-])?(?:z-ai[-_.:/]*)?glm[-_.:/]*5\.2(?:$|[-_.:/])/, "glm-5.2"],
  [/^(?:.*[/_.:-])?qwen(?:[-_.:/]*qwen)?[-_.:/]*3\.8[-_.:/]*max(?:[-_.:/](?:free|latest|thinking|\d{8}|\d{4}-\d{2}-\d{2}))*$/, "qwen3.8-max"],
  [/^(?:.*[/_.:-])?gemini[-_.:/]*4[-_.:/]*helium(?:-latest|-preview)?$/, "gemini-helium"],
  [/^(?:.*[/_.:-])?(?:kimi[-_.:/]*)?k3\.2[-_.:/]*f(?:-latest|-preview)?$/, "kimi-k3.2-flash"],
  [/^(?:.*[/_.:-])?minimax[-_.:/]*m?2\.7[-_.:/]*highspeed(?:$|[-_.:/])/, "minimax-m2.7-highspeed"],
  [/^(?:.*[/_.:-])?minimax[-_.:/]*m?2\.7(?:$|[-_.:/])/, "minimax-m2.7"],
  [/^(?:.*[/_.:-])?minimax[-_.:/]*m?2\.5[-_.:/]*highspeed(?:$|[-_.:/])/, "minimax-m2.5-highspeed"],
  [/^(?:.*[/_.:-])?minimax[-_.:/]*m?2\.5(?:$|[-_.:/])/, "minimax-m2.5"],
  [/^(?:.*[/_.:-])?minimax[-_.:/]*m?3(?:$|[-_.:/])/, "minimax-m3"],
  [/^(?:.*[/_.:-])?(?:moonshot[-_.:/]*)?kimi[-_.:/]*k?2\.7[-_.:/]*code(?:$|[-_.:/])/, "kimi-k2.7-code"],
  [/^(?:.*[/_.:-])?(?:moonshot[-_.:/]*)?kimi[-_.:/]*k?2\.6(?:$|[-_.:/])/, "kimi-k2.6"],
  [/^(?:.*[/_.:-])?(?:moonshot[-_.:/]*)?kimi[-_.:/]*k?2\.5(?:$|[-_.:/])/, "kimi-k2.5"],
  [/^(?:.*[/_.:-])?(?:moonshot[-_.:/]*)?kimi[-_.:/]*k?3(?:$|[-_.:/](?!\d))/, "kimi-k3"]
]);

const MODEL_ALIASES = Object.freeze({
  "muse-wonder": "muse-wonder-1.0",
  "muse-ember": "muse-ember-1.0",
  "gpt-5.5-cyber": "gpt-5.5-cyber-preview",
  "gptreverse": "gpt-reserve",
  "gptreserve": "gpt-reserve",
  "codex-auto-review": "gpt-5.3-codex",
  "gpt-5.0": "gpt-5",
  "gpt-5.0-codex": "gpt-5-codex",
  "gpt-5.0-codex-mini": "gpt-5-codex-mini",
  "gpt-5.6": "gpt-5.6-sol"
});

const SNAPSHOT_MODEL_PATTERN = /-\d{4}-\d{2}-\d{2}$/;

function normalizeModelName(value) {
  if (typeof value !== "string") return "unknown";
  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized.length > 128 || !/^[a-z0-9._:/-]+$/.test(normalized)) {
    return "unknown";
  }
  return normalized;
}

function canonicalModelName(value) {
  const model = normalizeModelName(value);
  const aliased = Object.hasOwn(MODEL_ALIASES, model) ? MODEL_ALIASES[model] : model;
  if (Object.hasOwn(MODEL_PRICING, aliased)) return aliased;
  const catalogModel = catalogModelName(aliased);
  if (catalogModel) return catalogModel;
  if (aliased.includes("/")) {
    const slug = aliased.slice(aliased.lastIndexOf("/") + 1);
    const direct = canonicalModelName(slug);
    if (Object.hasOwn(MODEL_PRICING, direct)) return direct;
  }
  const thirdParty = THIRD_PARTY_MODEL_RULES.find(([pattern]) => pattern.test(aliased));
  if (thirdParty) return thirdParty[1];
  if (!SNAPSHOT_MODEL_PATTERN.test(aliased)) return aliased;
  const base = aliased.replace(SNAPSHOT_MODEL_PATTERN, "");
  return Object.hasOwn(MODEL_ALIASES, base) ? MODEL_ALIASES[base] : base;
}

function isThirdPartyModel(value) {
  const model = normalizeModelName(value);
  if (/^(?:MiniMax|Kimi|DeepSeek|Z\.AI|Qwen)$/.test(MODEL_PRICING[canonicalModelName(model)]?.vendor)) return true;
  return THIRD_PARTY_MODEL_RULES.some(([pattern]) => pattern.test(model));
}

function getModelPricing(value, now) {
  const model = canonicalModelName(value);
  if (!Object.hasOwn(MODEL_PRICING, model)) return null;
  return { cacheWriteLong: null, ...effectivePricing(MODEL_PRICING[model], now) };
}

const publicApi = { canonicalModelName, getModelPricing, pricingCalendar, tierMultiplier, priceUnits, usagePricingUnits };
if (typeof module !== "undefined" && module.exports) module.exports = {
  ...publicApi, MODEL_PRICING, ADDITIONAL_MODEL_PRICING: MODEL_PRICING, PRICING_DATE, SOURCES, catalogModelName,
  pricingShape, effectivePricing, normalizePricingUnits, normalizeModelName, isThirdPartyModel, UNIT_KEYS,
  FAST_FACTORS, hasTierChange
};
else root.OfficialPricing = Object.freeze(publicApi);
})(globalThis);
