const fsp = require("node:fs/promises");
const crypto = require("node:crypto");
const path = require("node:path");
const { StringDecoder } = require("node:string_decoder");
const { CostRecordProjector } = require("./cost-record-projector");
const { configuredSessionRoots, discoverCodexSources } = require("./codex-sources");
const { tokenUsageInfo, USAGE_RECORD_PATTERN, usageCounterValues, observeUsageMirror } = require("./usage-record");
const { calibrateCostSnapshot } = require("./cost-calibration");
const { localTokenUsageFromCost } = require("./token-usage");
const { ADDITIONAL_MODEL_PRICING, PRICING_DATE, SOURCES, catalogModelName, pricingShape, effectivePricing,
  normalizePricingUnits, priceUnits, usagePricingUnits, UNIT_KEYS } = require("./model-pricing-catalog");

const MAX_ROLLOUT_FILES = 1_000;
const MAX_ROLLOUT_FILE_BYTES = 512 * 1024 * 1024;
const MAX_ROLLOUT_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
const SCAN_CACHE_MS = 15 * 60 * 1_000;
const COST_SNAPSHOT_SCHEMA_VERSION = 7;
const { normalizeServiceTier, readServiceTier } = require("./task-telemetry");
const USAGE_ADAPTER_VERSION = 4;
const LONG_CONTEXT_THRESHOLD = 272_000;

// Standard API text-token prices in USD per one million tokens.
// Unknown slugs are deliberately left unpriced; recognized third-party models
// are resolved through the bounded rules below.
const MODEL_PRICING = Object.freeze({
  "codex-mini-latest": {
    input: 1.5,
    cachedInput: 0.375,
    cacheWrite: 1.5,
    output: 6
  },
  "gpt-5": {
    input: 1.25,
    cachedInput: 0.125,
    cacheWrite: 1.25,
    output: 10
  },
  "gpt-5-codex": {
    input: 1.25,
    cachedInput: 0.125,
    cacheWrite: 1.25,
    output: 10
  },
  "gpt-5-codex-mini": {
    input: 0.25,
    cachedInput: 0.025,
    cacheWrite: 0.25,
    output: 2
  },
  "gpt-5.1": {
    input: 1.25,
    cachedInput: 0.125,
    cacheWrite: 1.25,
    output: 10
  },
  "gpt-5.1-codex": {
    input: 1.25,
    cachedInput: 0.125,
    cacheWrite: 1.25,
    output: 10
  },
  "gpt-5.1-codex-max": {
    input: 1.25,
    cachedInput: 0.125,
    cacheWrite: 1.25,
    output: 10
  },
  "gpt-5.1-codex-mini": {
    input: 0.25,
    cachedInput: 0.025,
    cacheWrite: 0.25,
    output: 2
  },
  "gpt-5.2": {
    input: 1.75,
    cachedInput: 0.175,
    cacheWrite: 1.75,
    output: 14
  },
  "gpt-5.2-codex": {
    input: 1.75,
    cachedInput: 0.175,
    cacheWrite: 1.75,
    output: 14
  },
  "gpt-5.3-codex": {
    input: 1.75,
    cachedInput: 0.175,
    cacheWrite: 1.75,
    output: 14
  },
  "gpt-5.4": {
    input: 2.5,
    cachedInput: 0.25,
    cacheWrite: 2.5,
    output: 15,
    longContext: true
  },
  "gpt-5.4-mini": {
    input: 0.75,
    cachedInput: 0.075,
    cacheWrite: 0.75,
    output: 4.5
  },
  "gpt-5.5": {
    input: 5,
    cachedInput: 0.5,
    cacheWrite: 5,
    output: 30,
    longContext: true
  },
  // GPT-5.5 Cyber's public Codex rate card is 4x GPT-5.5 for every
  // token class, so this is the corresponding standard-API equivalent.
  "gpt-5.5-cyber": {
    input: 20,
    cachedInput: 2,
    cacheWrite: 20,
    output: 120
  },
  "gpt-5.6-sol": {
    input: 4,
    cachedInput: 0.4,
    cacheWrite: 5,
    output: 20,
    longContext: true
  },
  "gpt-5.6-terra": {
    input: 2,
    cachedInput: 0.2,
    cacheWrite: 2.5,
    output: 12,
    longContext: true
  },
  "gpt-5.6-luna": {
    input: 0.2,
    cachedInput: 0.02,
    cacheWrite: 0.25,
    output: 1.2,
    longContext: true
  },
  "gpt-6-astra": {
    input: 10,
    cachedInput: 1,
    cacheWrite: 12.5,
    output: 50,
    longContext: true
  },
  "gpt-6-sol": {
    input: 2,
    cachedInput: 0.2,
    cacheWrite: 2.5,
    output: 10,
    longContext: true
  },
  // https://developers.openai.com/api/docs/pricing (Standard, 2026-10-10).
  "gpt-6.1-sol": {
    input: 2,
    cachedInput: 0.1,
    cacheWrite: 2.5,
    output: 10,
    longContext: true
  },
  "gpt-6-luna": {
    input: 0.1,
    cachedInput: 0.01,
    cacheWrite: 0.125,
    output: 0.5,
    longContext: true
  },
  "gpt-reserve": {
    input: 0.2,
    cachedInput: 0.02,
    cacheWrite: 0.25,
    output: 1.2,
    longContext: true
  },
  "deepseek-v4-pro": {
    input: 0.435,
    cachedInput: 0.003625,
    cacheWrite: 0.435,
    output: 0.87
  },
  "deepseek-v4-flash": {
    input: 0.14,
    cachedInput: 0.0028,
    cacheWrite: 0.14,
    output: 0.28
  },
  "deepseek-reasoner": {
    input: 0.55,
    cachedInput: 0.14,
    cacheWrite: 0.55,
    output: 2.19
  },
  "deepseek-chat": {
    input: 0.27,
    cachedInput: 0.07,
    cacheWrite: 0.27,
    output: 1.1
  },
  "glm-5.3": {
    input: 1.4,
    cachedInput: 0.26,
    cacheWrite: 1.4,
    output: 4.4
  },
  "glm-5.3-flash": {
    input: 0.15,
    cachedInput: 0.03,
    cacheWrite: 0.15,
    output: 0.5
  },
  "glm-5.2": {
    input: 1.4,
    cachedInput: 0.26,
    cacheWrite: 1.4,
    output: 4.4
  },
  "qwen3.8-max": {
    input: 1.65,
    cachedInput: 0.206,
    cacheWrite: 2.063,
    output: 4.951
  },
  "minimax-m3": {
    input: 0.6,
    cachedInput: 0.12,
    cacheWrite: 0.6,
    output: 2.4
  },
  "minimax-m2.7": {
    input: 0.3,
    cachedInput: 0.06,
    cacheWrite: 0.375,
    output: 1.2
  },
  "minimax-m2.7-highspeed": {
    input: 0.6,
    cachedInput: 0.06,
    cacheWrite: 0.375,
    output: 2.4
  },
  "minimax-m2.5": {
    input: 0.3,
    cachedInput: 0.03,
    cacheWrite: 0.375,
    output: 1.2
  },
  "minimax-m2.5-highspeed": {
    input: 0.6,
    cachedInput: 0.03,
    cacheWrite: 0.375,
    output: 2.4
  },
  "kimi-k3": {
    input: 3,
    cachedInput: 3,
    cacheWrite: 3,
    output: 15
  },
  "kimi-k2.7-code": {
    input: 0.95,
    cachedInput: 0.95,
    cacheWrite: 0.95,
    output: 4
  },
  "kimi-k2.6": {
    input: 0.8939,
    cachedInput: 0.8939,
    cacheWrite: 0.8939,
    output: 3.7131
  },
  "kimi-k2.5": {
    input: 0.574,
    cachedInput: 0.574,
    cacheWrite: 0.574,
    output: 3.011
  },
  ...ADDITIONAL_MODEL_PRICING
});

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
  [/^(?:.*[/_.:-])?qwen(?:[-_.:/]*qwen)?[-_.:/]*3\.8[-_.:/]*max(?:$|[-_.:/])/, "qwen3.8-max"],
  [/^(?:.*[/_.:-])?minimax[-_.:/]*m?2\.7[-_.:/]*highspeed(?:$|[-_.:/])/, "minimax-m2.7-highspeed"],
  [/^(?:.*[/_.:-])?minimax[-_.:/]*m?2\.7(?:$|[-_.:/])/, "minimax-m2.7"],
  [/^(?:.*[/_.:-])?minimax[-_.:/]*m?2\.5[-_.:/]*highspeed(?:$|[-_.:/])/, "minimax-m2.5-highspeed"],
  [/^(?:.*[/_.:-])?minimax[-_.:/]*m?2\.5(?:$|[-_.:/])/, "minimax-m2.5"],
  [/^(?:.*[/_.:-])?minimax[-_.:/]*m?3(?:$|[-_.:/])/, "minimax-m3"],
  [/^(?:.*[/_.:-])?(?:moonshot[-_.:/]*)?kimi[-_.:/]*k?2\.7[-_.:/]*code(?:$|[-_.:/])/, "kimi-k2.7-code"],
  [/^(?:.*[/_.:-])?(?:moonshot[-_.:/]*)?kimi[-_.:/]*k?2\.6(?:$|[-_.:/])/, "kimi-k2.6"],
  [/^(?:.*[/_.:-])?(?:moonshot[-_.:/]*)?kimi[-_.:/]*k?2\.5(?:$|[-_.:/])/, "kimi-k2.5"],
  [/^(?:.*[/_.:-])?(?:moonshot[-_.:/]*)?kimi[-_.:/]*k?3(?:$|[-_.:/])/, "kimi-k3"]
]);

