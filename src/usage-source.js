// A publisher is not a billing channel. Keep a closed vocabulary: provider
// labels can contain private endpoints, account names or configuration data.
const PROVIDERS = Object.freeze({
  openai: "openai", custom: "custom", openrouter: "openrouter", tokenrouter: "tokenrouter",
  "4router": "4router", muzeai: "muzeai", "muze-ai": "muzeai",
  azure: "azure", "azure-openai": "azure", anthropic: "anthropic", google: "google",
  deepseek: "deepseek", minimax: "minimax", qwen: "qwen", ollama: "local", lmstudio: "local"
});
const AUTH_MODES = Object.freeze({
  chatgpt: "subscription", chatgptauth: "subscription",
  api_key: "api", apikey: "api", "api-key": "api"
});
const allowed = new Set(["unknown", "legacy", ...Object.values(PROVIDERS), ...Object.values(AUTH_MODES)]);

function normalizeSource(value) {
  return allowed.has(value) ? value : value == null ? "legacy" : "unknown";
}

function providerSource(settings, fallback = "legacy") {
  if (!settings) return fallback;
  const hasProvider = Object.hasOwn(settings, "model_provider_id") || Object.hasOwn(settings, "model_provider");
  const id = settings.model_provider_id ?? settings.model_provider;
  const provider = typeof id === "string" ? id.toLowerCase() : "";
  const route = hasProvider ? Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : "unknown" : fallback;
  const auth = settings.auth_mode ?? settings.authMode;
  if (route === "openai" && typeof auth === "string" && Object.hasOwn(AUTH_MODES, auth.toLowerCase())) {
    return AUTH_MODES[auth.toLowerCase()];
  }
  return route;
}

function sourceKey(row) {
  return normalizeSource(row.usageSource) + "|" + row.model;
}

function nativeChannel(value) {
  // Legacy counters retain their historical calibration, not a billing claim.
  return ["legacy", "subscription", "openai"].includes(normalizeSource(value));
}

module.exports = { PROVIDERS, AUTH_MODES, normalizeSource, providerSource, sourceKey, nativeChannel };