const MODEL_ALIASES = Object.freeze({
  "gptreverse": "gpt-reserve",
  "gptreserve": "gpt-reserve",
  "codex-auto-review": "gpt-5.3-codex",
  "gpt-5.0": "gpt-5",
  "gpt-5.0-codex": "gpt-5-codex",
  "gpt-5.0-codex-mini": "gpt-5-codex-mini",
  "gpt-5.6": "gpt-5.6-sol"
});

const SNAPSHOT_MODEL_PATTERN = /-\d{4}-\d{2}-\d{2}$/;

function normalizeCount(value) {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.floor(value));
}

function safeAdd(left, right) {
  return Math.min(Number.MAX_SAFE_INTEGER, normalizeCount(left) + normalizeCount(right));
}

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
  const aliased = MODEL_ALIASES[model] || model;
  if (MODEL_PRICING[aliased]) return aliased;
  const catalogModel = catalogModelName(aliased);
  if (catalogModel) return catalogModel;
  if (aliased.startsWith("openai/")) return canonicalModelName(aliased.slice(7));
  const thirdParty = THIRD_PARTY_MODEL_RULES.find(([pattern]) => pattern.test(aliased));
  if (thirdParty) return thirdParty[1];
  if (!SNAPSHOT_MODEL_PATTERN.test(aliased)) return aliased;
  const base = aliased.replace(SNAPSHOT_MODEL_PATTERN, "");
  return MODEL_ALIASES[base] || base;
}

function isThirdPartyModel(value) {
  const model = normalizeModelName(value);
  if (model.includes("minimax") && /^minimax-m4(?:-highspeed)?$/.test(catalogModelName(model))) return true;
  return THIRD_PARTY_MODEL_RULES.some(([pattern]) => pattern.test(model));
}

function getModelPricing(value) {
  const model = canonicalModelName(value);
  const pricing = MODEL_PRICING[model];
  if (!pricing) return null;
  const vendor = pricing.vendor || (/^(?:gpt|codex|o\d)/.test(model) ? "OpenAI" :
    model.startsWith("deepseek") ? "DeepSeek" : model.startsWith("glm") ? "Z.AI" :
    model.startsWith("qwen") ? "Qwen" : model.startsWith("minimax") ? "MiniMax" : "Kimi");
  return effectivePricing({ ...pricing, vendor, source: pricing.source || SOURCES[vendor] || "https://platform.kimi.ai/docs/pricing/chat",
    cacheWriteLong: pricing.cacheWriteLong ??
      (vendor === "OpenAI" && /^(?:gpt-6-(?:astra|sol|luna)|gpt-6\.1-(?:sol|terra)|gpt-5\.6-(?:sol|terra|luna)|gpt-reserve)$/.test(model)
        ? pricing.cacheWrite * 2 : null) });
}

function normalizeUsage(value, cachedInputIsExclusive = false) {
  const reportedInputTokens = normalizeCount(value?.input_tokens ?? value?.prompt_tokens ?? value?.inputTokens);
  const reportedCachedInputTokens = normalizeCount(
    value?.cached_input_tokens ?? value?.cache_read_input_tokens ?? value?.input_tokens_details?.cached_tokens ?? value?.prompt_tokens_details?.cached_tokens ?? value?.cachedInputTokens
  );
  const reportedLongWrite = normalizeCount(value?.cache_write_1h_input_tokens ?? value?.cache_write_12h_input_tokens ?? value?.cache_creation?.ephemeral_1h_input_tokens ?? value?.cacheWriteLongInputTokens);
  const shortWrite = normalizeCount(value?.cache_write_5m_input_tokens ?? value?.cache_write_30m_input_tokens ?? value?.cache_creation?.ephemeral_5m_input_tokens);
  const reportedCacheWrite = normalizeCount(value?.cache_write_input_tokens ?? value?.cache_creation_input_tokens ?? value?.cacheWriteInputTokens ?? safeAdd(shortWrite, reportedLongWrite));
  const outputTokens = normalizeCount(value?.output_tokens ?? value?.completion_tokens ?? value?.outputTokens);
  const explicitExclusive = value?.cache_read_input_tokens !== undefined || value?.cache_creation_input_tokens !== undefined;
  const exclusive = explicitExclusive ||
    ((reportedCachedInputTokens > 0 || reportedCacheWrite > 0) && value?.total_tokens === reportedInputTokens + reportedCachedInputTokens + reportedCacheWrite + outputTokens) ||
    (cachedInputIsExclusive && value?.total_tokens !== reportedInputTokens + outputTokens);
  const inputTokens = exclusive
    ? safeAdd(safeAdd(reportedInputTokens, reportedCachedInputTokens), reportedCacheWrite)
    : reportedInputTokens;
  const cachedInputTokens = Math.min(inputTokens, reportedCachedInputTokens);
  const cacheWriteInputTokens = Math.min(
    Math.max(0, inputTokens - cachedInputTokens),
    reportedCacheWrite
  );
  return {
    inputTokens,
    cachedInputTokens,
    cacheWriteInputTokens,
    cacheWriteLongInputTokens: Math.min(cacheWriteInputTokens, reportedLongWrite),
    outputTokens,
    reasoningOutputTokens: normalizeCount(
      value?.reasoning_output_tokens ?? value?.output_tokens_details?.reasoning_tokens ?? value?.completion_tokens_details?.reasoning_tokens ?? value?.reasoningOutputTokens
    )
  };
}

function calculateUsageCost(model, value, serviceTier = null) {
  const quote = usageQuote(model, value, serviceTier);
  return quote?.cost == null ? null : quote;
}

// Keep every weighted input class even when its rate is unpublished. Otherwise
// a second, priced call can make an incomplete subtotal look fully priced.
function usageQuote(model, value, serviceTier) {
  const pricing = getModelPricing(model);
  if (!pricing) return null;
  const usage = normalizeUsage(
    value,
    isThirdPartyModel(model) && Object.hasOwn(value || {}, "input_tokens")
  );
  const { units, isLongContext } = usagePricingUnits(pricing, usage);
  const multiplier = serviceTier === "UltraFast" ? 6 : serviceTier === "Fast" ? 2 : 1;
  for (const key of UNIT_KEYS) units[key] *= multiplier;
  const cost = priceUnits(pricing, units);
  return {
    cost,
    isLongContext,
    pricing,
    pricingUnits: units,
    pricingShape: pricingShape(pricing)
  };
}

function usageSignature(info) {
  const total = info?.total_token_usage;
  const last = info?.last_token_usage;
  if (!total || !last) return null;
  return crypto.createHash("sha256").update(usageCounterValues(total).concat(usageCounterValues(last)).join(":")).digest("hex");
}

function normalizedUsageDay(value) {
  if (typeof value !== "string") return null;
  const day = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const timestamp = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === day
    ? day
    : null;
}

function createUnattributedUsage() {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    requestCount: 0
  };
}

function createAccumulator() {
  return {
    activeModel: "unknown",
    seenUsage: new Set(),
    usageMirrors: {},
    models: new Map(),
    unattributedUsage: createUnattributedUsage(),
    dailyUsage: new Map(),
    invalidLines: 0,
    duplicateEvents: 0
  };
}

function getDailyUsage(accumulator, day) {
  if (!day) return null;
  const existing = accumulator.dailyUsage.get(day);
  if (existing) return existing;
  const created = {
    date: day,
    models: new Map(),
    unattributedUsage: createUnattributedUsage()
  };
  accumulator.dailyUsage.set(day, created);
  return created;
}

function addUnattributedToTarget(target, usage) {
  target.inputTokens = safeAdd(target.inputTokens, usage.inputTokens);
  target.cachedInputTokens = safeAdd(target.cachedInputTokens, usage.cachedInputTokens);
  target.cacheWriteInputTokens = safeAdd(target.cacheWriteInputTokens, usage.cacheWriteInputTokens);
  target.outputTokens = safeAdd(target.outputTokens, usage.outputTokens);
  target.reasoningOutputTokens = safeAdd(
    target.reasoningOutputTokens,
    usage.reasoningOutputTokens
  );
  target.requestCount = safeAdd(target.requestCount, 1);
}

function addUnattributedUsage(accumulator, rawUsage, day = null) {
  const usage = normalizeUsage(rawUsage);
  if (!usage.inputTokens && !usage.outputTokens && !usage.cacheWriteInputTokens) return;
  addUnattributedToTarget(accumulator.unattributedUsage, usage);
  const daily = getDailyUsage(accumulator, day);
  if (daily) addUnattributedToTarget(daily.unattributedUsage, usage);
}

function addUsageToModels(models, modelName, usage, serviceTier) {
  const entry = models.get(modelName) || {
    model: modelName,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    cacheWriteLongInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    requestCount: 0,
    longContextRequests: 0,
    estimatedCostUsd: 0,
    pricingUnits: Object.fromEntries(UNIT_KEYS.map(key => [key, 0])),
    priced: Boolean(getModelPricing(modelName))
  };
  entry.inputTokens = safeAdd(entry.inputTokens, usage.inputTokens);
  entry.cachedInputTokens = safeAdd(entry.cachedInputTokens, usage.cachedInputTokens);
  entry.cacheWriteInputTokens = safeAdd(
    entry.cacheWriteInputTokens,
    usage.cacheWriteInputTokens
  );
  entry.cacheWriteLongInputTokens = safeAdd(entry.cacheWriteLongInputTokens, usage.cacheWriteLongInputTokens);
  entry.outputTokens = safeAdd(entry.outputTokens, usage.outputTokens);
  entry.reasoningOutputTokens = safeAdd(
    entry.reasoningOutputTokens,
    usage.reasoningOutputTokens
  );
  entry.requestCount = safeAdd(entry.requestCount, 1);
  const cost = usageQuote(modelName, usage, serviceTier);
  if (cost) {
    if (cost.cost === null) entry.pricingPending = true;
    else entry.estimatedCostUsd += cost.cost;
    if (entry.pricingUnits) for (const key of UNIT_KEYS) entry.pricingUnits[key] += cost.pricingUnits[key];
    entry.pricingShape = cost.pricingShape;
    if (cost.isLongContext) entry.longContextRequests += 1;
  }
  models.set(modelName, entry);
}

function addUsage(accumulator, model, rawUsage, day, serviceTier) {
  const usage = normalizeUsage(rawUsage, isThirdPartyModel(model));
  if (!usage.inputTokens && !usage.outputTokens && !usage.cacheWriteInputTokens) return;
  const modelName = normalizeModelName(model);
  addUsageToModels(accumulator.models, modelName, usage, serviceTier);
  const daily = getDailyUsage(accumulator, day);
  if (daily) addUsageToModels(daily.models, modelName, usage, serviceTier);
}

function removeMirrorContribution(accumulator, contribution) {
  const { model, day, usage } = contribution;
  const remove = target => {
    if (!target) return;
    for (const [key, count] of Object.entries(usage)) target[key] = Math.max(0, (target[key] || 0) - count);
    target.requestCount = Math.max(0, target.requestCount - 1);
    if (model !== "unknown") {
      const cost = usageQuote(model, usage, contribution.serviceTier);
      if (cost) {
        target.estimatedCostUsd = Math.max(0, (target.estimatedCostUsd || 0) - (cost.cost ?? 0));
        if (target.pricingUnits) for (const key of UNIT_KEYS) {
          target.pricingUnits[key] = Math.max(0, target.pricingUnits[key] - cost.pricingUnits[key]);
        }
        if (cost.isLongContext) target.longContextRequests = Math.max(0, target.longContextRequests - 1);
      }
    }
  };
  remove(model === "unknown" ? accumulator.unattributedUsage : accumulator.models.get(model));
  const daily = day && accumulator.dailyUsage.get(day);
  if (daily) remove(model === "unknown" ? daily.unattributedUsage : daily.models.get(model));
  accumulator.duplicateEvents += 1;
}

// A mirrored usage record can be the only copy carrying the actual service tier.
function applyMirrorTier(accumulator, kept, tier) {
  if (!kept || kept.explicitTier || !tier || kept.model === "unknown") return;
  const before = usageQuote(kept.model, kept.usage, kept.serviceTier);
  const after = usageQuote(kept.model, kept.usage, tier);
  if (!before || !after) return;
  for (const target of [accumulator.models.get(kept.model), accumulator.dailyUsage.get(kept.day)?.models.get(kept.model)]) {
    if (!target) continue;
    if (after.cost !== null && before.cost !== null) target.estimatedCostUsd += after.cost - before.cost;
    if (target.pricingUnits) for (const key of UNIT_KEYS) target.pricingUnits[key] += after.pricingUnits[key] - before.pricingUnits[key];
  }
  kept.serviceTier = tier;
  kept.explicitTier = tier;
}

function consumeRolloutLine(accumulator, line) {
  if (typeof line !== "string" || !line) return;

  if (/"type"\s*:\s*"(?:turn_context|thread_settings_applied|task_started)"/.test(line)) {
    try {
      const record = JSON.parse(line);
      if (record?.type === "turn_context") {
        accumulator.activeModel = normalizeModelName(record?.payload?.model);
        accumulator.turnTier = readServiceTier(record) ?? accumulator.startTier;
      } else if (record?.type === "event_msg" && record.payload?.type === "task_started") {
        accumulator.startTier = normalizeServiceTier(record.payload.service_tier ?? record.payload.serviceTier);
        accumulator.turnTier = accumulator.startTier;
      } else if (record?.type === "event_msg" && record.payload?.type === "thread_settings_applied") {
        accumulator.appliedTier = readServiceTier(record, accumulator.appliedTier);
      }
    } catch {
      accumulator.invalidLines += 1;
    }
    return;
  }

  if (!USAGE_RECORD_PATTERN.test(line)) {
    return;
  }

  try {
    const record = JSON.parse(line);
    const info = tokenUsageInfo(record);
    if (!info) return;
    const signature = usageSignature(info);
    const exactDuplicate = Boolean(signature && accumulator.seenUsage.has(signature));
    const day = normalizedUsageDay(record?.timestamp);
    const usage = normalizeUsage(info.last_token_usage, isThirdPartyModel(accumulator.activeModel));
    const explicitTier = normalizeServiceTier(info.service_tier ?? info.serviceTier);
    const serviceTier = explicitTier ?? accumulator.turnTier ?? accumulator.appliedTier;
    const contribution = usage.inputTokens || usage.outputTokens || usage.cacheWriteInputTokens
      ? { model: accumulator.activeModel, day, usage, serviceTier, explicitTier, signature } : null;
    const mirror = observeUsageMirror(accumulator.usageMirrors, record, contribution, exactDuplicate);
    if (mirror.rollback) {
      removeMirrorContribution(accumulator, mirror.rollback);
      applyMirrorTier(accumulator, mirror.rollback.kept, mirror.rollback.explicitTier);
    }
    if (contribution && accumulator.usageMirrors.pending === contribution && explicitTier && accumulator.lastCharge) {
      contribution.kept = { ...accumulator.lastCharge };
    }
    if (signature) accumulator.seenUsage.add(signature);
    if (exactDuplicate || mirror.duplicate) {
      if (mirror.duplicate || accumulator.lastCharge?.signature === signature) applyMirrorTier(accumulator, accumulator.lastCharge, explicitTier);
      accumulator.duplicateEvents += 1;
      return;
    }
    accumulator.lastCharge = contribution ? { model: contribution.model, day, usage, serviceTier, explicitTier, signature } : null;
    if (accumulator.activeModel === "unknown") {
      addUnattributedUsage(accumulator, info?.last_token_usage, day);
    } else {
      addUsage(accumulator, accumulator.activeModel, info?.last_token_usage, day, serviceTier);
    }
  } catch {
    accumulator.invalidLines += 1;
  }
}

function finalizeModels(models) {
  return [...models.values()].map(entry => {
    const pricing = getModelPricing(entry.model);
    const cacheHitRate = entry.inputTokens
      ? entry.cachedInputTokens / entry.inputTokens * 100
      : 0;
    return {
      ...entry,
      priced: Boolean(pricing) && !entry.pricingPending,
      estimatedCostUsd: pricing && !entry.pricingPending ? Number((entry.estimatedCostUsd || 0).toFixed(6)) : null,
      cacheHitRate: Number(cacheHitRate.toFixed(2)),
      pricing: publicPricing(pricing)
    };
  }).sort((left, right) => {
    if (left.priced !== right.priced) return left.priced ? -1 : 1;
    const costDifference = (right.estimatedCostUsd || 0) - (left.estimatedCostUsd || 0);
    if (costDifference) return costDifference;
    return (right.inputTokens + right.outputTokens) - (left.inputTokens + left.outputTokens);
  });
}

function prefixedUnattributedUsage(value) {
  return {
    unattributedInputTokens: normalizeCount(value?.inputTokens),
    unattributedCachedInputTokens: normalizeCount(value?.cachedInputTokens),
    unattributedCacheWriteInputTokens: normalizeCount(value?.cacheWriteInputTokens),
    unattributedOutputTokens: normalizeCount(value?.outputTokens),
    unattributedReasoningOutputTokens: normalizeCount(value?.reasoningOutputTokens),
    unattributedRequestCount: normalizeCount(value?.requestCount)
  };
}

function finalizeAccumulator(accumulator, metadata = {}) {
  const models = finalizeModels(accumulator.models);
  const dailyUsage = [...accumulator.dailyUsage.values()]
    .map(row => ({
      date: row.date,
      models: finalizeModels(row.models),
      ...prefixedUnattributedUsage(row.unattributedUsage)
    }))
    .sort((left, right) => left.date.localeCompare(right.date));
  const estimatedCostUsd = models.reduce(
    (total, model) => total + (model.estimatedCostUsd || 0),
    0
  );
  return {
    scanned: true,
    pricingDate: PRICING_DATE,
    estimatedCostUsd: Number(estimatedCostUsd.toFixed(6)),
    hasUnpricedModels: models.some(model => !model.priced),
    hasUnattributedUsage: accumulator.unattributedUsage.requestCount > 0,
    unattributedInputTokens: accumulator.unattributedUsage.inputTokens,
    unattributedCachedInputTokens: accumulator.unattributedUsage.cachedInputTokens,
    unattributedCacheWriteInputTokens: accumulator.unattributedUsage.cacheWriteInputTokens,
    unattributedOutputTokens: accumulator.unattributedUsage.outputTokens,
    unattributedReasoningOutputTokens: accumulator.unattributedUsage.reasoningOutputTokens,
    unattributedRequestCount: accumulator.unattributedUsage.requestCount,
    models,
    dailyUsage,
    filesScanned: normalizeCount(metadata.filesScanned),
    truncated: Boolean(metadata.truncated),
    duplicateEvents: normalizeCount(accumulator.duplicateEvents),
    observedAt: normalizeCount(metadata.observedAt ?? Date.now())
  };
}

function modelEvidence(value) {
  const model = normalizeCostModel(value);
  if (model.priced) return model.estimatedCostUsd || 0;
  return model.inputTokens + model.outputTokens + model.cacheWriteInputTokens;
}

function combineModels(modelCollections, mode = "sum") {
  const combined = new Map();
  for (const models of Array.isArray(modelCollections) ? modelCollections : []) {
    for (const rawModel of Array.isArray(models) ? models : []) {
      const model = normalizeCostModel(rawModel);
      const existing = combined.get(model.model);
      if (mode === "max") {
        if (!existing || modelEvidence(model) > modelEvidence(existing)) {
          combined.set(model.model, model);
        }
        continue;
      }
      const entry = existing || {
        ...model,
        inputTokens: 0,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 0,
        cacheWriteLongInputTokens: 0,
        outputTokens: 0,
        reasoningOutputTokens: 0,
        requestCount: 0,
        longContextRequests: 0,
        pricingUnits: model.pricingUnits ? Object.fromEntries(UNIT_KEYS.map(key => [key, 0])) : null,
        estimatedCostUsd: model.priced ? 0 : null
      };
      entry.pricingPending = Boolean(entry.pricingPending || model.pricingPending);
      entry.inputTokens = safeAdd(entry.inputTokens, model.inputTokens);
      entry.cachedInputTokens = safeAdd(entry.cachedInputTokens, model.cachedInputTokens);
      entry.cacheWriteInputTokens = safeAdd(
        entry.cacheWriteInputTokens,
        model.cacheWriteInputTokens
      );
      entry.cacheWriteLongInputTokens = safeAdd(entry.cacheWriteLongInputTokens, model.cacheWriteLongInputTokens);
      if (entry.pricingUnits && model.pricingUnits) {
        for (const key of UNIT_KEYS) entry.pricingUnits[key] += model.pricingUnits[key];
      } else entry.pricingUnits = null;
      entry.outputTokens = safeAdd(entry.outputTokens, model.outputTokens);
      entry.reasoningOutputTokens = safeAdd(
        entry.reasoningOutputTokens,
        model.reasoningOutputTokens
      );
      entry.requestCount = safeAdd(entry.requestCount, model.requestCount);
      entry.longContextRequests = safeAdd(
        entry.longContextRequests,
        model.longContextRequests
      );
      if (entry.priced) {
        entry.estimatedCostUsd += model.estimatedCostUsd || 0;
      }
      combined.set(model.model, entry);
    }
  }
  return [...combined.values()].map(model => normalizeCostModel({
    ...model,
    estimatedCostUsd: model.priced && !model.pricingPending
      ? Number((model.estimatedCostUsd || 0).toFixed(6))
      : null
  })).sort((left, right) => {
    if (left.priced !== right.priced) return left.priced ? -1 : 1;
    const costDifference = (right.estimatedCostUsd || 0) - (left.estimatedCostUsd || 0);
    if (costDifference) return costDifference;
    return (right.inputTokens + right.outputTokens) - (left.inputTokens + left.outputTokens);
  });
}

function modelsContainAtLeast(candidateModels, floorModels) {
  const candidates = new Map(
    combineModels([candidateModels], "max").map(model => [model.model, model])
  );
  return combineModels([floorModels], "max").every(floor => {
    const candidate = candidates.get(floor.model);
    return candidate && modelEvidence(candidate) >= modelEvidence(floor);
  });
}

function sumUnattributedUsage(values) {
  const total = {
    unattributedInputTokens: 0,
    unattributedCachedInputTokens: 0,
    unattributedCacheWriteInputTokens: 0,
    unattributedOutputTokens: 0,
    unattributedReasoningOutputTokens: 0,
    unattributedRequestCount: 0
  };
  for (const value of Array.isArray(values) ? values : []) {
    for (const key of Object.keys(total)) {
      total[key] = safeAdd(total[key], value?.[key]);
    }
  }
  return total;
}

function createTaskCostCounter(appliedTier) {
  const accumulator = createAccumulator();
  accumulator.appliedTier = normalizeServiceTier(appliedTier);
  return {
    consume(line) { consumeRolloutLine(accumulator, line); },
    total() { return finalizeAccumulator(accumulator).estimatedCostUsd; },
    summary() { return finalizeAccumulator(accumulator); }
  };
}

function summarizeRolloutLines(files, now = Date.now()) {
  const snapshots = [];
  for (const file of Array.isArray(files) ? files : []) {
    const accumulator = createAccumulator();
    accumulator.appliedTier = normalizeServiceTier(file.appliedTier);
    for (const line of Array.isArray(file?.lines) ? file.lines : []) {
      consumeRolloutLine(accumulator, line);
    }
    snapshots.push(finalizeAccumulator(accumulator, { observedAt: now }));
  }
  const models = combineModels(snapshots.map(snapshot => snapshot.models));
  const unattributedUsage = sumUnattributedUsage(snapshots);
  return {
    scanned: true,
    schemaVersion: COST_SNAPSHOT_SCHEMA_VERSION,
    usageAdapterVersion: USAGE_ADAPTER_VERSION,
    pricingDate: PRICING_DATE,
    estimatedCostUsd: Number(models.reduce(
      (total, model) => total + (model.estimatedCostUsd || 0),
      0
    ).toFixed(6)),
    hasUnpricedModels: models.some(model => !model.priced),
    hasUnattributedUsage: unattributedUsage.unattributedRequestCount > 0,
    ...unattributedUsage,
    models,
    dailyUsage: combineDailyUsage(snapshots.map(snapshot => snapshot.dailyUsage)),
    filesScanned: Array.isArray(files) ? files.length : 0,
    truncated: false,
    duplicateEvents: snapshots.reduce(
      (total, snapshot) => safeAdd(total, snapshot.duplicateEvents),
      0
    ),
    observedAt: now
  };
}

function rolloutFileIdentity(file) {
  return path.basename(file?.path || file?.relativePath || "").toLowerCase();
}

function persistedRolloutId(file) {
  return crypto
    .createHash("sha256")
    .update(rolloutFileIdentity(file))
    .digest("hex");
}

function rolloutFingerprint(file) {
  return crypto
    .createHash("sha256")
    .update(`${normalizeCount(file?.size)}:${normalizeCount(file?.mtimeMs)}`)
    .digest("hex");
}

function preferMoreCompleteRollout(left, right) {
  if (right.size !== left.size) return right.size > left.size ? right : left;
  if (right.mtimeMs !== left.mtimeMs) return right.mtimeMs > left.mtimeMs ? right : left;
  return right.path.localeCompare(left.path) < 0 ? right : left;
}

async function listRolloutFiles(roots) {
  const found = [];
  async function visit(root, directory) {
    let entries;
    try {
      entries = await fsp.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error?.code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      const candidate = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(root, candidate);
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        const stat = await fsp.stat(candidate);
        found.push({
          path: candidate,
          relativePath: path.relative(root, candidate).replaceAll("\\", "/"),
          size: stat.size,
          mtimeMs: Math.floor(stat.mtimeMs)
        });
      }
    }
  }
  for (const root of roots) await visit(root, root);

  const unique = new Map();
  for (const file of found) {
    const identity = rolloutFileIdentity(file);
    const existing = unique.get(identity);
    unique.set(identity, existing ? preferMoreCompleteRollout(existing, file) : file);
  }
  return [...unique.values()].sort((left, right) => (
    rolloutFileIdentity(left).localeCompare(rolloutFileIdentity(right))
  ));
}

function normalizeDailyUsageRows(value) {
  const rows = [];
  for (const rawRow of Array.isArray(value) ? value.slice(0, 10_000) : []) {
    const date = normalizedUsageDay(rawRow?.date);
    if (!date || !Array.isArray(rawRow?.models)) continue;
    const normalizedModels = rawRow.models.slice(0, 100).map(normalizeCostModel);
    const unknownModels = normalizedModels.filter(model => model.model === "unknown");
    rows.push({
      date,
      models: normalizedModels.filter(model => model.model !== "unknown"),
      ...normalizeUnattributedUsage(rawRow, unknownModels)
    });
  }
  return combineDailyUsage([rows]);
}

function combineDailyUsage(collections) {
  const grouped = new Map();
  for (const rows of Array.isArray(collections) ? collections : []) {
    for (const row of Array.isArray(rows) ? rows : []) {
      const date = normalizedUsageDay(row?.date);
      if (!date) continue;
      const existing = grouped.get(date) || { date, modelCollections: [], values: [] };
      existing.modelCollections.push(row.models);
      existing.values.push(row);
      grouped.set(date, existing);
    }
  }
  return [...grouped.values()].map(group => ({
    date: group.date,
    models: combineModels(group.modelCollections),
    ...sumUnattributedUsage(group.values)
  })).sort((left, right) => left.date.localeCompare(right.date));
}

function normalizeRolloutEntry(value) {
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.id !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.id) ||
    typeof value.fingerprint !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.fingerprint) ||
    !Array.isArray(value.models) ||
    !Array.isArray(value.dailyUsage)
  ) return null;
  const normalizedModels = value.models.slice(0, 100).map(normalizeCostModel);
  const unknownModels = normalizedModels.filter(model => model.model === "unknown");
  const unattributedUsage = normalizeUnattributedUsage(value, unknownModels);
  return {
    id: value.id,
    fingerprint: value.fingerprint,
    size: normalizeCount(value.size),
    models: normalizedModels.filter(model => model.model !== "unknown"),
    dailyUsage: normalizeDailyUsageRows(value.dailyUsage),
    ...unattributedUsage,
    duplicateEvents: normalizeCount(value.duplicateEvents),
    observedAt: normalizeCount(value.observedAt),
    byteOffset: Number.isSafeInteger(value.byteOffset) && value.byteOffset >= 0 ? value.byteOffset : null,
    scanComplete: value.scanComplete !== false,
    scanState: value.scanState && typeof value.scanState === "object" ? value.scanState : null,
    scanEpoch: normalizeCount(value.scanEpoch),
    usageAdapterVersion: normalizeCount(value.usageAdapterVersion)
  };
}

function preferRolloutEntry(existing, candidate) {
  if (!existing) return candidate;
  if (!candidate) return existing;
  if ((candidate.scanEpoch || 0) !== (existing.scanEpoch || 0)) return (candidate.scanEpoch || 0) > (existing.scanEpoch || 0) ? candidate : existing;
  if (candidate.scanState && existing.scanState && candidate.byteOffset !== existing.byteOffset) return candidate.byteOffset > existing.byteOffset ? candidate : existing;
  if (candidate.fingerprint === existing.fingerprint) {
    return candidate.observedAt >= existing.observedAt ? candidate : existing;
  }
  if (
    candidate.size >= existing.size &&
    modelsContainAtLeast(candidate.models, existing.models)
  ) return candidate;
  return existing;
}

class CodexCostUsageReader {
  constructor({
    sessionsRoot,
    archivedSessionsRoot,
    sessionRoots,
    cacheMs = SCAN_CACHE_MS,
    maxFiles = MAX_ROLLOUT_FILES,
    maxFileBytes = MAX_ROLLOUT_FILE_BYTES,
    maxTotalBytes = MAX_ROLLOUT_TOTAL_BYTES
  } = {}) {
    this.configuredRoots = configuredSessionRoots({ sessionsRoot, archivedSessionsRoot, sessionRoots });
    this.sessionRoots = this.configuredRoots || discoverCodexSources().sessionRoots;
    this.cacheMs = cacheMs;
    this.maxFiles = Math.max(1, normalizeCount(maxFiles));
    this.maxFileBytes = Math.max(1, normalizeCount(maxFileBytes));
    this.maxTotalBytes = Math.max(1, normalizeCount(maxTotalBytes));
    this.cachedResult = null;
    this.cachedAt = 0;
    this.fullScanRequested = false;
  }

  requestFullScan() { this.fullScanRequested = true; this.cachedAt = 0; }

  async read(now = Date.now(), previousSnapshot = null, { force = false } = {}) {
    if (!this.configuredRoots) {
      const roots = discoverCodexSources().sessionRoots;
      if (JSON.stringify(roots) !== JSON.stringify(this.sessionRoots)) this.cachedAt = 0;
      this.sessionRoots = roots;
    }
    if (!force && !this.fullScanRequested && this.cachedResult && now - this.cachedAt < this.cacheMs) {
      return this.cachedResult;
    }
    if (
      !force && !this.fullScanRequested && previousSnapshot?.schemaVersion === COST_SNAPSHOT_SCHEMA_VERSION &&
      previousSnapshot?.usageAdapterVersion === USAGE_ADAPTER_VERSION &&
      previousSnapshot?.indexComplete === true &&
      previousSnapshot?.pricingDate === PRICING_DATE &&
      Number.isFinite(previousSnapshot?.observedAt) &&
      now - previousSnapshot.observedAt >= 0 &&
      now - previousSnapshot.observedAt < this.cacheMs
    ) {
      const restored = normalizeCostSnapshot(previousSnapshot);
      if (restored) {
        this.cachedResult = { scanned: true, ...restored };
        this.cachedAt = previousSnapshot.observedAt;
        return this.cachedResult;
      }
    }

    const supplied = normalizeCostSnapshot(previousSnapshot);
    const cachedLedger = normalizeCostSnapshot(this.cachedResult);
    const previous = cachedLedger && (!supplied || cachedLedger.ledgerGeneration > supplied.ledgerGeneration || cachedLedger.ledgerGeneration === supplied.ledgerGeneration && cachedLedger.observedAt > supplied.observedAt) ? cachedLedger : supplied;
    const previousEntries = new Map(
      (previous?.rolloutIndex || []).map(entry => [entry.id, entry])
    );
    const inventory = await listRolloutFiles(this.sessionRoots);
    if (previous?.schemaVersion === COST_SNAPSHOT_SCHEMA_VERSION && previous.models.length &&
        !previous.rolloutIndex.length && !inventory.length && !this.fullScanRequested) {
      // A price refresh cannot erase compatible aggregates whose source files
      // are temporarily unavailable. They remain explicitly incomplete.
      this.cachedResult = { scanned: true, ...previous, truncated: true, indexComplete: false };
      this.cachedAt = now;
      return this.cachedResult;
    }
    const visibleInventory = inventory;
    // Counter interpretation changed, not prices. Replace readable entries in
    // bounded passes while retaining committed records until replacement EOF.
    const restarting = this.fullScanRequested || Boolean(previous && previous.usageAdapterVersion !== USAGE_ADAPTER_VERSION);
    const generation = restarting ? Math.max(now, (previous?.ledgerGeneration || 0) + 1) : previous?.ledgerGeneration || 0;
    const rescanWork = restarting ? {} : { ...(previous?.rescanWork || {}) };
    const rescanPending = new Set(restarting ? inventory.map(persistedRolloutId) : previous?.rescanPending || []);
    this.fullScanRequested = false;
    const inventoryIds = new Set(inventory.map(persistedRolloutId));
    for (const id of rescanPending) if (!inventoryIds.has(id)) { rescanPending.delete(id); delete rescanWork[id]; }
    for (const file of visibleInventory) {
      const id = persistedRolloutId(file);
      const entry = previousEntries.get(id);
      if (entry && entry.usageAdapterVersion !== USAGE_ADAPTER_VERSION) rescanPending.add(id);
    }
    const changed = visibleInventory.filter(file => {
      const existing = previousEntries.get(persistedRolloutId(file));
      return rescanPending.has(persistedRolloutId(file)) || !existing ||
        existing.scanState && (existing.scanComplete === false || existing.fingerprint !== rolloutFingerprint(file));
    });
    let remaining = this.maxTotalBytes;
    const selectedIds = new Set();
    let scanFailed = false;
    for (const file of changed.slice().reverse().slice(0, this.maxFiles)) {
      if (remaining <= 0) break;
      try {
        const id = persistedRolloutId(file);
        const existing = previousEntries.get(id);
        // During a manual rebuild, retain the old committed entry until the
        // replacement has reached EOF. Its separate numeric work state resumes.
        const rebuilding = rescanPending.has(id);
        let work = rebuilding ? rescanWork[id] || null : existing;
        if (work?.byteOffset > file.size) {
          if (!rebuilding) { scanFailed = true; continue; }
          // Restart only the explicitly requested replacement when its source
          // is truncated. Keep the committed record until the new EOF.
          work = null;
        }
        const candidate = await this.scanChunk(file, work, remaining, now);
        candidate.scanEpoch = rebuilding ? generation : existing?.scanEpoch || 0;
        remaining -= candidate.bytesRead;
        selectedIds.add(id);
        if (rebuilding && !candidate.scanComplete) {
          rescanWork[id] = candidate;
        } else {
          previousEntries.set(id, candidate);
          rescanPending.delete(id);
          delete rescanWork[id];
        }
      } catch {
        scanFailed = true;
      }
    }

    const rolloutIndex = [...previousEntries.values()].sort((left, right) => (
      left.id.localeCompare(right.id)
    ));
    const indexedModels = combineModels(rolloutIndex.map(entry => entry.models));
    const models = indexedModels;
    const dailyUsage = combineDailyUsage(rolloutIndex.map(entry => entry.dailyUsage));
    const unattributedUsage = sumUnattributedUsage(rolloutIndex);
    const pendingFiles = changed.filter(file => !selectedIds.has(persistedRolloutId(file)));
    const legacyStale = visibleInventory.filter(file => {
      const entry = previousEntries.get(persistedRolloutId(file));
      return entry && !entry.scanState && entry.fingerprint !== rolloutFingerprint(file);
    }).length + [...previousEntries.values()].filter(entry => entry.usageAdapterVersion !== USAGE_ADAPTER_VERSION && !inventoryIds.has(entry.id)).length;
    const indexComplete = (
      pendingFiles.length === 0 &&
      rescanPending.size === 0 &&
      legacyStale === 0 &&
      !scanFailed &&
      visibleInventory.every(file => {
        const entry = previousEntries.get(persistedRolloutId(file));
        return entry?.fingerprint === rolloutFingerprint(file) && entry.scanComplete !== false;
      })
    );
    const result = {
      scanned: true,
      ledgerGeneration: generation,
      rescanPending: [...rescanPending],
      rescanWork,
      scanProgress: { totalFiles: inventory.length, pendingFiles: rescanPending.size || visibleInventory.filter(file => !previousEntries.has(persistedRolloutId(file)) || previousEntries.get(persistedRolloutId(file)).scanComplete === false).length, legacyStale, bytesRead: this.maxTotalBytes - remaining, rebuilding: rescanPending.size > 0 },
      schemaVersion: COST_SNAPSHOT_SCHEMA_VERSION,
      usageAdapterVersion: USAGE_ADAPTER_VERSION,
      pricingDate: PRICING_DATE,
      estimatedCostUsd: Number(models.reduce(
        (total, model) => total + (model.estimatedCostUsd || 0),
        0
      ).toFixed(6)),
      hasUnpricedModels: models.some(model => !model.priced),
      hasUnattributedUsage: unattributedUsage.unattributedRequestCount > 0,
      ...unattributedUsage,
      models,
      dailyUsage,
      filesScanned: rolloutIndex.length,
      truncated: !indexComplete,
      duplicateEvents: rolloutIndex.reduce(
        (total, entry) => safeAdd(total, entry.duplicateEvents),
        0
      ),
      observedAt: normalizeCount(now),
      indexComplete,
      rolloutIndex
    };
    this.cachedResult = result;
    this.cachedAt = now; // Partial recovery also needs breathing room between bounded passes.
    return result;
  }

  async scanChunk(file, existing, budget, now) {
    const accumulator = createAccumulator();
    if (existing) {
      accumulator.models = new Map(existing.models.map(m => [m.model, { ...m }]));
      accumulator.unattributedUsage = Object.fromEntries(Object.keys(accumulator.unattributedUsage).map(key => [key, normalizeCount(existing['unattributed' + key[0].toUpperCase() + key.slice(1)])]));
      accumulator.dailyUsage = new Map(existing.dailyUsage.map(row => [row.date, { date: row.date, models: new Map(row.models.map(m => [m.model, { ...m }])), unattributedUsage: Object.fromEntries(Object.keys(accumulator.unattributedUsage).map(key => [key, normalizeCount(row['unattributed' + key[0].toUpperCase() + key.slice(1)])])) }]));
      accumulator.lastCharge = existing.scanState?.lastCharge;
      accumulator.activeModel = normalizeModelName(existing.scanState?.activeModel);
      for (const key of ["appliedTier", "turnTier", "startTier"]) accumulator[key] = normalizeServiceTier(existing.scanState?.[key]);
      accumulator.seenUsage = new Set(existing.scanState?.seenUsage || []);
      accumulator.usageMirrors = existing.scanState?.usageMirrors || {};
      accumulator.duplicateEvents = existing.duplicateEvents || 0;
    }
    const decoder = new StringDecoder('utf8');
    if (existing?.scanState?.decoder) {
      decoder.write(Buffer.from(existing.scanState.decoder.bytes || []));
    }
    let projector = new CostRecordProjector(existing?.scanState?.projector);
    let offset = existing?.byteOffset || 0, bytesRead = 0;
    const handle = await fsp.open(file.path, 'r');
    const buffer = Buffer.alloc(Math.min(65536, budget));
    try {
      while (offset < file.size && bytesRead < budget) {
        const read = await handle.read(buffer, 0, Math.min(buffer.length, budget - bytesRead, file.size - offset), offset);
        if (!read.bytesRead) break;
        offset += read.bytesRead; bytesRead += read.bytesRead;
        const pieces = decoder.write(buffer.subarray(0, read.bytesRead)).split('\n');
        for (let i = 0; i < pieces.length; i++) {
          projector.feed(pieces[i]);
          if (i < pieces.length - 1) {
            const record = projector.result();
            if (record) consumeRolloutLine(accumulator, JSON.stringify(record));
            projector = new CostRecordProjector();
          }
        }
      }
      if (offset === file.size && projector.result()) {
        consumeRolloutLine(accumulator, JSON.stringify(projector.result()));
        projector = new CostRecordProjector();
      }
    } finally { await handle.close(); }
    const snapshot = finalizeAccumulator(accumulator, { observedAt: now });
    return { ...snapshot, usageAdapterVersion: USAGE_ADAPTER_VERSION, id: persistedRolloutId(file), fingerprint: rolloutFingerprint(file), size: file.size,
      byteOffset: offset, scanComplete: offset === file.size && !decoder.lastNeed && (projector.ignored || !projector.stack.length),
      scanState: { lastCharge: accumulator.lastCharge, activeModel: accumulator.activeModel, appliedTier: accumulator.appliedTier, turnTier: accumulator.turnTier, startTier: accumulator.startTier, seenUsage: [...accumulator.seenUsage], usageMirrors: accumulator.usageMirrors, projector: projector.snapshot(),
        decoder: { bytes: [...decoder.lastChar.subarray(0, decoder.lastNeed ? decoder.lastTotal - decoder.lastNeed : 0)] } }, bytesRead };
  }
}

function publicPricing(pricing) {
  if (!pricing) return null;
  return { input: pricing.input, cachedInput: pricing.cachedInput, cacheWrite: pricing.cacheWrite,
    cacheWriteLong: pricing.cacheWriteLong, output: pricing.output, vendor: pricing.vendor,
    source: pricing.source, checkedAt: PRICING_DATE, note: pricing.note || null,
    contextThreshold: pricing.contextThreshold ?? (pricing.longContext ? LONG_CONTEXT_THRESHOLD : null), contextInclusive: Boolean(pricing.contextInclusive) };
}

function normalizeCostModel(value) {
  const model = normalizeModelName(value?.model);
  const inputTokens = normalizeCount(value?.inputTokens);
  const cachedInputTokens = Math.min(inputTokens, normalizeCount(value?.cachedInputTokens));
  const cacheWriteInputTokens = Math.min(
    Math.max(0, inputTokens - cachedInputTokens),
    normalizeCount(value?.cacheWriteInputTokens)
  );
  const outputTokens = normalizeCount(value?.outputTokens);
  const cacheWriteLongInputTokens = Math.min(cacheWriteInputTokens, normalizeCount(value?.cacheWriteLongInputTokens));
  const reasoningOutputTokens = normalizeCount(value?.reasoningOutputTokens);
  const pricing = getModelPricing(model);
  let estimatedCostUsd = pricing && Number.isFinite(value?.estimatedCostUsd)
    ? Math.max(0, value.estimatedCostUsd)
    : null;
  let units = value?.pricingShape === pricingShape(pricing || {}) ? normalizePricingUnits(value?.pricingUnits) : null;
  let pending = Boolean(value?.pricingPending || pricing && !Number.isFinite(value?.estimatedCostUsd));
  const threshold = pricing?.contextThreshold ?? (pricing?.longContext ? LONG_CONTEXT_THRESHOLD : null);
  const provablyShort = threshold === null || (pricing?.contextInclusive ? inputTokens < threshold : inputTokens <= threshold);
  if (pricing && !units && provablyShort) {
    units = usagePricingUnits(pricing, { inputTokens, cachedInputTokens, cacheWriteInputTokens, cacheWriteLongInputTokens, outputTokens }).units;
  }
  const shapeChanged = pricing && (value?.pricingShape && value.pricingShape !== pricingShape(pricing) ||
    value?.pricing && Object.hasOwn(value.pricing, "contextThreshold") && value.pricing.contextThreshold !== threshold);
  const rateChanged = shapeChanged || pricing && value?.pricing &&
    (["input", "cachedInput", "cacheWrite", "output"].some(key => value.pricing[key] !== pricing[key]) ||
      Object.hasOwn(value.pricing, "cacheWriteLong") && value.pricing.cacheWriteLong !== pricing.cacheWriteLong);
  const needsPrice = pricing && (value?.priced === false || pending || rateChanged || units);
  if (needsPrice) {
    const recalculated = units ? priceUnits(pricing, units) : null;
    pending = recalculated === null;
    if (recalculated !== null) estimatedCostUsd = Math.round((recalculated + Math.max(1, recalculated) * Number.EPSILON) * 1e6) / 1e6;
  }
  return {
    model,
    inputTokens,
    cachedInputTokens,
    cacheWriteInputTokens,
    cacheWriteLongInputTokens,
    outputTokens,
    reasoningOutputTokens,
    requestCount: normalizeCount(value?.requestCount),
    longContextRequests: normalizeCount(value?.longContextRequests),
    cacheHitRate: inputTokens ? Number((cachedInputTokens / inputTokens * 100).toFixed(2)) : 0,
    estimatedCostUsd,
    priced: Boolean(pricing) && !pending && estimatedCostUsd !== null,
    pricingPending: pending,
    pricingUnits: units,
    pricingShape: units && pricing ? pricingShape(pricing) : null,
    pricing: publicPricing(pricing)
  };
}

function normalizeUnattributedUsage(value, unknownModels = []) {
  const unknown = combineModels([unknownModels]);
  const sumUnknown = key => unknown.reduce(
    (total, model) => safeAdd(total, model[key]),
    0
  );
  return {
    unattributedInputTokens: safeAdd(
      value?.unattributedInputTokens,
      sumUnknown("inputTokens")
    ),
    unattributedCachedInputTokens: safeAdd(
      value?.unattributedCachedInputTokens,
      sumUnknown("cachedInputTokens")
    ),
    unattributedCacheWriteInputTokens: safeAdd(
      value?.unattributedCacheWriteInputTokens,
      sumUnknown("cacheWriteInputTokens")
    ),
    unattributedOutputTokens: safeAdd(
      value?.unattributedOutputTokens,
      sumUnknown("outputTokens")
    ),
    unattributedReasoningOutputTokens: safeAdd(
      value?.unattributedReasoningOutputTokens,
      sumUnknown("reasoningOutputTokens")
    ),
    unattributedRequestCount: safeAdd(
      value?.unattributedRequestCount,
      sumUnknown("requestCount")
    )
  };
}

function normalizeCostSnapshot(value) {
  if (!value || typeof value !== "object" || !Array.isArray(value.models)) return null;
  const isCurrentSchema = (
    [6, COST_SNAPSHOT_SCHEMA_VERSION].includes(value.schemaVersion) &&
    Array.isArray(value.dailyUsage)
  );
  const normalizedModels = value.models.slice(0, 100).map(normalizeCostModel);
  const unknownModels = normalizedModels.filter(model => model.model === "unknown");
  const models = normalizedModels.filter(model => model.model !== "unknown");
  const rolloutIndex = isCurrentSchema && Array.isArray(value.rolloutIndex)
    ? value.rolloutIndex
      .map(normalizeRolloutEntry)
      .filter(Boolean)
    : [];
  const dailyUsage = isCurrentSchema ? normalizeDailyUsageRows(value.dailyUsage) : [];
  const unattributedUsage = normalizeUnattributedUsage(value, unknownModels);
  return {
    schemaVersion: isCurrentSchema ? COST_SNAPSHOT_SCHEMA_VERSION : 1,
    usageAdapterVersion: normalizeCount(value.usageAdapterVersion),
    pricingDate: PRICING_DATE,
    estimatedCostUsd: models.reduce(
      (total, model) => total + (model.estimatedCostUsd || 0),
      0
    ),
    hasUnpricedModels: models.some(model => !model.priced),
    hasUnattributedUsage: unattributedUsage.unattributedRequestCount > 0,
    ...unattributedUsage,
    models,
    dailyUsage,
    filesScanned: normalizeCount(value.filesScanned),
    truncated: Boolean(value.truncated),
    duplicateEvents: normalizeCount(value.duplicateEvents),
    observedAt: normalizeCount(value.observedAt),
    indexComplete: isCurrentSchema && value.indexComplete === true,
    rolloutIndex,
    ledgerGeneration: normalizeCount(value.ledgerGeneration),
    rescanPending: Array.isArray(value.rescanPending) ? value.rescanPending.filter(id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)) : [],
    rescanWork: value.rescanWork || {},
    scanProgress: value.scanProgress || null
  };
}

function publicCostSnapshot(snapshot, rawSnapshot = snapshot) {
  if (!snapshot) return null;
  const { rolloutIndex, dailyUsage, indexComplete, schemaVersion, rescanPending, rescanWork, ...publicSnapshot } = snapshot;
  const entries = rawSnapshot.rolloutIndex || [];
  // v4 changes price weights only. v3 physical Token counts remain usable during backfill.
  const verifiedCounts = version => version === 3 || version === USAGE_ADAPTER_VERSION;
  const verified = entries.filter(entry => verifiedCounts(entry.usageAdapterVersion) && !entry.scanState?.usageMirrors?.pending);
  const aggregateVerified = !entries.length && verifiedCounts(rawSnapshot.usageAdapterVersion);
  const unverifiedTokenFiles = entries.length ? entries.length - verified.length
    : !aggregateVerified && rawSnapshot.models.length ? Math.max(1, rawSnapshot.filesScanned) : 0;
  const verifiedUsage = {
    ...rawSnapshot,
    models: entries.length ? combineModels(verified.map(entry => entry.models)) : aggregateVerified ? rawSnapshot.models : [],
    dailyUsage: entries.length ? combineDailyUsage(verified.map(entry => entry.dailyUsage)) : aggregateVerified ? rawSnapshot.dailyUsage : [],
    ...(entries.length ? sumUnattributedUsage(verified) : aggregateVerified ? sumUnattributedUsage([rawSnapshot]) : sumUnattributedUsage([])),
    truncated: rawSnapshot.truncated || unverifiedTokenFiles > 0
  };
  const pricedEntries = verified.filter(entry => entry.usageAdapterVersion === USAGE_ADAPTER_VERSION);
  const aggregatePriced = !entries.length && rawSnapshot.usageAdapterVersion === USAGE_ADAPTER_VERSION;
  const unverifiedFiles = entries.length ? entries.length - pricedEntries.length
    : !aggregatePriced && rawSnapshot.models.length ? Math.max(1, rawSnapshot.filesScanned) : 0;
  return { ...publicSnapshot, costScope: "legacy-calibrated", unverifiedFiles,
    hasUnverifiedHistory: unverifiedFiles > 0,
    verifiedFiles: pricedEntries.filter(entry => entry.scanComplete !== false).length || (aggregatePriced ? rawSnapshot.filesScanned : 0),
    localUsage: { ...localTokenUsageFromCost(snapshot), hasUnverifiedHistory: unverifiedTokenFiles > 0 },
    verifiedLocalUsage: { ...localTokenUsageFromCost(verifiedUsage), hasUnverifiedHistory: unverifiedTokenFiles > 0 }
  };
}

function projectCostSnapshot(snapshot, accountUsage) {
  return calibrateCostSnapshot(snapshot, accountUsage,
    model => getModelPricing(model)?.vendor === "OpenAI");
}
function reconcileCostSnapshots(values) {
  const normalized = (Array.isArray(values) ? values : [])
    .map(normalizeCostSnapshot)
    .filter(Boolean);
  if (!normalized.length) return null;

  const current = normalized.filter(
    snapshot => snapshot.schemaVersion === COST_SNAPSHOT_SCHEMA_VERSION
  );
  if (!current.length) {
    const newestLegacy = normalized.sort(
      (left, right) => right.observedAt - left.observedAt
    )[0];
    return {
      ...newestLegacy,
      truncated: true,
      indexComplete: false,
      rolloutIndex: []
    };
  }

  const generation = Math.max(...current.map(snapshot => snapshot.ledgerGeneration || 0));
  const snapshots = current.filter(snapshot => (snapshot.ledgerGeneration || 0) === generation);

  const entries = new Map();
  for (const snapshot of snapshots) {
    for (const entry of snapshot.rolloutIndex) {
      entries.set(entry.id, preferRolloutEntry(entries.get(entry.id), entry));
    }
  }
  const rolloutIndex = [...entries.values()]
    .sort((left, right) => left.id.localeCompare(right.id));
  const newest = snapshots.sort((left, right) => right.observedAt - left.observedAt)[0];
  // Compatible aggregate-only snapshots have no entries to sum. Retain the
  // newest aggregate in its own generation instead of replacing it with zero.
  if (!rolloutIndex.length) return newest;
  const models = combineModels(rolloutIndex.map(entry => entry.models));
  const dailyUsage = combineDailyUsage(rolloutIndex.map(entry => entry.dailyUsage));
  const unattributedUsage = sumUnattributedUsage(rolloutIndex);
  const indexComplete = newest.indexComplete === true;
  return {
    schemaVersion: COST_SNAPSHOT_SCHEMA_VERSION,
    usageAdapterVersion: newest.usageAdapterVersion,
    ledgerGeneration: generation,
    rescanPending: newest.rescanPending,
    rescanWork: newest.rescanWork,
    scanProgress: newest.scanProgress,
    pricingDate: PRICING_DATE,
    estimatedCostUsd: Number(models.reduce(
      (total, model) => total + (model.estimatedCostUsd || 0),
      0
    ).toFixed(6)),
    hasUnpricedModels: models.some(model => !model.priced),
    hasUnattributedUsage: unattributedUsage.unattributedRequestCount > 0,
    ...unattributedUsage,
    models,
    dailyUsage,
    filesScanned: Math.max(
      rolloutIndex.length,
      ...snapshots.map(snapshot => snapshot.filesScanned)
    ),
    truncated: !indexComplete,
    duplicateEvents: rolloutIndex.reduce(
      (total, entry) => safeAdd(total, entry.duplicateEvents),
      0
    ),
    observedAt: newest.observedAt,
    indexComplete,
    rolloutIndex
  };
}

function normalizeCodexCostUsageResult(
  raw,
  previousState = {},
  now = Date.now(),
  tokenUsage = null
) {
  const stored = normalizeCostSnapshot(previousState?.tokenCostSnapshot);
  const candidate = raw?.scanned ? normalizeCostSnapshot(raw) : null;
  const current = candidate && (!stored || candidate.ledgerGeneration > stored.ledgerGeneration ||
    candidate.ledgerGeneration === stored.ledgerGeneration && candidate.observedAt >= stored.observedAt) ? candidate : null;
  if (current) {
    const snapshot = { ...current, observedAt: normalizeCount(raw.observedAt ?? now) };
    const calibrated = projectCostSnapshot(snapshot, tokenUsage || previousState?.tokenUsageSnapshot);
    return {
      available: true,
      cached: false,
      ...publicCostSnapshot(calibrated, snapshot),
      persistence: { tokenCostSnapshot: snapshot }
    };
  }

  const cached = normalizeCostSnapshot(previousState?.tokenCostSnapshot);
  if (cached) {
    const calibrated = projectCostSnapshot(cached, tokenUsage || previousState?.tokenUsageSnapshot);
    return {
      available: true,
      cached: true,
      ...publicCostSnapshot(calibrated, cached),
      persistence: {}
    };
  }

  return {
    available: false,
    cached: false,
    pricingDate: PRICING_DATE,
    estimatedCostUsd: null,
    hasUnpricedModels: false,
    hasUnattributedUsage: false,
    unattributedInputTokens: 0,
    unattributedCachedInputTokens: 0,
    unattributedCacheWriteInputTokens: 0,
    unattributedOutputTokens: 0,
    unattributedReasoningOutputTokens: 0,
    unattributedRequestCount: 0,
    calibratedToOfficialUsage: false,
    rawLocalInputTokens: 0,
    calibratedInputTokens: 0,
    replayExcludedInputTokens: 0,
    officialUnmappedInputTokens: 0,
    rawUndatedInputTokens: 0,
    models: [],
    filesScanned: 0,
    truncated: false,
    duplicateEvents: 0,
    observedAt: null,
    persistence: {}
  };
}

module.exports = {
  CodexCostUsageReader,
  LONG_CONTEXT_THRESHOLD,
  MODEL_PRICING,
  PRICING_DATE,
  calculateUsageCost,
  normalizeCodexCostUsageResult,
  reconcileCostSnapshots,
  normalizeModelName,
  createTaskCostCounter,
  summarizeRolloutLines
};
